import { z } from 'zod';
import { AgentEvent, Health, Memories, Overview, Routine, Routines, Run, Runs, Session, Sessions, type Memory, type Selection } from './schema';
import { sseReader } from './sse';

const REQUEST_MS = 15_000;
/** agentd asks each CLI for its status and its models, which can take a while. */
const OVERVIEW_MS = 60_000;
/** agentd sends a ping every 15 seconds, so a longer silence means that the connection is dead. */
const SILENCE_MS = 40_000;

export type DaemonProblem = 'unreachable' | 'refused' | 'unsupported' | 'rejected' | 'malformed';

export class DaemonError extends Error {
  readonly problem: DaemonProblem;
  readonly status: number | undefined;
  constructor(problem: DaemonProblem, message: string, status?: number) {
    super(message);
    this.name = 'DaemonError';
    this.problem = problem;
    this.status = status;
  }
}

type Init = { method?: string; headers: Record<string, string>; body?: string; signal: AbortSignal; redirect: 'error'; credentials: 'omit' };
type Reply = {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } } | null;
  json(): Promise<unknown>;
};
export type Fetch = (url: string, init: Init) => Promise<Reply>;
type Call = { method?: string; body?: unknown; timeoutMs?: number };

const Failure = z.object({ error: z.string() });
const NO_ENDPOINT = 'there is no such endpoint';
const seg = encodeURIComponent;

async function failureOf(reply: Reply): Promise<DaemonError> {
  const said = Failure.safeParse(await reply.json().catch(() => null)).data?.error;
  if (reply.status === 401) {
    const viaRelay = reply.headers.get('x-orbit-relay') !== null;
    return new DaemonError('refused', viaRelay ? 'The token is wrong. Copy it again from the computer.' : 'Orbit refused the connection. Either the token is wrong, or this address does not go through the Orbit relay.', 401);
  }
  if (reply.status === 404 && said === NO_ENDPOINT) return new DaemonError('unsupported', 'This version of Orbit on your computer does not have this yet.', 404);
  return new DaemonError('rejected', said ?? `Orbit answered with error ${reply.status}.`, reply.status);
}

/** Stops a request when the caller gives up, or when `expire` runs. */
function deadline(outer: AbortSignal | undefined) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (outer?.aborted) stop();
  outer?.addEventListener('abort', stop);
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    signal: controller.signal,
    extend(ms: number) {
      clearTimeout(timer);
      timer = setTimeout(stop, ms);
    },
    done() {
      clearTimeout(timer);
      outer?.removeEventListener('abort', stop);
    },
  };
}

export type DaemonOptions = { url: string; token: string; fetch: Fetch };

export class DaemonClient {
  readonly url: string;
  readonly #token: string;
  readonly #fetch: Fetch;

  constructor({ url, token, fetch }: DaemonOptions) {
    this.url = url;
    this.#token = token;
    this.#fetch = fetch;
  }

  health = () => this.#call('/v1/health', Health, { timeoutMs: 8_000 });

  sessions = async () => (await this.#call('/v1/sessions', Sessions)).sessions;
  session = (id: string) => this.#call(`/v1/sessions/${seg(id)}`, Session);
  createSession = (title: string) => this.#call('/v1/sessions', Session, { method: 'POST', body: { title } });
  post = (id: string, message: { text: string; turnId: string; selection?: Selection | undefined }) =>
    this.#call(`/v1/sessions/${seg(id)}/messages`, z.object({ result: z.enum(['started', 'duplicate']) }), { method: 'POST', body: message });
  stop = (id: string, turnId: string) =>
    this.#call(`/v1/sessions/${seg(id)}/stop`, z.object({ result: z.enum(['stopped', 'not_running']) }), { method: 'POST', body: { turnId } });
  decide = (id: string, callId: string, decision: 'approve' | 'deny') =>
    this.#call(`/v1/sessions/${seg(id)}/approvals/${seg(callId)}`, z.unknown(), { method: 'POST', body: { decision } });

  overview = () => this.#call('/v1/providers', Overview, { timeoutMs: OVERVIEW_MS });

  routines = async () => (await this.#call('/v1/routines', Routines)).routines;
  routine = (id: string) => this.#call(`/v1/routines/${seg(id)}`, Routine);
  pauseRoutine = (id: string, paused: boolean) => this.#call(`/v1/routines/${seg(id)}`, Routine, { method: 'PATCH', body: { paused } });
  runRoutine = (id: string) => this.#call(`/v1/routines/${seg(id)}/run`, Run, { method: 'POST', body: {} });
  runs = async (id: string) => (await this.#call(`/v1/routines/${seg(id)}/runs`, Runs)).runs;

  memories = async (): Promise<Memory[]> => (await this.#call('/v1/memories', Memories)).memories;
  addMemory = (text: string) => this.#call('/v1/memories', z.unknown(), { method: 'POST', body: { text } });
  removeMemory = (id: number) => this.#call(`/v1/memories/${id}`, z.unknown(), { method: 'DELETE' });

  /** Yields the events after `after` in batches, first the saved ones and then new ones as they happen. An empty batch is a sign of life. */
  async *stream(sessionId: string, after: number, signal: AbortSignal): AsyncGenerator<AgentEvent[]> {
    const limit = deadline(signal);
    limit.extend(SILENCE_MS);
    try {
      const reply = await this.#send(`/v1/sessions/${seg(sessionId)}/stream`, { headers: { accept: 'text/event-stream', 'last-event-id': String(after) }, signal: limit.signal });
      if (!reply.body) throw new DaemonError('malformed', 'Orbit sent an empty answer.');
      const reader = reply.body.getReader();
      const decoder = new TextDecoder();
      const read = sseReader();
      try {
        while (true) {
          const { done, value } = await this.#guard(reader.read());
          if (done) return;
          limit.extend(SILENCE_MS);
          yield read(decoder.decode(value, { stream: true })).map(parseEvent);
        }
      } finally {
        reader.cancel().catch(() => {});
      }
    } finally {
      limit.done();
    }
  }

  async #call<T>(path: string, schema: z.ZodType<T>, { method = 'GET', body, timeoutMs = REQUEST_MS }: Call = {}): Promise<T> {
    const limit = deadline(undefined);
    limit.extend(timeoutMs);
    try {
      const reply = await this.#send(path, {
        method,
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        signal: limit.signal,
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      const parsed = schema.safeParse(await reply.json().catch(() => undefined));
      if (!parsed.success) throw new DaemonError('malformed', 'The answer did not come from Orbit, or from a version this app does not know.');
      return parsed.data;
    } finally {
      limit.done();
    }
  }

  async #send(path: string, init: Omit<Init, 'redirect' | 'credentials'>): Promise<Reply> {
    const headers = { ...init.headers, authorization: `Bearer ${this.#token}` };
    const reply = await this.#guard(this.#fetch(`${this.url}${path}`, { ...init, headers, redirect: 'error', credentials: 'omit' }));
    if (!reply.ok) throw await failureOf(reply);
    return reply;
  }

  async #guard<T>(work: Promise<T>): Promise<T> {
    try {
      return await work;
    } catch {
      throw new DaemonError('unreachable', `Cannot reach Orbit at ${this.url}. Check that Tailscale is on, and that the computer and the Orbit relay are running.`);
    }
  }
}

function parseEvent(data: string): AgentEvent {
  try {
    return AgentEvent.parse(JSON.parse(data));
  } catch {
    throw new DaemonError('malformed', 'Orbit sent an event this app cannot read.');
  }
}

export const problemText = (error: unknown): string => (error instanceof DaemonError ? error.message : 'Something went wrong. Try again.');
