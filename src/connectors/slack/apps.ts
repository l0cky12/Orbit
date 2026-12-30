import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { z } from 'zod';
import type { Db } from '../../db.js';
import type { EventLog } from '../../events.js';
import type { Keychain } from '../../keychain.js';
import { errorMessage, type Fixed, type Logger } from '../../logger.js';
import { describeError } from '../../log-fields.js';
import { ConnectorProblem } from '../../mcp/connectors.js';
import type { McpServers } from '../../mcp.js';
import { parseJson } from '../../provider.js';
import type { Routines } from '../../routines/routines.js';
import type { Secrets } from '../../secrets.js';
import { readSlackEvent, type OwnBots, type SlackSignal, type SlackTriggerEvent } from '../../triggers/slack-source.js';
import { SlackTriggerChange, SlackTriggerDraft, SlackTriggers } from '../../triggers/slack-triggers.js';
import { SLACK_API, SlackApi, SlackRefusal, type AskSlack } from './api.js';
import { openSlackDatabase } from './database.js';
import { claimDelivery, cutOffDelivery, NOT_SENT, planDelivery, plannedDeliveries, settleDelivery, UNPLANNED, UNSURE } from './delivery.js';
import { findChannel, findDraftChannel, SlackDirectory } from './directory.js';
import { isFromSlack, type SignedRequest } from './signature.js';
import { SlackSocket, SOCKET_TIMING, type SocketTiming } from './socket.js';
import { SLACK_SERVER, TOOLS } from './tools.js';
import { ChannelId, ConnectWorkspace, SlackWorkspaces, TeamId, UserId, type Channel, type Tokens, type Workspace } from './workspaces.js';

export const SetDelivery = z.strictObject({ channels: z.array(z.string().trim().min(1).max(100)).max(20) });

const CALL_TIMEOUT_MS = 60_000;
const CONNECT_TIMEOUT_MS = 15_000;
const TICK_MS = 1_000;
const RETRY_MS = 30_000;
const HOOK_PATH = '/slack/events';
const GONE = 'there is no such Slack workspace any more, or it was connected again';

const Identity = z.object({ team: z.string(), team_id: TeamId, user_id: UserId, bot_id: UserId.optional(), url: z.url() });
const SocketUrl = z.object({ url: z.url({ protocol: /^wss?$/ }) });
const SentTo = z.object({ team_id: z.string() });
const DraftPost = z.object({
  channel: ChannelId,
  ts: z.string().regex(/^\d{1,12}\.\d{1,9}$/),
  message: z.object({ thread_ts: z.string().optional() }).optional(),
});
const DraftThread = z.object({ messages: z.array(z.object({ ts: z.string(), thread_ts: z.string().optional() })) });
const HookBody = z.union([z.object({ type: z.literal('url_verification'), challenge: z.string().max(1_000) }), SentTo.extend({ type: z.literal('event_callback') })]);

type Health = { state: 'connected' | 'connecting' | 'waiting' | 'problem'; problem: string | null };
export type SlackSettings = { api: string; timing: SocketTiming };
export type DraftWorkspace = Pick<Workspace, 'id' | 'name' | 'host'>;
export type SlackDestination = { workspace: DraftWorkspace; channel: Channel };
export const SLACK_SETTINGS: SlackSettings = { api: SLACK_API, timing: SOCKET_TIMING };

/** The Slack connected app: its workspaces, how their events arrive, and what Skydocked may post. */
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
  /** By workspace, its last event and the token or secret that proved it. A new one has proved nothing yet. */
  readonly #heard = new Map<string, { at: string; proof: string | undefined }>();
  /** By workspace, the channels that the user asked for last. */
  readonly #newestDelivery = new Map<string, string[]>();
  /** By workspace, why its events wait. */
  readonly #waits = new Map<string, string>();
  /** By workspace, how many events were dropped since Slack last answered. */
  readonly #expired = new Map<string, number>();
  readonly #working = new Set<Promise<void>>();
  #canRun = () => true;
  #stops: (() => void)[] = [];
  /** Stays until agentd stops, because a later delivery does not tell if the reply arrived. */
  #cutOff: string | null = null;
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

  start(canRun = () => true): void {
    this.#canRun = canRun;
    const every = (ms: number, work: () => void) => {
      const timer = setInterval(work, ms);
      this.#stops.push(() => clearInterval(timer));
    };
    this.#cutOff = cutOffDelivery(this.#db);
    this.#catchUp();
    every(RETRY_MS, () => this.#catchUp());
    every(TICK_MS, () => this.#startRuns());
    this.#stops.push(this.#events.subscribe((sessionId) => this.#deliverLater(sessionId)));
  }

  overview() {
    return {
      workspaces: this.#workspaces.all().map((workspace) => {
        const { id, name, host, mode, deliverTo } = workspace;
        const { state, problem } = this.#healthOf(workspace);
        return { id, name, host, mode, deliverTo, state, problem: problem ?? this.#eventProblemOf(id), lastEventAt: this.#heardAt(id), eventsPath: mode === 'events' ? HOOK_PATH : null };
      }),
      triggers: this.#triggers.overview(),
      routines: this.#routines.list().map(({ id, title }) => ({ id, title })),
      deliveryProblem: [this.#cutOff ?? [], this.#deliveryProblem ?? []].flat().join(' ') || null,
    };
  }

  draftWorkspaces = (): DraftWorkspace[] => this.#workspaces.all().flatMap(({ id, name, host }) => this.#workspaces.tokensOf(id) ? [{ id, name, host }] : []);

  async prepareDraft({ workspace: wanted, target, threadTs, body }: { workspace: string; target: string; threadTs: string; body: string }, signal: AbortSignal) {
    const available = this.draftWorkspaces();
    if (available.length === 0) throw new ConnectorProblem('missing', 'Slack posting is unavailable. Connect a workspace in Connect apps.');
    const workspace = available.find(({ id, host }) => wanted === id || wanted === host);
    if (!workspace) throw new ConnectorProblem('invalid', 'Choose a connected Slack workspace before reviewing this draft.');
    const { tokens } = this.#connected(workspace.id);
    const ask = this.#api.as(tokens.bot, signal);
    const channel = await findDraftChannel(ask, target);
    ChannelId.parse(channel.id);
    if (threadTs) {
      const { messages } = await ask('conversations.history', { channel: channel.id, latest: threadTs, inclusive: true, limit: 1 }, DraftThread);
      if (!messages.some(({ ts, thread_ts }) => ts === threadTs && (thread_ts === undefined || thread_ts === ts))) {
        throw new ConnectorProblem('invalid', 'Slack did not find the first message of that thread in the selected channel. Check the thread or remove the reply.');
      }
    }
    const stillConnected = () => {
      if (this.#workspaces.tokensOf(workspace.id) !== tokens) throw new ConnectorProblem('missing', 'The Slack workspace connection changed. Review the destination again.');
    };
    stillConnected();
    return {
      destination: { workspace, channel },
      post: async () => {
        stillConnected();
        signal.throwIfAborted();
        const postOnce = this.#api.as(tokens.bot, signal, { retryRateLimit: false });
        const sent = await postOnce('chat.postMessage', { channel: channel.id, thread_ts: threadTs || undefined, text: body }, DraftPost);
        if (sent.channel !== channel.id) throw new Error('Slack returned a receipt for a different channel.');
        if (threadTs && sent.message?.thread_ts !== threadTs) throw new Error('Slack did not confirm the reply thread.');
        return sent.ts;
      },
    };
  }

  async connect(input: ConnectWorkspace) {
    const before = this.#workspaces.all();
    const tokens: Tokens = { bot: input.botToken, event: input.mode === 'socket' ? input.appToken : input.signingSecret };
    this.#secrets.hideRotating('slack sign-in', [tokens.bot, tokens.event]);
    const identity = await this.#checked('bot token', this.#api.as(tokens.bot)('auth.test', {}, Identity));
    if (input.mode === 'socket') await this.#checked('app-level token', this.#openSocket(tokens.event));
    const { team_id: id, team: name, user_id: botUserId, bot_id: botId = null, url } = identity;
    const isReplacement = before.some((workspace) => workspace.id === id);
    const isSaved = await this.#inKeychain(this.#workspaces.save({ id, name, host: new URL(url).host, botUserId, botId, mode: input.mode }, tokens, isReplacement));
    if (!isSaved) throw new ConnectorProblem('missing', GONE);
    this.#sync();
    return this.overview();
  }

  async remove(id: string): Promise<boolean> {
    if (!this.#workspaces.get(id)) return false;
    await this.#inKeychain(this.#workspaces.remove(id));
    this.#triggers.removeWorkspace(id);
    this.#heard.delete(id);
    this.#newestDelivery.delete(id);
    this.#waits.delete(id);
    this.#expired.delete(id);
    this.#sync();
    return true;
  }

  async setDelivery(id: string, { channels }: z.infer<typeof SetDelivery>) {
    const { ask, tokens } = this.#connected(id);
    this.#newestDelivery.set(id, channels);
    const found = await Promise.all(channels.map((channel) => findChannel(ask, channel))).catch((error: unknown) => {
      throw new ConnectorProblem('invalid', errorMessage(error));
    });
    if (this.#workspaces.tokensOf(id) !== tokens) throw new ConnectorProblem('missing', GONE);
    if (this.#newestDelivery.get(id) !== channels) throw new ConnectorProblem('conflict', 'a newer change of the delivery channels replaced this one');
    this.#workspaces.setDelivery(id, [...new Map(found.map((channel) => [channel.id, channel])).values()]);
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

  /** Answers a request to the public address. The signature is its only proof, and tells which app sent it, so nothing in the body is read before it holds. */
  receiveHook(request: SignedRequest): { status: number; body: unknown } {
    const known = this.#workspaces.all().filter(({ mode }) => mode === 'events').map(({ id }) => ({ id, tokens: this.#workspaces.tokensOf(id) }));
    const signed = known.filter(({ tokens }) => tokens && isFromSlack(tokens.event, request));
    // Slack sends an event again after a 503, and by then the keychain can be open.
    const later = { status: 503, body: { error: 'the signing secret of a workspace is not loaded yet' } };
    if (signed.length === 0) return known.some(({ tokens }) => !tokens) ? later : { status: 401, body: { error: 'the request is not signed by Slack' } };
    const raw = parseJson(request.body.toString());
    const hook = HookBody.safeParse(raw).data;
    if (!hook) return { status: 400, body: { error: 'the request is not a Slack event' } };
    if (hook.type === 'url_verification') {
      for (const { id } of signed) this.#hear(id);
      return { status: 200, body: { challenge: hook.challenge } };
    }
    if (known.some(({ id, tokens }) => id === hook.team_id && !tokens)) return later;
    // An app can still be installed in a workspace that the user removed here. Slack turns the events of an app off if too many are refused.
    if (signed.some(({ id }) => id === hook.team_id)) this.#receive(raw);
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
  #work<Failure extends string>(failure: Fixed<Failure>, work: () => Promise<void>): void {
    const done = Promise.resolve()
      .then(work)
      .catch((error: unknown) => {
        if (!this.#closing.signal.aborted) this.#log.error(failure, describeError(error));
      })
      .finally(() => this.#working.delete(done));
    this.#working.add(done);
  }

  async #load(): Promise<void> {
    if (this.#workspaces.all().every(({ id }) => this.#workspaces.tokensOf(id))) return;
    await this.#workspaces.load();
    this.#sync();
  }

  /** Goes on with what had to wait, for the keychain, for Slack, or because agentd stopped. */
  #catchUp(): void {
    this.#work('the Slack tokens could not be read', () =>
      this.#load().finally(() => {
        if (this.#closing.signal.aborted) return;
        this.#settle();
        for (const sessionId of plannedDeliveries(this.#db)) this.#deliverLater(sessionId);
      }),
    );
  }

  async #checked<T>(what: string, asked: Promise<T>): Promise<T> {
    try {
      return await asked;
    } catch (error) {
      throw new ConnectorProblem('invalid', `The ${what} did not work. ${this.#secrets.redact(errorMessage(error))}`);
    }
  }

  async #inKeychain<T>(change: Promise<T>): Promise<T> {
    try {
      return await change;
    } catch (error) {
      throw new ConnectorProblem('unreachable', `The keychain of this computer did not take the change. ${this.#secrets.redact(errorMessage(error))}`);
    }
  }

  #connected(id: string): { workspace: Workspace; tokens: Tokens; ask: AskSlack } {
    const workspace = this.#workspaces.get(id);
    if (!workspace) throw new ConnectorProblem('missing', 'there is no such Slack workspace');
    const tokens = this.#workspaces.tokensOf(id);
    if (!tokens) throw new ConnectorProblem('conflict', this.#workspaces.problemOf(id) ?? 'the tokens of this workspace are not loaded yet');
    return { workspace, tokens, ask: this.#api.as(tokens.bot) };
  }

  #checkTrigger({ workspace, routine }: { workspace?: string | undefined; routine?: string | undefined }): void {
    if (workspace !== undefined && !this.#workspaces.get(workspace)) throw new ConnectorProblem('invalid', 'there is no such Slack workspace');
    if (routine !== undefined && !this.#routines.get(routine)) throw new ConnectorProblem('invalid', 'there is no such routine');
  }

  #healthOf({ id, mode }: Workspace): Health {
    const tokens = this.#workspaces.tokensOf(id);
    const missing = this.#workspaces.problemOf(id);
    if (!tokens) return { state: missing === null ? 'connecting' : 'problem', problem: missing };
    if (mode === 'events') return { state: this.#heardAt(id) ? 'connected' : 'waiting', problem: null };
    const state = this.#sockets.get(tokens.event)?.state ?? { kind: 'connecting', error: null };
    if (state.kind === 'connected') return { state: 'connected', problem: null };
    return state.kind === 'refused' ? { state: 'problem', problem: state.error } : { state: 'connecting', problem: state.error };
  }

  #hear(id: string): void {
    this.#heard.set(id, { at: new Date().toISOString(), proof: this.#workspaces.tokensOf(id)?.event });
  }

  #heardAt(id: string): string | null {
    const heard = this.#heard.get(id);
    return heard && heard.proof === this.#workspaces.tokensOf(id)?.event ? heard.at : null;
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
      this.#sockets.set(token, new SlackSocket({ open: () => this.#openSocket(token), onEvent: (payload) => this.#receiveFromSocket(payload, token), log: this.#log, timing: this.#timing }));
    }
    this.#offerTools(connected.map(({ workspace }) => workspace));
  }

  /** Several apps can be installed in one workspace, so an event counts only if it comes from the app that the user connected there. */
  #receiveFromSocket(raw: unknown, token: string): void {
    const team = SentTo.safeParse(raw).data?.team_id;
    const workspace = team === undefined ? undefined : this.#workspaces.get(team);
    if (workspace?.mode !== 'socket') return;
    const { tokens } = this.#connected(workspace.id);
    if (tokens.event !== token) {
      const [expected, sender] = [this.#sockets.get(tokens.event)?.app, this.#sockets.get(token)?.app];
      if (!expected || !sender) throw new Error(`Slack has not told yet which app ${workspace.host} uses`);
      if (expected !== sender) return;
    }
    this.#receive(raw);
  }

  #receive(raw: unknown): void {
    const signal = readSlackEvent(raw, this.#ownBots());
    if (!signal) return;
    this.#hear(signal.team);
    this.#triggers.receive(signal);
    this.#settle();
  }

  #settle(): void {
    for (const team of this.#triggers.unsettled()) this.#work('a Slack event has to wait', () => this.#settleTeam(team));
  }

  async #settleTeam(team: string): Promise<void> {
    const expired = this.#triggers.expire(team);
    if (expired > 0) {
      this.#expired.set(team, (this.#expired.get(team) ?? 0) + expired);
      this.#log.error('Slack events waited for more than an hour, so they were dropped', { count: expired });
    }
    try {
      const taken = await this.#triggers.settle(team, (signal, receivedAt) => this.#describe(signal, receivedAt));
      this.#waits.delete(team);
      if (taken > 0 && expired === 0) this.#expired.delete(team);
    } catch (error) {
      this.#waits.set(team, `Events wait until Slack answers again. ${this.#secrets.redact(errorMessage(error))}`);
      throw error;
    }
    this.#startRuns();
  }

  #eventProblemOf(team: string): string | null {
    const expired = this.#expired.get(team);
    const dropped = expired === undefined ? [] : [`Events that waited for more than an hour were dropped (${expired}).`];
    return [...dropped, this.#waits.get(team) ?? []].flat().join(' ') || null;
  }

  #startRuns(): void {
    this.#work('a Slack event could not start its routine', async () => {
      if (this.#canRun()) this.#triggers.tick();
    });
  }

  async #describe({ team, type, dedupeKey, channel, kind, sender, isBot, text, ts, thread }: SlackSignal, receivedAt: string): Promise<SlackTriggerEvent> {
    const { workspace, ask } = this.#connected(team);
    const [place, person] = await Promise.all([this.#directory.channel(ask, team, channel), this.#directory.user(ask, team, sender)]);
    return { source: 'slack', type, dedupeKey, receivedAt, payload: { workspace: { id: team, name: workspace.name }, channel: { ...place, kind: kind ?? place.kind }, sender: { ...person, isBot: isBot ?? person.isBot }, text, ts, thread } };
  }

  #ownBots(): OwnBots {
    const all = this.#workspaces.all();
    return { users: new Set(all.map(({ botUserId }) => botUserId)), bots: new Set(all.flatMap(({ botId }) => botId ?? [])) };
  }

  #deliverLater(sessionId: string): void {
    this.#work('a routine could not deliver to Slack', () => this.#deliver(sessionId));
  }

  async #deliver(sessionId: string): Promise<void> {
    if (this.#closing.signal.aborted) return;
    const deps = { db: this.#db, events: this.#events, routines: this.#routines, workspaces: this.#workspaces.all(), isLoaded: (id: string) => this.#workspaces.tokensOf(id) !== undefined };
    try {
      planDelivery(sessionId, deps);
    } catch (error) {
      this.#deliveryProblem = UNPLANNED;
      throw error;
    }
    const delivery = claimDelivery(sessionId, deps);
    if (delivery === null) return;
    try {
      if ('problem' in delivery) throw new Error(delivery.problem);
      const { workspace, channel, text } = delivery;
      await this.#connected(workspace).ask('chat.postMessage', { channel, text, unfurl_links: false, unfurl_media: false }, z.object({ ts: z.string() }));
      this.#deliveryProblem = null;
    } catch (error) {
      const isRefused = 'problem' in delivery || (error instanceof SlackRefusal && !error.isForNow);
      this.#deliveryProblem = `${isRefused ? NOT_SENT : UNSURE} ${this.#secrets.redact(errorMessage(error))}`;
      throw error;
    } finally {
      if (!this.#closing.signal.aborted) settleDelivery(this.#db, sessionId);
    }
  }

  #offerTools(workspaces: Workspace[]): void {
    const hosts = workspaces.map(({ host }) => host).join(' ');
    if (hosts === this.#offered) return;
    this.#offered = hosts;
    if (this.#isTaken(SLACK_SERVER)) {
      this.#log.error('another MCP server has the name that Skydocked needs for Slack, so the Slack tools are left out', { server: SLACK_SERVER });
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
