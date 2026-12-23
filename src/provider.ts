import { randomBytes } from 'node:crypto';
import { z } from 'zod';

export type ToolSpec = { name: string; description: string; inputSchema: Record<string, unknown> };
export type ToolUseBlock = { type: 'tool_use'; id: string; name: string; input: unknown; signature?: string };
export type OpaqueBlock = { type: 'thinking' | 'redacted_thinking'; [field: string]: unknown };
export type AssistantBlock = { type: 'text'; text: string } | ToolUseBlock | OpaqueBlock;
export type UserBlock = { type: 'text'; text: string } | { type: 'tool_result'; tool_use_id: string; content: string; is_error: boolean };
export type Message = { role: 'user'; content: UserBlock[] } | { role: 'assistant'; content: AssistantBlock[] };
export type Usage = { contextTokens: number; outputTokens: number };
export type StopReason = 'tool_use' | 'end_turn' | 'max_tokens' | 'refusal' | 'unsupported';

export type ModelRequest = { system: string; tools: ToolSpec[]; messages: Message[]; allowTools: boolean };
export type ModelReply = { content: AssistantBlock[]; stopReason: StopReason; stopDetail: string; usage: Usage; model: string };

export class RequestRejected extends Error {}

export interface Provider {
  complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply>;
}

export const estimateTokens = (text: string) => Math.ceil(text.length / 4);
export const isToolUse = (block: AssistantBlock): block is ToolUseBlock => block.type === 'tool_use';

export type ApiKey = { name: string; value: string | undefined };
type StreamRequest = { url: string; body: unknown; key: ApiKey | undefined; authorize(key: string): Record<string, string>; signal: AbortSignal };

const Failure = z.object({
  error: z.union([
    z.string().transform((message) => ({ message, code: undefined })),
    z.object({ message: z.string().default(''), code: z.number().optional().catch(undefined) }),
  ]),
});
const NetworkError = z.object({ cause: z.object({ code: z.string() }) });
const HEADER_SAFE = /^[\x21-\x7e]+$/;
const BAD_KEY = /(incorrect|invalid) api key|api key (not valid|expired|not found)/i;

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function usableKey({ name, value }: ApiKey): string {
  if (value === undefined) throw new Error(`no API key: set ${name} in the daemon environment or in secrets.json`);
  if (!HEADER_SAFE.test(value)) throw new Error(`the API key in ${name} contains characters that an HTTP header cannot carry`);
  return value;
}

function failureFrom(host: string, key: ApiKey | undefined, status: number | undefined, message = '', retryAfter: string | null = null): Error {
  if (status === 401 || (status === 400 && BAD_KEY.test(message))) {
    return new Error(key ? `${host} rejected the API key in ${key.name}` : `${host} needs an API key: set apiKeyName in the provider config`);
  }
  const limited = `is limiting requests${retryAfter === null ? '' : `, retry after ${retryAfter}`}`;
  const failed = `failed ${status === undefined ? 'during its reply' : `with HTTP ${status}`}`;
  const text = `${host} ${status === 429 ? limited : failed}${message && `: ${message}`}`;
  const clean = key?.value ? text.replaceAll(key.value, `[redacted:${key.name}]`) : text;
  return status === 400 || status === 413 ? new RequestRejected(clean) : new Error(clean);
}

async function* eventData(body: ReadableStream<Uint8Array>, lost: (error: unknown) => never): AsyncGenerator<string> {
  let unfinished = '';
  try {
    for await (const text of body.pipeThrough(new TextDecoderStream())) {
      const lines = (unfinished + text).split('\n');
      unfinished = lines.pop() ?? '';
      yield* lines.flatMap(dataOf);
    }
  } catch (error) {
    lost(error);
  }
  yield* dataOf(unfinished);
}

function dataOf(line: string): string[] {
  const data = line.startsWith('data:') ? line.slice('data:'.length).trim() : '';
  return data === '' ? [] : [data];
}

export async function* streamJson<T>({ url, body, key, authorize, signal }: StreamRequest, schema: z.ZodType<T>): AsyncGenerator<T> {
  const { host } = new URL(url);
  const headers = { 'content-type': 'application/json', ...(key && authorize(usableKey(key))) };
  const lost = (problem: string) => (error: unknown): never => {
    signal.throwIfAborted();
    throw new Error(`${problem} ${host} (${NetworkError.safeParse(error).data?.cause.code ?? 'network error'})`);
  };
  const response = await fetch(url, { method: 'POST', redirect: 'manual', headers, body: JSON.stringify(body), signal }).catch(lost('cannot reach'));
  if (!response.ok) {
    const text = await response.text().catch(lost('lost the connection to'));
    throw failureFrom(host, key, response.status, Failure.safeParse(parseJson(text)).data?.error.message, response.headers.get('retry-after'));
  }
  if (!response.body) return;
  for await (const data of eventData(response.body, lost('lost the connection to'))) {
    if (data === '[DONE]') return;
    const json = parseJson(data);
    const failure = Failure.safeParse(json).data?.error;
    if (failure) throw failureFrom(host, key, failure.code, failure.message);
    const event = schema.safeParse(json);
    if (!event.success) throw new Error(`${host} sent a malformed reply`);
    yield event.data;
  }
}

export const newCallId = () => `call_${randomBytes(12).toString('hex')}`;
export const cutShort = (url: string) => new Error(`${new URL(url).host} ended its reply early`);
export const objectInput = ({ input }: ToolUseBlock) => (typeof input === 'object' && input !== null && !Array.isArray(input) ? input : {});
