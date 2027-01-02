import { scriptedReview } from '../src/fake.js';
import type { ApiClient } from '../src/client.js';
import type { AgentEvent } from '../src/events.js';
import type { Message, ModelListener, ModelReply, ModelRequest, Provider } from '../src/provider.js';
import type { RoomView } from '../src/multi-agent/rooms.js';
import type { SubagentView } from '../src/multi-agent/subagents.js';
import { Session, until } from './helpers.js';

type Line = string | { tool: string; input: unknown };
export type Scene = { who: string; heard: string; results: string[]; request: ModelRequest; signal: AbortSignal; write: (text: string) => void };

const textIn = (message: Message | undefined) => (message?.content ?? []).flatMap((block) => (block.type === 'text' ? [String(block.text)] : [])).join('\n');
const resultsIn = (message: Message | undefined) => (message?.content ?? []).flatMap((block) => (block.type === 'tool_result' ? [String(block.content)] : []));

/** A provider that answers as the Bot whose instructions are in the request. */
export class Cast implements Provider {
  readonly scenes: Scene[] = [];
  readonly #play: (scene: Scene) => Line | Promise<Line>;
  #calls = 0;

  constructor(play: (scene: Scene) => Line | Promise<Line>) {
    this.#play = play;
  }

  heardBy = (who: string) => this.scenes.filter((scene) => scene.who === who).map(({ heard }) => heard);

  async complete(request: ModelRequest, signal: AbortSignal, listener?: ModelListener): Promise<ModelReply> {
    const last = request.messages.at(-1);
    const scene = { who: /You are (\w+)\./.exec(request.system)?.[1] ?? '', heard: textIn(last), results: resultsIn(last), request: structuredClone(request), signal, write: (text: string) => listener?.onText?.(text) };
    const review = scriptedReview(request);
    if (!review) this.scenes.push(scene);
    const line = review ?? await this.#play(scene);
    const usage = { contextTokens: 10, outputTokens: 10 };
    if (typeof line === 'string') return { content: [{ type: 'text', text: line }], stopReason: 'end_turn', stopDetail: 'end_turn', usage, model: 'cast' };
    return { content: [{ type: 'tool_use', id: `cast_${++this.#calls}_${Date.now()}`, name: line.tool, input: line.input }], stopReason: 'tool_use', stopDetail: 'tool_use', usage, model: 'cast' };
  }
}

export function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

export type Bots = Record<string, Session>;

/** Gives each name a session and puts them all on the roster, the way the desktop app does. */
export async function enlist(api: ApiClient, ...names: string[]): Promise<Bots> {
  const sessions = await Promise.all(names.map(async (name) => [name, await Session.create(api)] as const));
  await syncBots(api, Object.fromEntries(sessions));
  return Object.fromEntries(sessions);
}

export const syncBots = (api: ApiClient, bots: Bots) =>
  api.call('PUT', '/v1/agents', { agents: Object.entries(bots).map(([name, { id }]) => ({ id: `bot-${name.toLowerCase()}`, name, instructions: `You are ${name}.`, sessionId: id })) });

export const rejoin = (api: ApiClient, bots: Bots): Bots => Object.fromEntries(Object.entries(bots).map(([name, { id }]) => [name, new Session(api, id)]));

export const turnsOf = async (session: Session) => (await session.events()).filter((event): event is Extract<AgentEvent, { kind: 'turn_started' }> => event.kind === 'turn_started');
export const turnWith = (session: Session, text: string) =>
  until(`a finished turn with ${text}`, async () => {
    const events = await session.events();
    const turn = events.find((event) => event.kind === 'turn_started' && event.text.includes(text));
    return turn?.kind === 'turn_started' && events.some((event) => event.kind === 'turn_ended' && event.turnId === turn.turnId) && turn;
  });

export const readRoom = async (api: ApiClient, id: string) => (await api.call<{ room: RoomView }>('GET', `/v1/rooms/${id}`)).room;
export const quietRoom = (api: ApiClient, id: string) =>
  until('the room to go quiet', async () => {
    const room = await readRoom(api, id);
    return !room.routing && room.members.every(({ status }) => status === 'idle') && room.messages.at(-1)?.kind !== 'user' && room;
  });
export const workersOf = async (api: ApiClient, session: Session) => (await api.call<{ subagents: SubagentView[] }>('GET', `/v1/subagents?session=${session.id}`)).subagents;

/** Sends as the desktop and the phone do: a second message can start before the first has an answer. */
export function client(api: ApiClient, root: Session) {
  const path = '/v1/sessions/' + root.id;
  const send = (turnId: string, text: string, reply?: number) =>
    api.call<{ result: string }>('POST', path + '/messages?concurrent=1' + (reply ? '&replyTo=t' + reply : ''), { turnId, text });
  const done = async (turnId: string) =>
    until(turnId, async () => (await root.events()).find((e) => e.kind === 'turn_ended' && e.turnId === turnId));
  return { send, done };
}
