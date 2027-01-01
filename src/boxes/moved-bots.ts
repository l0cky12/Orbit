import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type { Answers } from '../cards/vault-form/routes.js';
import { ApiClient } from '../client.js';
import type { Db } from '../db.js';
import type { AgentEvent, EventBody, EventLog, Persona } from '../events.js';
import { errorMessage, type Logger } from '../logger.js';
import { describeError } from '../log-fields.js';
import { personaOf, type Agent } from '../multi-agent/roster.js';
import type { ToolPolicy } from '../policy.js';
import type { Secrets } from '../secrets.js';
import type { Selection } from '../selection.js';
import { fold, type Turn } from '../session.js';
import type { ByoBoxes } from './byo-boxes.js';
import { ByoError, CLOUDS, type CloudId } from './byo-types.js';

const GIVE_UP_AFTER_MS = 3 * 60_000;
const RETRY_MS = 2_000;
const SLOWEST_RETRY_MS = 30_000;
const STOP_TRIES = 5;
const MAX_INSTRUCTIONS = 4_000;
/* These act on this computer or on the accounts that it holds, so the copy of agentd on a box must not offer to do them there. */
const ONLY_HERE = ['read_settings', 'change_setting', 'request_setting_change', 'list_computers', 'connect_cloud', 'create_cloud_computer', 'use_cloud_computer'];

const TABLE = `
CREATE TABLE IF NOT EXISTS moved_bots (
  bot_id TEXT PRIMARY KEY,
  cloud TEXT NOT NULL,
  box TEXT NOT NULL,
  session_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  delivered_turn TEXT
) STRICT;
`;

type Row = { bot_id: string; cloud: CloudId; box: string; session_id: string; provider: string; model: string; last_seq: number; delivered_turn: string | null };
export type Place = { cloud: CloudId; box: string };
export type BoxProvider = 'anthropic' | 'openai' | 'xai' | 'gemini' | 'openrouter';

const Id = z.string().min(1).max(200);
const about = { turnId: Id, callId: Id };
/* The box runs its own copy of agentd, so its events are checked like any other answer from the network. The kinds left out have no meaning in this chat. */
const Mirrored = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('assistant_message'), turnId: Id, content: z.array(z.looseObject({ type: z.string() })), stopReason: z.string(), usage: z.looseObject({ contextTokens: z.number(), outputTokens: z.number() }), model: z.string().optional() }),
  z.object({ kind: z.literal('tool_call'), ...about, tool: z.string().max(200), input: z.unknown(), access: z.enum(['safe', 'needs_approval', 'rejected']), policyReason: z.string().optional() }),
  z.object({ kind: z.literal('waiting_approval'), ...about, reason: z.string() }),
  z.object({ kind: z.literal('approval_decided'), ...about, decision: z.enum(['approve', 'deny']), note: z.string() }),
  z.object({ kind: z.literal('tool_started'), ...about }),
  z.object({ kind: z.literal('tool_result'), ...about, status: z.enum(['ok', 'error', 'denied', 'cancelled', 'interrupted']), output: z.string() }),
  z.object({ kind: z.literal('turn_ended'), turnId: Id, status: z.enum(['completed', 'failed', 'cancelled']), reason: z.string() }),
]);

const statusOf = (error: unknown) => Number(/^(\d{3}): /.exec(errorMessage(error))?.[1] ?? 0);
/** The box understood the request and will answer the same the next time. */
const isFinal = (error: unknown) => (error instanceof ByoError && ['missing', 'token_refused', 'invalid'].includes(error.kind)) || [400, 401, 403, 404].includes(statusOf(error));

type Deps = {
  db: Db;
  log: EventLog;
  logger: Logger;
  boxes: ByoBoxes;
  secrets: Pick<Secrets, 'hide'>;
  policy: ToolPolicy;
  bots: { get(id: string): Agent | null; ofSession(sessionId: string): Agent | null };
  isIdle: (sessionId: string) => boolean;
  /** Where the box of this address really is. Only tests change it. */
  addressOf?: (address: string) => string;
  retryMs?: number;
  giveUpAfterMs?: number;
};

/**
 * Bots that live on a cloud computer. The box runs each turn with its own model, tools and files, so the turn goes on while
 * this computer is off. Here a turn is delivered under its own id, which the box accepts once, and the events of the box are
 * copied into the chat together with the place they were read up to.
 */
export class MovedBots {
  readonly #deps: Deps;

  constructor(deps: Deps) {
    this.#deps = deps;
    deps.db.exec(TABLE);
  }

  list(): Record<string, Place> {
    return Object.fromEntries(this.#deps.db.prepare<[], Row>('SELECT * FROM moved_bots').all().map(({ bot_id, cloud, box }) => [bot_id, { cloud, box }]));
  }

  /** Only the own chat of a Bot moves. Its rooms, calls and routines stay on this computer. */
  #rowOf(sessionId: string): Row | null {
    const bot = this.#deps.bots.ofSession(sessionId);
    if (bot?.sessionId !== sessionId) return null;
    return this.#deps.db.prepare<[string], Row>('SELECT * FROM moved_bots WHERE bot_id = ?').get(bot.id) ?? null;
  }

  isMoved = (sessionId: string): boolean => this.#rowOf(sessionId) !== null;

  placeOf(sessionId: string): Place | null {
    const row = this.#rowOf(sessionId);
    return row && { cloud: row.cloud, box: row.box };
  }

  /** Says whether the box answers, and saves the key of its model there. An empty key keeps the one that the box has. */
  async prepare({ cloud, box }: Place, provider: BoxProvider, key: string | null): Promise<void> {
    const owner = await this.#deps.boxes.provider(cloud);
    if ((await owner.status(box)).state === 'stopped') await owner.startBox(box);
    const client = await this.#clientOf({ cloud, box });
    await client.call('GET', '/v1/permissions').catch((error: unknown) => {
      if (statusOf(error) !== 404) throw error;
      throw new ByoError('invalid', `${box} has an older Skydocked that cannot take the rules of this computer. Create a new computer, and move the Bot there.`);
    });
    // The answer of the box can repeat what it was sent.
    if (key !== null) this.#deps.secrets.hide({ BOX_MODEL_KEY: key });
    if (key !== null) return void (await client.call('PUT', `/v1/providers/${provider}/key`, { value: key }));
    const { api } = z.object({ api: z.array(z.object({ provider: z.string(), key: z.object({ configured: z.boolean() }).nullable() })) }).parse(await client.call('GET', '/v1/providers'));
    if (!api.find((each) => each.provider === provider)?.key?.configured) throw new ByoError('invalid', `${box} has no key for this model yet. Type one.`);
  }

  async move(botId: string, place: Place, { provider, model }: Selection): Promise<void> {
    const bot = this.#deps.bots.get(botId);
    if (!bot) throw new Error('there is no such Bot');
    if (this.list()[botId]) throw new Error(`${bot.name} is on a cloud computer already. The user can bring it back from its menu.`);
    await (await this.#deps.boxes.provider(place.cloud)).setAlwaysOn(place.box, true);
    const client = await this.#clientOf(place);
    const { id } = z.object({ id: Id }).parse(await client.call('POST', '/v1/sessions', { title: bot.name }));
    this.#deps.db.prepare('INSERT INTO moved_bots (bot_id, cloud, box, session_id, provider, model) VALUES (?, ?, ?, ?, ?, ?)').run(botId, place.cloud, place.box, id, provider, model);
  }

  /** The box keeps its files and its copy of the chat. */
  async bringBack(botId: string): Promise<void> {
    const place = this.list()[botId];
    if (!place) return;
    const bot = this.#deps.bots.get(botId);
    if (bot && !this.#deps.isIdle(bot.sessionId)) throw new Error(`${bot.name} is still working. Stop it first.`);
    this.#deps.db.prepare('DELETE FROM moved_bots WHERE bot_id = ?').run(botId);
    if (Object.values(this.list()).some(({ cloud, box }) => cloud === place.cloud && box === place.box)) return;
    await (await this.#deps.boxes.provider(place.cloud)).setAlwaysOn(place.box, false);
  }

  forget(botId: string): void {
    this.bringBack(botId).catch((error: unknown) => this.#deps.logger.error('a cloud computer may stay on after its Bot was deleted', describeError(error)));
  }

  /** A form of a moved Bot belongs to the Vault of its box, so the values go there and are never kept here. */
  async answerForm(sessionId: string, callId: string, action: 'submit' | 'dismiss', body: unknown): Promise<Answers | null> {
    const row = this.#rowOf(sessionId);
    const call = fold(this.#deps.log.read(sessionId)).turn;
    if (!row || !call?.isRemote || !call.calls.some((each) => each.callId === callId)) return null;
    const path = `/v1/sessions/${row.session_id}/vault-forms/${encodeURIComponent(callId)}`;
    return z.object({ result: z.enum(['saved', 'already_saved', 'dismissed', 'already_dismissed']) }).parse(await (await this.#clientOf(row)).call('POST', action === 'submit' ? path : `${path}/dismiss`, body));
  }

  /** Follows one turn until the box ends it, or until `signal` says that the turn was stopped or agentd is closing. */
  async run(sessionId: string, turn: Turn, signal: AbortSignal): Promise<void> {
    const { log, logger, retryMs = RETRY_MS, giveUpAfterMs = GIVE_UP_AFTER_MS } = this.#deps;
    const since = Date.now();
    let wait = retryMs;
    while (!signal.aborted) {
      const row = this.#rowOf(sessionId);
      if (!row) return this.#fail(sessionId, turn, 'This Bot is back on this computer. Send the message again.');
      try {
        const client = await this.#clientOf(row);
        if (row.delivered_turn !== turn.turnId) await this.#deliver(client, row, sessionId, turn, signal);
        if (await this.#follow(client, sessionId, turn, signal)) return;
        wait = retryMs;
      } catch (error) {
        if (signal.aborted) break;
        const reason = `${row.box} on ${CLOUDS[row.cloud].label}: ${errorMessage(error)}`;
        const delivered = this.#rowOf(sessionId)?.delivered_turn === turn.turnId;
        // A delivered turn goes on without this computer, so only a message that never arrived is given up.
        if (isFinal(error) || (!delivered && Date.now() - since > giveUpAfterMs)) return this.#fail(sessionId, turn, delivered ? reason : `The message did not arrive. ${reason}`);
        logger.info('a cloud computer does not answer yet', { reason });
      }
      await sleep(wait, undefined, { signal }).catch(() => {});
      wait = Math.min(wait * 2, SLOWEST_RETRY_MS);
    }
    if (fold(log.read(sessionId)).turn?.turnId !== turn.turnId) this.#stopThere(sessionId, turn.turnId);
  }

  #fail(sessionId: string, turn: Turn, reason: string): void {
    const { log } = this.#deps;
    log.transaction(() => {
      const open = fold(log.read(sessionId)).turn;
      if (open?.turnId !== turn.turnId) return;
      log.append(sessionId, [
        ...open.calls.filter(({ finished }) => !finished).map(({ callId }): EventBody => ({ kind: 'tool_result', turnId: turn.turnId, callId, status: 'interrupted', output: 'The cloud computer stopped answering, so the outcome is not known.' })),
        { kind: 'turn_ended', turnId: turn.turnId, status: 'failed', reason },
      ]);
    });
  }

  async #clientOf({ cloud, box }: Place): Promise<ApiClient> {
    const { phone } = await (await this.#deps.boxes.provider(cloud)).connectUrl(box);
    return ApiClient.at(this.#deps.addressOf?.(phone.address) ?? phone.address, phone.token);
  }

  async #deliver(client: ApiClient, row: Row, sessionId: string, turn: Turn, signal: AbortSignal): Promise<void> {
    const { db, log, bots } = this.#deps;
    const bot = bots.get(row.bot_id);
    if (!bot) throw new Error('there is no such Bot');
    // Nothing runs there before the rules of this computer do.
    await this.#sendRules(client);
    const text = log.read(sessionId).findLast((event) => event.kind === 'turn_started');
    if (text?.kind !== 'turn_started' || signal.aborted) return;
    const post = () => client.call('POST', `/v1/sessions/${row.session_id}/messages`, { text: text.text, turnId: turn.turnId, persona: this.#personaThere(bot, row), selection: { provider: row.provider, model: row.model } });
    try {
      await post();
    } catch (error) {
      if (statusOf(error) !== 409) throw error;
      // The turn before this one was stopped here while the box did not answer.
      if (row.delivered_turn) await client.stopTurn(row.session_id, row.delivered_turn);
      await post();
    }
    db.prepare('UPDATE moved_bots SET delivered_turn = ? WHERE bot_id = ?').run(turn.turnId, row.bot_id);
  }

  #personaThere(bot: Agent, { box }: Row): Persona {
    const persona = personaOf(bot);
    const instructions = `${persona.instructions}\n\nYou run on the user's cloud computer ${box}. The files, memories, Vault and connected apps of their own computer are not here. You cannot change settings of the app from here: the user can ask a Bot on their own computer.`;
    return instructions.length > MAX_INSTRUCTIONS ? persona : { ...persona, instructions };
  }

  async #sendRules(client: ApiClient): Promise<void> {
    const { mode, askFirst, neverAsk, neverAllow, computer } = this.#deps.policy.permissions.current;
    const { inheritedReviewer: _, botBlocks: __, cloudRoute: ___, ...theirs } = z.looseObject({}).parse(await client.call('GET', '/v1/permissions'));
    await client.call('PUT', '/v1/permissions', { ...theirs, mode, askFirst, neverAsk, neverAllow, computer });
    const { tools } = z.object({ tools: z.array(z.object({ name: z.string(), rule: z.string().nullable() })) }).parse(await client.call('GET', '/v1/tools'));
    const denied = new Set([...this.#deps.policy.entries().filter(([, rule]) => rule === 'deny').map(([name]) => name), ...ONLY_HERE]);
    for (const { name, rule } of tools) {
      if (denied.has(name) && rule !== 'deny') await client.call('PUT', `/v1/tools/${name}/rule`, { rule: 'deny' });
      else if (!denied.has(name) && rule === 'deny') await client.call('DELETE', `/v1/tools/${name}/rule`);
    }
  }

  /** True when the turn has ended here. */
  async #follow(client: ApiClient, sessionId: string, turn: Turn, signal: AbortSignal): Promise<boolean> {
    const { log } = this.#deps;
    const row = this.#rowOf(sessionId);
    if (!row) return false;
    const lost = new AbortController();
    const told = new Set<string>();
    let telling = Promise.resolve();
    const tell = () => {
      telling = telling.then(async () => {
        for (const call of fold(log.read(sessionId)).turn?.calls ?? []) {
          const decision = call.approval?.decision ?? (call.status === 'denied' ? 'deny' : null);
          if (call.approvalReason === '' || decision === null || told.has(call.callId)) continue;
          await client.call('POST', `/v1/sessions/${row.session_id}/approvals/${encodeURIComponent(call.callId)}`, { decision, note: call.approval?.note ?? '' }).catch((error: unknown) => {
            // The box decided this call already, or the turn is over there.
            if (![404, 409].includes(statusOf(error))) throw error;
          });
          told.add(call.callId);
        }
      }).catch(() => lost.abort());
    };
    const unsubscribe = log.subscribe((changed) => void (changed === sessionId && tell()));
    const closed = AbortSignal.any([signal, lost.signal]);
    try {
      tell();
      for await (const event of client.events(row.session_id, row.last_seq, closed)) {
        if (closed.aborted) break;
        if (this.#mirror(sessionId, row.bot_id, turn, event, told)) return true;
      }
      return false;
    } finally {
      unsubscribe();
      lost.abort();
    }
  }

  /** Copies one event, and says whether the turn is over here. */
  #mirror(sessionId: string, botId: string, turn: Turn, event: AgentEvent, told: Set<string>): boolean {
    const { db, log } = this.#deps;
    const seq = z.number().int().positive().parse(event.seq);
    const parsed = Mirrored.safeParse(event);
    return log.transaction(() => {
      const row = db.prepare<[string], Row>('SELECT * FROM moved_bots WHERE bot_id = ?').get(botId);
      if (!row) return true;
      if (seq <= row.last_seq) return false;
      db.prepare('UPDATE moved_bots SET last_seq = ? WHERE bot_id = ?').run(seq, botId);
      const open = fold(log.read(sessionId)).turn;
      if (open?.turnId !== turn.turnId) return true;
      if (!parsed.success || parsed.data.turnId !== turn.turnId) return false;
      const body = parsed.data;
      if ('callId' in body) {
        const call = open.calls.find(({ callId }) => callId === body.callId);
        if (body.kind === 'tool_call' ? call : !call) return false;
        if (body.kind === 'approval_decided') {
          told.add(body.callId);
          if (call?.approval) return false;
        }
        if (body.kind === 'tool_result' && call?.finished) return false;
      }
      log.append(sessionId, [body as EventBody]);
      return body.kind === 'turn_ended';
    });
  }

  #stopThere(sessionId: string, turnId: string): void {
    const row = this.#rowOf(sessionId);
    if (row?.delivered_turn !== turnId) return;
    const stop = async () => {
      for (let tries = 1; ; tries++) {
        try {
          await (await this.#clientOf(row)).stopTurn(row.session_id, turnId);
          return;
        } catch (error) {
          if (tries === STOP_TRIES) return this.#deps.logger.error('a cloud computer did not hear that its work was stopped. It hears it with the next message.', describeError(error));
          await sleep(this.#deps.retryMs ?? RETRY_MS);
        }
      }
    };
    void stop();
  }
}
