import type { Writable } from 'node:stream';
import { z } from 'zod';
import { untilAborted } from '../abort.js';
import type { CommandResult } from '../process.js';
import { parseJson } from '../provider.js';

const NO_SUCH_METHOD = -32601;
export const SIGN_IN_NEEDED = -32000;
const LONGEST_LINE = 16 * 1_048_576;

const Incoming = z.object({
  id: z.union([z.number(), z.string()]).nullish(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string().default(''), data: z.unknown().optional() }).optional(),
});
const Update = z.object({ update: z.looseObject({ sessionUpdate: z.string() }) });
export type AgentUpdate = z.infer<typeof Update>['update'];

export class AgentError extends Error {
  constructor(readonly code: number, message: string) { super(message); }
}
/** The agent started a tool of its own. The connection is over, and so is its process. */
export class OwnToolUsed extends Error {}

export type Start = (options: { feed: (input: Writable) => void; onOutput: (chunk: Buffer, from: 'stdout' | 'stderr') => void; signal: AbortSignal }) => Promise<CommandResult>;

/** One running agent. agentd offers it no files, no terminal and no permission, and ends it when it reaches for a tool. */
export class Connection {
  readonly #waiting = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();
  readonly #ended = new AbortController();
  #input: Writable | undefined;
  #unfinished = '';
  #errors = '';
  #next = 1;
  onUpdate: ((update: AgentUpdate) => void) | undefined;

  /** Runs `use` with the agent and stops the agent when `use` is done. */
  static async with<T>(start: Start, signal: AbortSignal, use: (agent: Connection) => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    const agent = new Connection();
    const running = start({
      feed: (input) => { agent.#input = input; },
      onOutput: (chunk, from) => agent.#read(chunk, from),
      signal: AbortSignal.any([signal, agent.#ended.signal]),
    }).then(
      ({ outcome }) => agent.#fail(new Error(`it stopped${outcome.kind === 'exited' ? ` with exit code ${outcome.code}` : ''}${agent.#errors.trim() && `: ${agent.#errors.trim().slice(-300)}`}`)),
      (error: unknown) => agent.#fail(error as Error),
    );
    try {
      return await untilAborted(AbortSignal.any([signal, agent.#ended.signal]), use(agent));
    } finally {
      agent.#fail(new Error('the agent was stopped'));
      await running;
    }
  }

  async request<T>(method: string, params: object, reply: z.ZodType<T>): Promise<T> {
    this.#ended.signal.throwIfAborted();
    const id = this.#next++;
    const answer = new Promise<unknown>((resolve, reject) => this.#waiting.set(id, { resolve, reject }));
    this.#send({ id, method, params });
    const parsed = reply.safeParse(await answer);
    if (!parsed.success) throw new Error(`it sent a malformed answer to ${method}`);
    return parsed.data;
  }

  #send(message: object): void {
    this.#input?.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  }

  #fail(error: Error): void {
    for (const { reject } of this.#waiting.values()) reject(error);
    this.#waiting.clear();
    this.#ended.abort(error);
  }

  #read(chunk: Buffer, from: 'stdout' | 'stderr'): void {
    if (from === 'stderr') {
      this.#errors = (this.#errors + chunk.toString()).slice(-4_000);
      return;
    }
    const lines = (this.#unfinished + chunk.toString()).split('\n');
    this.#unfinished = lines.pop() ?? '';
    if (this.#unfinished.length > LONGEST_LINE) return this.#fail(new Error('it sent a line that is too long'));
    for (const line of lines) this.#take(line);
  }

  #take(line: string): void {
    const message = Incoming.safeParse(parseJson(line)).data;
    if (!message || this.#ended.signal.aborted) return;
    const { id, method, params, result, error } = message;
    if (method === undefined) {
      const waiting = typeof id === 'number' ? this.#waiting.get(id) : undefined;
      if (!waiting) return;
      this.#waiting.delete(id as number);
      if (error) waiting.reject(new AgentError(error.code, describe(error)));
      else waiting.resolve(result);
      return;
    }
    if (method === 'session/request_permission') return this.#fail(new OwnToolUsed());
    if (method === 'session/update') {
      const update = Update.safeParse(params).data?.update;
      if (update?.sessionUpdate === 'tool_call' || update?.sessionUpdate === 'tool_call_update') return this.#fail(new OwnToolUsed());
      if (update) this.onUpdate?.(update);
      return;
    }
    if (id != null) this.#send({ id, error: { code: NO_SUCH_METHOD, message: 'Skydocked does not offer this' } });
  }
}

const Details = z.object({ details: z.string() });
const describe = ({ message, data }: { message: string; data?: unknown }) => {
  const details = typeof data === 'string' ? data : Details.safeParse(data).data?.details;
  return details && !message.includes(details) ? `${message}: ${details}` : message;
};
