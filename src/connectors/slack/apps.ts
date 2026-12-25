import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { z } from 'zod';
import type { Db } from '../../db.js';
import type { EventLog } from '../../events.js';
import type { Keychain } from '../../keychain.js';
import { errorMessage, type Logger } from '../../logger.js';
import { ConnectorProblem } from '../../mcp/connectors.js';
import type { McpServers } from '../../mcp.js';
import { parseJson } from '../../provider.js';
import type { Routines } from '../../routines/routines.js';
import type { Secrets } from '../../secrets.js';
import { readSlackEvent, type OwnBots, type SlackSignal, type SlackTriggerEvent } from '../../triggers/slack-source.js';
import { SlackTriggerChange, SlackTriggerDraft, SlackTriggers } from '../../triggers/slack-triggers.js';
import { SLACK_API, SlackApi, type AskSlack } from './api.js';
import { openSlackDatabase } from './database.js';
import { claimDelivery } from './delivery.js';
import { findChannel, SlackDirectory } from './directory.js';
import { isFromSlack, type SignedRequest } from './signature.js';
import { SlackSocket, SOCKET_TIMING, type SocketTiming } from './socket.js';
import { SLACK_SERVER, TOOLS } from './tools.js';
import { ConnectWorkspace, SlackWorkspaces, TeamId, UserId, type Tokens, type Workspace } from './workspaces.js';

export const SetDelivery = z.strictObject({ channels: z.array(z.string().trim().min(1).max(100)).max(20) });

const CALL_TIMEOUT_MS = 60_000;
const CONNECT_TIMEOUT_MS = 15_000;
const TICK_MS = 1_000;
const RETRY_MS = 30_000;

const Identity = z.object({ team: z.string(), team_id: TeamId, user_id: UserId, bot_id: UserId.optional(), url: z.url() });
const SocketUrl = z.object({ url: z.url({ protocol: /^wss?$/ }) });
const HookBody = z.union([z.object({ type: z.literal('url_verification'), challenge: z.string().max(1_000) }), z.object({ type: z.literal('event_callback'), team_id: z.string() })]);

type Health = { state: 'connected' | 'connecting' | 'waiting' | 'problem'; problem: string | null };
export type SlackSettings = { api: string; timing: SocketTiming };
export const SLACK_SETTINGS: SlackSettings = { api: SLACK_API, timing: SOCKET_TIMING };

/** The Slack connected app: its workspaces, how their events arrive, and what Orbit may post. */
export class SlackApps {
  readonly #workspaces: SlackWorkspaces;
  readonly #triggers: SlackTriggers;
  readonly #routines: Routines;
  readonly #events: EventLog;
  readonly #mcp: McpServers;
  readonly #secrets: Secrets;
  readonly #log: Logger;
  readonly #timing: SocketTiming;
  readonly #db: Db;
  readonly #api: SlackApi;
  readonly #isTaken: (server: string) => boolean;
  readonly #directory = new SlackDirectory();
  readonly #closing = new AbortController();
  /** By app-level token. Workspaces of one app share its connection, because Slack sends each event to only one connection of an app. */
  readonly #sockets = new Map<string, SlackSocket>();
  readonly #heardAt = new Map<string, string>();
  readonly #working = new Set<Promise<void>>();
  #stops: (() => void)[] = [];
  #deliveryProblem: string | null = null;
  #offered = '';

  constructor(deps: { home: string; routines: Routines; events: EventLog; mcp: McpServers; secrets: Secrets; log: Logger; settings: SlackSettings; openVault: () => Promise<Keychain>; isTaken(server: string): boolean }) {
    this.#workspaces = new SlackWorkspaces(deps);
    this.#db = openSlackDatabase(deps.home);
    this.#triggers = new SlackTriggers({ db: this.#db, routines: deps.routines, secrets: deps.secrets });
    this.#routines = deps.routines;
    this.#events = deps.events;
    this.#mcp = deps.mcp;
    this.#secrets = deps.secrets;
    this.#log = deps.log;
    this.#timing = deps.settings.timing;
    this.#api = new SlackApi(deps.settings.api, this.#closing.signal);
    this.#isTaken = deps.isTaken;
  }

  start(): void {
    const every = (ms: number, work: () => void) => {
      const timer = setInterval(work, ms);
      this.#stops.push(() => clearInterval(timer));
    };
    this.#work('Slack could not start', () => this.#load());
    every(RETRY_MS, () => {
      this.#work('the Slack tokens could not be read', () => this.#load());
      this.#settle();
    });
    every(TICK_MS, () => this.#work('a Slack event could not start its routine', async () => this.#triggers.tick()));
    this.#stops.push(this.#events.subscribe((sessionId) => this.#work('a routine could not deliver to Slack', () => this.#deliver(sessionId))));
  }

  overview() {
    return {
      workspaces: this.#workspaces.all().map((workspace) => {
        const { id, name, host, mode, deliverTo } = workspace;
        return { id, name, host, mode, deliverTo, ...this.#healthOf(workspace), lastEventAt: this.#heardAt.get(id) ?? null, eventsPath: mode === 'events' ? `/slack/events/${id}` : null };
      }),
      triggers: this.#triggers.overview(),
      routines: this.#routines.list().map(({ id, title }) => ({ id, title })),
      deliveryProblem: this.#deliveryProblem,
    };
  }

  async connect(input: ConnectWorkspace) {
    const tokens: Tokens = { bot: input.botToken, event: input.mode === 'socket' ? input.appToken : input.signingSecret };
    this.#secrets.hideRotating('slack sign-in', [tokens.bot, tokens.event]);
    const identity = await this.#checked('bot token', this.#api.as(tokens.bot)('auth.test', {}, Identity));
    if (input.mode === 'socket') await this.#checked('app-level token', this.#openSocket(tokens.event));
    const { team_id: id, team: name, user_id: botUserId, bot_id: botId = null, url } = identity;
    const deliverTo = this.#workspaces.get(id)?.deliverTo ?? [];
    await this.#inKeychain(this.#workspaces.save({ id, name, host: new URL(url).host, botUserId, botId, mode: input.mode, deliverTo }, tokens));
    this.#sync();
    return this.overview();
  }

  async remove(id: string): Promise<boolean> {
    if (!this.#workspaces.get(id)) return false;
    await this.#inKeychain(this.#workspaces.remove(id));
    this.#triggers.removeWorkspace(id);
    this.#heardAt.delete(id);
    this.#sync();
    return true;
  }

  async setDelivery(id: string, { channels }: z.infer<typeof SetDelivery>) {
    const { ask } = this.#connected(id);
    const found = await Promise.all(channels.map((channel) => findChannel(ask, channel))).catch((error: unknown) => {
      throw new ConnectorProblem('invalid', errorMessage(error));
    });
    const workspace = this.#workspaces.get(id);
    if (!workspace) throw new ConnectorProblem('missing', 'there is no such Slack workspace');
    this.#workspaces.update({ ...workspace, deliverTo: [...new Map(found.map((channel) => [channel.id, channel])).values()] });
    return this.overview();
  }

  addTrigger(draft: z.infer<typeof SlackTriggerDraft>) {
    this.#checkTrigger(draft);
    this.#triggers.create(draft);
    return this.overview();
  }

  updateTrigger(id: string, change: z.infer<typeof SlackTriggerChange>) {
    this.#checkTrigger(change);
    if (!this.#triggers.update(id, change)) throw new ConnectorProblem('missing', 'there is no such Slack trigger');
    return this.overview();
  }

  removeTrigger = (id: string): boolean => this.#triggers.remove(id);

  /** Answers a request to the public address of a workspace. The signature is its only proof, so nothing in the body is read before it holds. */
  receiveHook(id: string, request: SignedRequest): { status: number; body: unknown } {
    const workspace = this.#workspaces.get(id);
    const tokens = this.#workspaces.tokensOf(id);
    if (workspace?.mode !== 'events' || !tokens || !isFromSlack(tokens.event, request)) return { status: 401, body: { error: 'the request is not signed by Slack' } };
    const raw = parseJson(request.body.toString());
    const hook = HookBody.safeParse(raw).data;
    if (!hook) return { status: 400, body: { error: 'the request is not a Slack event' } };
    if (hook.type === 'url_verification') {
      this.#heardAt.set(id, new Date().toISOString());
      return { status: 200, body: { challenge: hook.challenge } };
    }
    // An app has one request URL, so the events of all its workspaces arrive at the address of one of them.
    if (this.#workspaces.tokensOf(hook.team_id)?.event !== tokens.event) return { status: 400, body: { error: 'the event belongs to another workspace' } };
    this.#receive(raw, 'events');
    return { status: 200, body: {} };
  }

  async close(): Promise<void> {
    for (const stop of this.#stops) stop();
    this.#stops = [];
    this.#closing.abort(new Error('the daemon is stopping'));
    for (const socket of this.#sockets.values()) socket.close();
    this.#sockets.clear();
    await Promise.allSettled(this.#working);
    this.#db.close();
  }

  /** Runs in the background, and lets the daemon wait for it before the database closes. */
  #work(failure: string, work: () => Promise<void>): void {
    const done = Promise.resolve()
      .then(work)
      .catch((error: unknown) => {
        if (!this.#closing.signal.aborted) this.#log.error(failure, { error: errorMessage(error) });
      })
      .finally(() => this.#working.delete(done));
    this.#working.add(done);
  }

  async #load(): Promise<void> {
    if (this.#workspaces.all().every(({ id }) => this.#workspaces.tokensOf(id))) return;
    await this.#workspaces.load();
    this.#sync();
    this.#settle();
  }

  async #checked<T>(what: string, asked: Promise<T>): Promise<T> {
    try {
      return await asked;
    } catch (error) {
      throw new ConnectorProblem('invalid', `The ${what} did not work. ${this.#secrets.redact(errorMessage(error))}`);
    }
  }

  async #inKeychain(change: Promise<void>): Promise<void> {
    try {
      await change;
    } catch (error) {
      throw new ConnectorProblem('unreachable', `The keychain of this computer did not take the change. ${this.#secrets.redact(errorMessage(error))}`);
    }
  }

  #connected(id: string): { workspace: Workspace; ask: AskSlack } {
    const workspace = this.#workspaces.get(id);
    if (!workspace) throw new ConnectorProblem('missing', 'there is no such Slack workspace');
    const tokens = this.#workspaces.tokensOf(id);
    if (!tokens) throw new ConnectorProblem('conflict', this.#workspaces.problemOf(id) ?? 'the tokens of this workspace are not loaded yet');
    return { workspace, ask: this.#api.as(tokens.bot) };
  }

  #checkTrigger({ workspace, routine }: { workspace?: string | undefined; routine?: string | undefined }): void {
    if (workspace !== undefined && !this.#workspaces.get(workspace)) throw new ConnectorProblem('invalid', 'there is no such Slack workspace');
    if (routine !== undefined && !this.#routines.get(routine)) throw new ConnectorProblem('invalid', 'there is no such routine');
  }

  #healthOf({ id, mode }: Workspace): Health {
    const tokens = this.#workspaces.tokensOf(id);
    const missing = this.#workspaces.problemOf(id);
    if (!tokens) return { state: missing === null ? 'connecting' : 'problem', problem: missing };
    if (mode === 'events') return { state: this.#heardAt.has(id) ? 'connected' : 'waiting', problem: null };
    const state = this.#sockets.get(tokens.event)?.state ?? { kind: 'connecting', error: null };
    if (state.kind === 'connected') return { state: 'connected', problem: null };
    return state.kind === 'refused' ? { state: 'problem', problem: state.error } : { state: 'connecting', problem: state.error };
  }

  async #openSocket(appToken: string): Promise<string> {
    return (await this.#api.as(appToken)('apps.connections.open', {}, SocketUrl)).url;
  }

  /** Makes the open connections and the offered tools fit the workspaces. */
  #sync(): void {
    if (this.#closing.signal.aborted) return;
    const connected = this.#workspaces.all().flatMap((workspace) => {
      const tokens = this.#workspaces.tokensOf(workspace.id);
      return tokens ? [{ workspace, tokens }] : [];
    });
    const wanted = new Set(connected.filter(({ workspace }) => workspace.mode === 'socket').map(({ tokens }) => tokens.event));
    for (const [token, socket] of this.#sockets) {
      if (wanted.has(token) && socket.state.kind !== 'refused') continue;
      socket.close();
      this.#sockets.delete(token);
    }
    for (const token of wanted) {
      if (this.#sockets.has(token)) continue;
      this.#sockets.set(token, new SlackSocket({ open: () => this.#openSocket(token), onEvent: (payload) => this.#receive(payload, 'socket'), log: this.#log, timing: this.#timing }));
    }
    this.#offerTools(connected.map(({ workspace }) => workspace));
  }

  #receive(raw: unknown, mode: Workspace['mode']): void {
    const signal = readSlackEvent(raw, this.#ownBots());
    if (!signal || this.#workspaces.get(signal.team)?.mode !== mode) return;
    this.#heardAt.set(signal.team, new Date().toISOString());
    this.#triggers.receive(signal);
    this.#settle();
  }

  #settle(): void {
    this.#work('a Slack event has to wait', () => this.#triggers.settle((signal, receivedAt) => this.#describe(signal, receivedAt)));
  }

  async #describe({ team, type, dedupeKey, channel, sender, isBot, text, ts, thread }: SlackSignal, receivedAt: string): Promise<SlackTriggerEvent> {
    const { workspace, ask } = this.#connected(team);
    const [place, person] = await Promise.all([this.#directory.channel(ask, team, channel), this.#directory.user(ask, team, sender)]);
    return { source: 'slack', type, dedupeKey, receivedAt, payload: { workspace: { id: team, name: workspace.name }, channel: place, sender: { ...person, isBot: isBot || person.isBot }, text, ts, thread } };
  }

  #ownBots(): OwnBots {
    const all = this.#workspaces.all();
    return { users: new Set(all.map(({ botUserId }) => botUserId)), bots: new Set(all.flatMap(({ botId }) => botId ?? [])) };
  }

  async #deliver(sessionId: string): Promise<void> {
    const delivery = claimDelivery(sessionId, { db: this.#db, events: this.#events, routines: this.#routines, workspaces: this.#workspaces.all() });
    if (delivery === null) return;
    try {
      if ('problem' in delivery) throw new Error(delivery.problem);
      const { workspace, channel, text } = delivery;
      await this.#connected(workspace.id).ask('chat.postMessage', { channel: channel.id, text, unfurl_links: false, unfurl_media: false }, z.object({ ts: z.string() }));
      this.#deliveryProblem = null;
    } catch (error) {
      this.#deliveryProblem = this.#secrets.redact(errorMessage(error));
      throw error;
    }
  }

  #offerTools(workspaces: Workspace[]): void {
    const hosts = workspaces.map(({ host }) => host).join(' ');
    if (hosts === this.#offered) return;
    this.#offered = hosts;
    if (this.#isTaken(SLACK_SERVER)) {
      this.#log.error('another MCP server has the name that Orbit needs for Slack, so the Slack tools are left out', { server: SLACK_SERVER });
      return;
    }
    if (workspaces.length === 0) this.#mcp.remove(SLACK_SERVER);
    else this.#mcp.replace(SLACK_SERVER, { timeoutMs: CALL_TIMEOUT_MS, connectTimeoutMs: CONNECT_TIMEOUT_MS, isSafe: () => false, open: () => this.#serve(workspaces) });
  }

  /** Each call names its workspace, so an approval always shows where a message goes. */
  #serve(workspaces: Workspace[]): Transport {
    const mcp = new McpServer({ name: SLACK_SERVER, version: '0.1.0' });
    const named = z.enum(workspaces.map(({ host }) => host)).describe('The Slack workspace to use');
    for (const { name, description, readOnly, input, run } of TOOLS) {
      mcp.registerTool(name, { description, inputSchema: input.extend({ workspace: named }), annotations: { readOnlyHint: readOnly } }, async ({ workspace: host, ...values }, { signal }) => {
        const tokens = this.#workspaces.tokensOf(this.#workspaces.all().find((each) => each.host === host)?.id ?? '');
        if (!tokens) throw new Error(`${String(host)} is no longer connected`);
        return { content: [{ type: 'text', text: JSON.stringify(await run(values, this.#api.as(tokens.bot, signal))) }] };
      });
    }
    const [ours, theirs] = InMemoryTransport.createLinkedPair();
    void mcp.connect(theirs);
    return ours;
  }
}
