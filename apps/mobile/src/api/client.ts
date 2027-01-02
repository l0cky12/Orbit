import { z } from 'zod';
import { AgentEvent, EventsPage, Health, Library, LibraryPreview, Memories, Memory, MemoryTrace, type MemorySource, Overview, Routine, Routines, Run, Runs, Session, Sessions, Skill, SkillList, type RoutineDraft, type Selection, type Settlement, type SkillText } from './schema';
import { PageFile, PageShare, PageView, type PageFormat } from '../pages/schema';
import { parseHomeAddress } from './address';
import { describeCloudFailure, type CloudCode } from './cloud';
import type { Account } from './home';
import { nonceFrom, proofOf } from './identity';
import { Agents, Posted, RoomReply, Rooms, StoppedSubagent, Subagents, type ReplyChoice } from '../rooms/schema';
import { sseReader } from './sse';
import { DraftCardAnswer, type Changes, type Draft } from '../cards/draft-send/schema';
import { PHONE } from '../lib/phone';

const REQUEST_MS = 15_000;
/** agentd asks each CLI for its status and its models, which can take a while. */
const OVERVIEW_MS = 60_000;
/** agentd sends a ping every 15 seconds, so a longer silence means that the connection is dead. */
const SILENCE_MS = 40_000;
/** agentd waits up to a minute while its user unlocks the keyring. */
const VAULT_MS = 70_000;
/** A preview can carry an image of 8 MB. */
const PREVIEW_MS = 60_000;
/** Longer than the 45 seconds that agentd gives a connector, so that its answer arrives. */
const SEND_DRAFT_MS = 60_000;

export type DaemonProblem = 'unreachable' | 'unproven' | 'refused' | 'unsupported' | 'rejected' | 'malformed';

export class DaemonError extends Error {
  readonly problem: DaemonProblem;
  readonly status: number | undefined;
  /** Set when Skydocked Cloud named the failure with a code that this app knows. */
  readonly code: CloudCode | undefined;
  constructor(problem: DaemonProblem, message: string, status?: number, code?: CloudCode) {
    super(message);
    this.name = 'DaemonError';
    this.problem = problem;
    this.status = status;
    this.code = code;
  }
}

type Init = { method?: string; headers: Record<string, string>; body?: string; signal: AbortSignal; redirect: 'error'; credentials: 'omit' };
type SafeInit = Omit<Init, 'redirect' | 'credentials'>;
type Reply = {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } } | null;
  json(): Promise<unknown>;
  text(): Promise<string>;
};
export type Fetch = (url: string, init: Init) => Promise<Reply>;
type Call = { method?: string; body?: unknown; timeoutMs?: number };

const Failure = z.object({ error: z.string() });
const NO_ENDPOINT = 'there is no such endpoint';
const seg = encodeURIComponent;
const FollowUps = z.object({
  sessionId: z.string(),
  paused: z.boolean(),
  messages: z.array(z.object({ id: z.string(), text: z.string(), revision: z.string().optional() })),
});
export type FollowUps = z.infer<typeof FollowUps>;

/** Skydocked Cloud passes on the words of whatever answered, so a signed-in client shows fixed text for each failure and never the words it was sent. */
async function failureOf(reply: Reply, isCloud = false): Promise<DaemonError> {
  const said = Failure.safeParse(await reply.json().catch(() => null)).data?.error;
  if (isCloud) {
    const { problem, message, code } = describeCloudFailure(reply.status, said);
    return new DaemonError(problem, message, reply.status, code);
  }
  if (reply.status === 401) return new DaemonError('refused', 'Skydocked refused the token. Copy it again from the computer.', 401);
  if (reply.status === 404 && said === NO_ENDPOINT) return new DaemonError('unsupported', 'This version of Skydocked on your computer does not have this yet.', 404);
  return new DaemonError('rejected', said ?? `Skydocked answered with error ${reply.status}.`, reply.status);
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

export type Network = { fetch: Fetch; randomBytes: (count: number) => Uint8Array };
export type DaemonOptions = Network & { url: string; token: string; account?: Account };

export class DaemonClient {
  readonly url: string;
  readonly account: Account | undefined;
  readonly #token: string;
  readonly #fetch: Fetch;
  readonly #randomBytes: Network['randomBytes'];

  constructor({ url, token, account, fetch, randomBytes }: DaemonOptions) {
    if (account) {
      const home = parseHomeAddress(url);
      if (!home.ok || home.url !== url) throw new DaemonError('rejected', 'Invalid Skydocked Cloud address.');
    }
    this.url = url;
    this.account = account;
    this.#token = token;
    this.#fetch = fetch;
    this.#randomBytes = randomBytes;
  }

  /** For a feature that keeps its own paths and schemas in its own folder. */
  request = <T>(path: string, schema: z.ZodType<T>, call: Call = {}): Promise<T> => this.#call(path, schema, call);

  health = () => this.#call('/v1/health', Health, { timeoutMs: 8_000 });

  sessions = async () => (await this.#call('/v1/sessions', Sessions)).sessions;
  session = (id: string) => this.#call(`/v1/sessions/${seg(id)}`, Session);
  createSession = (title: string) => this.#call('/v1/sessions', Session, { method: 'POST', body: { title } });
  post = (id: string, message: { text: string; turnId: string; selection?: Selection | undefined; replyTo?: string }) =>
    this.#call(`/v1/sessions/${seg(id)}/messages?concurrent=1${message.replyTo ? '&replyTo=' + seg(message.replyTo) : ''}`, z.object({ result: z.enum(['started', 'duplicate']) }), { method: 'POST', body: { text: message.text, turnId: message.turnId, selection: message.selection } });
  followUps = (id: string) => this.#call(`/v1/sessions/${seg(id)}/follow-ups`, FollowUps);
  enqueueFollowUp = (id: string, message: { id: string; text: string; selection?: Selection | undefined }) =>
    this.#call(`/v1/sessions/${seg(id)}/follow-ups`, FollowUps, { method: 'POST', body: message });
  editFollowUp = (id: string, messageId: string, text: string, revision: string) =>
    this.#call(`/v1/sessions/${seg(id)}/follow-ups/${seg(messageId)}`, FollowUps, { method: 'PATCH', body: { text, revision } });
  cancelFollowUp = (id: string, messageId: string) =>
    this.#call(`/v1/sessions/${seg(id)}/follow-ups/${seg(messageId)}`, FollowUps, { method: 'DELETE' });
  setFollowUpsPaused = (id: string, paused: boolean) =>
    this.#call(`/v1/sessions/${seg(id)}/follow-ups/state`, FollowUps, { method: 'POST', body: { paused } });
  pauseFollowUps = () =>
    this.#call('/v1/sessions/follow-ups/pause', z.object({ paused: z.literal(true) }), { method: 'POST', timeoutMs: 4000 });
  stop = (id: string, turnId: string) =>
    this.#call(`/v1/sessions/${seg(id)}/stop`, z.object({ result: z.enum(['stopped', 'not_running']) }), { method: 'POST', body: { turnId } });
  decide = (id: string, callId: string, decision: 'approve' | 'deny') =>
    this.#call(`/v1/sessions/${seg(id)}/approvals/${seg(callId)}`, z.unknown(), { method: 'POST', body: { decision } });

  settleQuestionCard = (id: string, callId: string, settlement: Settlement) =>
    this.#call(`/v1/sessions/${seg(id)}/question-cards/${seg(callId)}`, z.unknown(), { method: 'POST', body: settlement });
  agents = async () => (await this.#call('/v1/agents', Agents)).agents;
  rooms = async () => (await this.#call('/v1/rooms', Rooms)).rooms;
  room = async (id: string) => (await this.#call(`/v1/rooms/${seg(id)}`, RoomReply)).room;
  createRoom = async (title: string, members: string[]) => (await this.#call('/v1/rooms', RoomReply, { method: 'POST', body: { title, members } })).room;
  setRoomReplies = async (id: string, choice: ReplyChoice) => (await this.#call(`/v1/rooms/${seg(id)}`, RoomReply, { method: 'PATCH', body: choice })).room;
  postToRoom = (id: string, text: string, messageId: string) => this.#call(`/v1/rooms/${seg(id)}/messages`, Posted, { method: 'POST', body: { text, id: messageId } });
  stopRoom = (id: string) => this.#call(`/v1/rooms/${seg(id)}/stop`, z.unknown(), { method: 'POST', body: {} });
  removeRoom = (id: string) => this.#call(`/v1/rooms/${seg(id)}`, z.unknown(), { method: 'DELETE' });
  subagents = async (sessionId: string) => (await this.#call(`/v1/subagents?session=${seg(sessionId)}`, Subagents)).subagents;
  stopSubagent = async (id: string) => (await this.#call(`/v1/subagents/${seg(id)}/stop`, StoppedSubagent, { method: 'POST', body: {} })).subagent;

  /** `configuredOnly` leaves out every other provider, so the answer comes sooner. */
  overview = (configuredOnly = false) => this.#call(configuredOnly ? '/v1/providers?configured=1' : '/v1/providers', Overview, { timeoutMs: OVERVIEW_MS });

  routines = async () => (await this.#call('/v1/routines', Routines)).routines;
  routine = (id: string) => this.#call(`/v1/routines/${seg(id)}`, Routine);
  pauseRoutine = (id: string, paused: boolean, baseUpdatedAt?: string) => this.updateRoutine(id, { paused, baseUpdatedAt });
  runRoutine = (id: string) => this.#call(`/v1/routines/${seg(id)}/run`, Run, { method: 'POST', body: {} });
  runs = async (id: string) => (await this.#call(`/v1/routines/${seg(id)}/runs`, Runs)).runs;

  memories = async (): Promise<Memory[]> => (await this.#call('/v1/memories', Memories)).memories;
  addMemory = (text: string, about: { category?: string | undefined; subject?: string | undefined } = {}) =>
    this.#call('/v1/memories', Memory, { method: 'POST', body: { text, ...about } });
  /** Changes the words of a fact in place, so it keeps its sources and the Bots that read it. */
  editMemory = (id: number, text: string, about: { category?: string | undefined; subject?: string | undefined } = {}) =>
    this.#call(`/v1/memories/${id}`, Memory, { method: 'PATCH', body: { text, ...about } });
  /** Where the facts come from. Empty from a daemon that does not keep it. */
  memorySources = async (): Promise<MemorySource[]> => {
    try {
      return (await this.#call('/v1/memories/sources', MemoryTrace)).sources;
    } catch (error) {
      if (isUnsupported(error)) return [];
      throw error;
    }
  };
  removeMemory = (id: number) => this.#call(`/v1/memories/${id}`, z.unknown(), { method: 'DELETE' });

  skills = () => this.#call('/v1/skills', SkillList);
  skill = (slug: string) => this.#call(`/v1/skills/${seg(slug)}`, Skill);
  createSkill = (skill: SkillText & { slug: string }) => this.#call('/v1/skills', Skill, { method: 'POST', body: skill });
  saveSkill = (slug: string, text: SkillText) => this.#call(`/v1/skills/${seg(slug)}`, Skill, { method: 'PUT', body: text });
  removeSkill = (slug: string) => this.#call(`/v1/skills/${seg(slug)}`, z.unknown(), { method: 'DELETE' });

  draftCard = async (id: string) => (await this.#call(`/v1/draft-cards/${seg(id)}`, DraftCardAnswer)).card;
  saveDraftCard = async (id: string, changes: Changes, revision: number) => (await this.#call(`/v1/draft-cards/${seg(id)}`, DraftCardAnswer, { method: 'PATCH', body: { changes, revision } })).card;
  reviewDraftCard = async (id: string, draft: Draft, revision: number) =>
    (await this.#call(`/v1/draft-cards/${seg(id)}/review`, DraftCardAnswer, { method: 'POST', body: { draft, revision }, timeoutMs: SEND_DRAFT_MS })).card;
  sendDraftCard = async (id: string, draft: Draft, revision: number) =>
    (await this.#call(`/v1/draft-cards/${seg(id)}/send`, DraftCardAnswer, { method: 'POST', body: { draft, revision }, timeoutMs: SEND_DRAFT_MS })).card;
  discardDraftCard = async (id: string, revision: number) => (await this.#call(`/v1/draft-cards/${seg(id)}/discard`, DraftCardAnswer, { method: 'POST', body: { revision } })).card;

  createRoutine = (routine: RoutineDraft) => this.#call('/v1/routines', Routine, { method: 'POST', body: routine });
  updateRoutine = (id: string, { baseUpdatedAt, ...change }: Partial<RoutineDraft> & { paused?: boolean; baseUpdatedAt?: string | undefined }) =>
    this.#call(`/v1/routines/${seg(id)}`, Routine, { method: 'PATCH', body: { ...change, ...(this.account && { baseUpdatedAt }) } });
  removeRoutine = (id: string, baseUpdatedAt?: string) => {
    const version = this.account && baseUpdatedAt ? `?baseUpdatedAt=${seg(baseUpdatedAt)}` : '';
    return this.#call(`/v1/routines/${seg(id)}${version}`, z.unknown(), { method: 'DELETE' });
  };

  library = () => this.#call('/v1/library', Library);
  previewFile = (path: string) => this.#call(`/v1/library/preview?path=${seg(path)}`, LibraryPreview, { timeoutMs: PREVIEW_MS });
  removeFile = (path: string) => this.#call(`/v1/library?path=${seg(path)}`, z.unknown(), { method: 'DELETE' });

  answerVaultForm = (id: string, callId: string, values: Readonly<Record<string, string>> | null) =>
    this.#call(`/v1/sessions/${seg(id)}/vault-forms/${seg(callId)}${values ? '' : '/dismiss'}`, z.unknown(), { method: 'POST', body: values ? { values } : {}, timeoutMs: VAULT_MS });
  page = (id: string, version: number | null, theme: 'light' | 'dark') => this.#call(`/v1/pages/${seg(id)}?theme=${theme}${version === null ? '' : `&version=${version}`}`, PageView, { timeoutMs: PREVIEW_MS });
  exportPage = (id: string, version: number, format: PageFormat) => this.#call(`/v1/pages/${seg(id)}/export?format=${format}&version=${version}`, PageFile, { timeoutMs: PREVIEW_MS });
  sharePage = async (id: string, isShared: boolean) => (await this.#call(`/v1/pages/${seg(id)}/share`, PageShare, { method: isShared ? 'PUT' : 'DELETE' })).share;

  /** One page of the saved events after `after`. An empty page is the end. */
  events = async (id: string, after: number) => (await this.#call(`/v1/sessions/${seg(id)}/events?after=${after}`, EventsPage)).events;

  /** Yields the events after `after` in batches, first the saved ones and then new ones as they happen. An empty batch is a sign of life. */
  async *stream(sessionId: string, after: number, signal: AbortSignal): AsyncGenerator<AgentEvent[]> {
    const limit = deadline(signal);
    limit.extend(SILENCE_MS);
    try {
      const reply = await this.#send(`/v1/sessions/${seg(sessionId)}/stream`, { headers: { accept: 'text/event-stream', 'last-event-id': String(after) }, signal: limit.signal });
      if (!reply.body) throw new DaemonError('malformed', 'Skydocked sent an empty answer.');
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

  /** Yields the bytes of a workspace file as they arrive, so that a large file does not have to fit in memory. */
  async *fileContent(path: string): AsyncGenerator<Uint8Array> {
    const limit = deadline(undefined);
    limit.extend(SILENCE_MS);
    try {
      const reply = await this.#send(`/v1/library/content?path=${seg(path)}`, { headers: {}, signal: limit.signal });
      const reader = reply.body?.getReader();
      let missing = Number(reply.headers.get('content-length') ?? Number.NaN);
      try {
        while (reader) {
          const { done, value } = await this.#guard(reader.read());
          if (done) break;
          limit.extend(SILENCE_MS);
          if (!value) continue;
          missing -= value.length;
          yield value;
        }
      } finally {
        reader?.cancel().catch(() => {});
      }
      if (missing > 0) throw new DaemonError('malformed', 'Skydocked sent only a part of the file. Try again.');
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
      if (!parsed.success) throw new DaemonError('malformed', 'The answer did not come from Skydocked, or from a version this app does not know.');
      return parsed.data;
    } finally {
      limit.done();
    }
  }

  async #send(path: string, init: SafeInit): Promise<Reply> {
    if (this.url.startsWith('http:') && !this.account) await this.#checkIdentity(init.signal);
    const headers = { ...init.headers, authorization: `Bearer ${this.#token}`, ...(this.account && { 'cache-control': 'no-cache, no-store' }) };
    const reply = await this.#request(path, { ...init, headers });
    if (this.account && reply.status === 401) throw new DaemonError('refused', `Your Skydocked Cloud session ended. Sign out in Settings and sign in again. Messages you have not sent stay on this ${PHONE}.`, 401);
    if (reply.status === 409 && path.startsWith('/v1/routines/') && (init.method === 'PATCH' || init.method === 'DELETE')) {
      throw new DaemonError('rejected', 'This routine changed on another device. Reopen it to see the latest version.', 409);
    }
    if (!reply.ok) throw await failureOf(reply, this.account !== undefined);
    return reply;
  }

  /**
   * When Tailscale is off, any network can claim the address of the computer. So the other side must prove that it knows the
   * token before each request that carries it. With https the certificate does this.
   */
  async #checkIdentity(signal: AbortSignal): Promise<void> {
    const nonce = nonceFrom(this.#randomBytes(32));
    const reply = await this.#request(`/identity?nonce=${nonce}`, { headers: {}, signal });
    if (reply.status === 502) throw await failureOf(reply);
    if (!reply.ok) throw new DaemonError('unproven', 'This address does not go through the Skydocked relay, so the token was not sent. Start the relay on the computer, and use the address it prints.');
    const proof = await this.#guard(reply.text());
    if (proof !== proofOf(this.#token, nonce, new URL(this.url).port || '80')) {
      throw new DaemonError('unproven', 'The token does not match the Skydocked at this address, so it was not sent. Check that Tailscale is on, and copy the token again.');
    }
  }

  #request = (path: string, init: SafeInit): Promise<Reply> => this.#guard(this.#fetch(`${this.url}${path}`, { ...init, redirect: 'error', credentials: 'omit' }));

  async #guard<T>(work: Promise<T>): Promise<T> {
    try {
      return await work;
    } catch {
      if (this.account) throw new DaemonError('unreachable', 'Cannot reach Skydocked Cloud. Check your internet connection.');
      throw new DaemonError('unreachable', `Cannot reach Skydocked at ${this.url}. Check that Tailscale is on, and that the computer and the Skydocked relay are running.`);
    }
  }
}

function parseEvent(data: string): AgentEvent {
  try {
    return AgentEvent.parse(JSON.parse(data));
  } catch {
    throw new DaemonError('malformed', 'Skydocked sent an event this app cannot read.');
  }
}

/** The daemon is older than the feature. */
export const isUnsupported = (error: unknown): boolean => error instanceof DaemonError && error.problem === 'unsupported';

export const problemText = (error: unknown): string => (error instanceof DaemonError ? error.message : 'Something went wrong. Try again.');
