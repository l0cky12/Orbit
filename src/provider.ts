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

const Failure = z.object({ error: z.union([z.string(), z.object({ message: z.string(), code: z.unknown().optional() })]) });
const NetworkError = z.object({ cause: z.object({ code: z.string() }) });
const HEADER_SAFE = /^[\x21-\x7e]+$/;
const BAD_KEY = /(incorrect|invalid) api key|api key (not valid|expired|not found)/i;
const REJECTED_STATUSES = [400, 413];

function parseJson(text: string): unknown {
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

function failureFrom(host: string, key: ApiKey | undefined, status: number | undefined, body: unknown, retryAfter: string | null): Error {
  const failure = Failure.safeParse(body).data?.error;
  const message = typeof failure === 'string' ? failure : (failure?.message ?? '');
  const code = status === undefined ? 'during its reply' : `with HTTP ${status}`;
  if (status === 401 || (status === 400 && BAD_KEY.test(message))) {
    return new Error(key ? `${host} rejected the API key in ${key.name}` : `${host} needs an API key: set apiKeyName in the provider config`);
  }
  const detail = message === '' ? '' : `: ${key?.value ? message.replaceAll(key.value, `[redacted:${key.name}]`) : message}`;
  if (status === 429) return new Error(`${host} is limiting requests${retryAfter === null ? '' : `, retry after ${retryAfter}`}${detail}`);
  const text = `${host} failed ${code}${detail}`;
  return status !== undefined && REJECTED_STATUSES.includes(status) ? new RequestRejected(text) : new Error(text);
}

async function* eventData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  let unfinished = '';
  for await (const text of body.pipeThrough(new TextDecoderStream())) {
    const lines = (unfinished + text).split('\n');
    unfinished = lines.pop() ?? '';
    for (const line of lines) if (line.startsWith('data:')) yield line.slice('data:'.length).trim();
  }
  if (unfinished.startsWith('data:')) yield unfinished.slice('data:'.length).trim();
}

export async function* streamJson<T>({ url, body, key, authorize, signal }: StreamRequest, schema: z.ZodType<T>): AsyncGenerator<T> {
  const { host } = new URL(url);
  const headers = { 'content-type': 'application/json', ...(key && authorize(usableKey(key))) };
  const lost = (problem: string) => (error: unknown) => {
    signal.throwIfAborted();
    throw new Error(`${problem} ${host} (${NetworkError.safeParse(error).data?.cause.code ?? 'network error'})`);
  };
  const response = await fetch(url, { method: 'POST', redirect: 'error', headers, body: JSON.stringify(body), signal }).catch(lost('cannot reach'));
  if (!response.ok) {
    const text = await response.text().catch(lost('lost the connection to'));
    throw failureFrom(host, key, response.status, parseJson(text), response.headers.get('retry-after'));
  }
  if (!response.body) return;
  const events = eventData(response.body);
  try {
    while (true) {
      const { done, value } = await events.next().catch(lost('lost the connection to'));
      if (done || value === '[DONE]') return;
      const json = parseJson(value);
      const failure = Failure.safeParse(json).data?.error;
      if (failure !== undefined) throw failureFrom(host, key, typeof failure === 'object' && typeof failure.code === 'number' ? failure.code : undefined, json, null);
      const event = schema.safeParse(json);
      if (!event.success) throw new Error(`${host} sent a malformed reply`);
      yield event.data;
    }
  } finally {
    await events.return(undefined);
  }
}

export const cutShort = (url: string) => new Error(`${new URL(url).host} ended its reply early`);
export const objectInput = ({ input }: ToolUseBlock) => (typeof input === 'object' && input !== null && !Array.isArray(input) ? input : {});
