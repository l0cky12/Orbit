import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { OfflineRouteRefused } from './voice/call-mode.js';
import { sendLocal } from './voice/local-api.js';

export type ToolSpec = { name: string; description: string; inputSchema: Record<string, unknown> };
export type ToolUseBlock = { type: 'tool_use'; id: string; name: string; input: unknown; signature?: string };
export type OpaqueBlock = { type: 'thinking' | 'redacted_thinking'; [field: string]: unknown };
export type AssistantBlock = { type: 'text'; text: string } | ToolUseBlock | OpaqueBlock;
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type ImageBlock = { type: 'image'; mediaType: (typeof IMAGE_TYPES)[number] | 'image/gif'; data: string };
export type UserBlock = { type: 'text'; text: string } | ImageBlock | { type: 'tool_result'; tool_use_id: string; content: string; is_error: boolean };
export type Message = { role: 'user'; content: UserBlock[] } | { role: 'assistant'; content: AssistantBlock[] };
/** `estimated` marks a count that the provider did not report in full. */
export type Usage = { contextTokens: number; outputTokens: number; estimated?: true };
export type StopReason = 'tool_use' | 'end_turn' | 'max_tokens' | 'refusal' | 'unsupported';

export type ModelRequest = { /** Local metadata for scripted providers, never part of the prompt. */ scriptedRoutine?: boolean; system: string; tools: ToolSpec[]; messages: Message[]; allowTools: boolean; dictation?: 'built-in' | 'custom'; /** Someone on a call waits for the first words. */ spoken?: true; outputSchema?: Record<string, unknown> };
export type ModelReply = { content: AssistantBlock[]; stopReason: StopReason; stopDetail: string; usage: Usage; model: string };

export class RequestRejected extends Error {}
/** `no_account` means that nobody has signed in or saved a key. The other two mean that the provider did not accept what is saved. */
export type AccessTrouble = 'no_account' | 'sign_in' | 'api_key';
/** Only the user can end this failure, by signing in or with another key. */
export class AccessRefused extends Error {
  constructor(readonly trouble: AccessTrouble, message: string) { super(message); }
}
export class RateLimited extends Error {
  constructor(message: string, readonly retryAfterMs: number = 1000) { super(message); }
}

/** Only visible text deltas, never reasoning. The returned reply remains authoritative. Of the command-line programs, only Claude Code gives them, and only in a call. */
export type ModelListener = { onText?: (delta: string) => void };

export interface Provider {
  /** Does what the first answer of a call would otherwise wait for. It sends nothing to a model. */
  prepareCall?(): Promise<void>;
  /** Does what a dictation with these instructions can do before its text exists. It sends nothing to a model. */
  prepare?(system: string): Promise<void>;
  complete(request: ModelRequest, signal: AbortSignal, listener?: ModelListener): Promise<ModelReply>;
}

export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

// Small cuts to reusable history can cost more than reading the same prefix from cache.
export const MIN_CONTEXT_SAVING = 2_000;
export const isToolUse = (block: AssistantBlock): block is ToolUseBlock => block.type === 'tool_use';

export type ApiKey = { name: string; value: string };
type ApiRequest = { url: string; key: ApiKey | undefined; authorize(key: string): Record<string, string>; signal: AbortSignal; direct?: true };
type JsonPost = ApiRequest & { body: unknown };

const Failure = z.object({
  error: z.union([
    z.string().transform((message) => ({ message, code: undefined })),
    z.object({ message: z.string().default(''), code: z.number().optional().catch(undefined) }),
  ]),
});
const NetworkError = z.object({ cause: z.object({ code: z.string() }) });
const BAD_KEY = /(incorrect|invalid) api key|api key (not valid|expired|not found)/i;

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function failureFrom(host: string, key: ApiKey | undefined, status: number | undefined, message = '', retryAfter: string | null = null): Error {
  if (status === 401 || (status === 400 && BAD_KEY.test(message))) {
    return key ? new AccessRefused('api_key', `${host} rejected the API key in ${key.name}`) : new AccessRefused('no_account', `${host} needs an API key: set apiKeyName in the provider config`);
  }
  if (status === 402) return new Error(`${host} reported insufficient credits or requires payment`);
  const limited = `is limiting requests${retryAfter === null ? '' : `, retry after ${retryAfter}`}`;
  const failed = `failed ${status === undefined ? 'during its reply' : `with HTTP ${status}`}`;
  const text = `${host} ${status === 429 ? limited : failed}${message && `: ${message}`}`;
  const clean = key ? text.replaceAll(key.value, `[redacted:${key.name}]`) : text;
  if (status === 429) {
    const delay = retryAfter && !/^\d+$/.test(retryAfter) ? Date.parse(retryAfter) - Date.now() : Number(retryAfter ?? 1) * 1000;
    return new RateLimited(clean, Number.isFinite(delay) ? Math.max(100, delay) : 1000);
  }
  return status === 400 || status === 413 ? new RequestRejected(clean) : new Error(clean);
}

async function* eventLines(body: ReadableStream<Uint8Array>, lost: (error: unknown) => never): AsyncGenerator<string> {
  let unfinished = '';
  let endedWithCR = false;
  try {
    for await (const text of body.pipeThrough(new TextDecoderStream())) {
      // A CRLF pair split across two chunks is still a single line ending.
      const chunk = endedWithCR && text.startsWith('\n') ? text.slice(1) : text;
      endedWithCR = text.endsWith('\r');
      const lines = (unfinished + chunk).split(/\r\n|[\r\n]/);
      unfinished = lines.pop() ?? '';
      yield* lines;
    }
  } catch (error) {
    lost(error);
  }
  if (unfinished) yield unfinished;
  yield ''; // Some providers close without a final blank line.
}

async function* eventData(body: ReadableStream<Uint8Array>, lost: (error: unknown) => never): AsyncGenerator<string> {
  const fields: string[] = [];
  for await (const line of eventLines(body, lost)) {
    if (line === '') {
      const data = fields.join('\n').trim();
      fields.length = 0;
      if (data) yield data;
    } else if (line === 'data' || line.startsWith('data:')) {
      fields.push(line.slice('data:'.length).replace(/^ /, ''));
    }
  }
}

const lostIn =
  ({ url, signal }: ApiRequest, problem: string) =>
  (error: unknown): never => {
    signal.throwIfAborted();
    throw new Error(`${problem} ${new URL(url).host} (${NetworkError.safeParse(error).data?.cause.code ?? 'network error'})`, { cause: error });
  };

async function send(request: ApiRequest, init: { method: string; body?: string }, requestFetch: typeof fetch = fetch): Promise<Response> {
  const { url, key, authorize, signal, direct } = request;
  const headers = { 'content-type': 'application/json', ...(key && authorize(key.value)) };
  const options = { ...init, headers, signal };
  const response = await (direct ? sendLocal(url, options) : requestFetch(url, { ...options, redirect: 'manual' })).catch((error: unknown) => {
    if (error instanceof OfflineRouteRefused) throw error;
    return lostIn(request, 'cannot reach')(error);
  });
  if (response.ok) return response;
  const text = await response.text().catch(lostIn(request, 'lost the connection to'));
  throw failureFrom(new URL(url).host, key, response.status, Failure.safeParse(parseJson(text)).data?.error.message, response.headers.get('retry-after'));
}

/** For a request whose answer does not matter, only whether the service lets it in. */
export async function postForStatus({ url, key, authorize, signal, body }: JsonPost): Promise<number> {
  const headers = { 'content-type': 'application/json', ...(key && authorize(key.value)) };
  const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal, redirect: 'manual' });
  await response.body?.cancel();
  return response.status;
}

export const malformed = (host: string) => new Error(`${host} sent a malformed reply`);

export async function getJson<T>(request: ApiRequest, schema: z.ZodType<T>, requestFetch?: typeof fetch): Promise<T> {
  const response = await send(request, { method: 'GET' }, requestFetch);
  const reply = schema.safeParse(parseJson(await response.text().catch(lostIn(request, 'lost the connection to'))));
  if (!reply.success) throw malformed(new URL(request.url).host);
  return reply.data;
}

const post = ({ body, ...request }: JsonPost, requestFetch?: typeof fetch) => send(request, { method: 'POST', body: JSON.stringify(body) }, requestFetch);

export type Reply = { type: string; bytes: Buffer };

export async function postJson(request: JsonPost, maxBytes: number, requestFetch?: typeof fetch): Promise<Reply> {
  const { type, chunks } = await postStream(request, maxBytes, requestFetch);
  const parts: Buffer[] = [];
  for await (const part of chunks) parts.push(part);
  return { type, bytes: Buffer.concat(parts) };
}

/** Gives the reply while it arrives. */
export async function postStream(request: JsonPost, maxBytes: number, requestFetch?: typeof fetch): Promise<{ type: string; chunks: AsyncIterable<Buffer> }> {
  const { body, headers } = await post(request, requestFetch);
  const chunks = async function* () {
    let size = 0;
    for await (const chunk of body ?? []) {
      size += chunk.length;
      if (size > maxBytes) throw new Error(`${new URL(request.url).host} sent a reply that is too large`);
      yield Buffer.from(chunk);
    }
  };
  return { type: headers.get('content-type') ?? '', chunks: chunks() };
}

export async function* streamJson<T>(request: JsonPost, schema: z.ZodType<T>): AsyncGenerator<T> {
  const { host } = new URL(request.url);
  const response = await post(request);
  if (!response.body) return;
  for await (const data of eventData(response.body, lostIn(request, 'lost the connection to'))) {
    if (data === '[DONE]') return;
    const json = parseJson(data);
    const failure = Failure.safeParse(json).data?.error;
    if (failure) throw failureFrom(host, request.key, failure.code, failure.message);
    const event = schema.safeParse(json);
    if (!event.success) throw malformed(host);
    yield event.data;
  }
}

/** Reads a reply with one JSON object on each line. */
export async function* streamLines<T>(request: JsonPost, schema: z.ZodType<T>): AsyncGenerator<T> {
  const { host } = new URL(request.url);
  const response = await post(request);
  if (!response.body) return;
  for await (const line of eventLines(response.body, lostIn(request, 'lost the connection to'))) {
    if (line.trim() === '') continue;
    const json = parseJson(line);
    const failure = Failure.safeParse(json).data?.error;
    if (failure) throw failureFrom(host, request.key, failure.code, failure.message);
    const part = schema.safeParse(json);
    if (!part.success) throw malformed(host);
    yield part.data;
  }
}

export const newCallId = () => `call_${randomBytes(12).toString('hex')}`;
export const cutShort = (url: string) => new Error(`${new URL(url).host} ended its reply early`);
export const objectInput = ({ input }: ToolUseBlock) => (typeof input === 'object' && input !== null && !Array.isArray(input) ? input : {});
