import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Db } from '../db.js';
import type { AgentEvent, RestrictedOrigin } from '../events.js';
import type { GoogleApps } from '../google/apps.js';
import { HttpError } from '../http.js';
import type { Gated } from '../policy.js';
import type { Providers } from '../providers.js';
import type { Call, Turn } from '../session.js';
import type { Tool, ToolRegistry } from '../tools.js';
import type { Routines } from './routines.js';
import type { TimedSchedule } from './schedule.js';
import { askedFor, digest, isToday, localSlot, midnight, readDraft, readInput, readRequest, readToolName, repeatCron, type ReadRequest, type ReadService, type ReadSource } from './suggestion-recipes.js';

type Approval = 'allow' | 'ask';
type Kind = 'starter' | 'repeat';
type Route = NonNullable<ReturnType<Providers['routineRoute']>>;
type Connection = NonNullable<ReturnType<GoogleApps['connection']>>;
type Cron = Extract<TimedSchedule, { kind: 'cron' }>;
type ReviewedRead = ReadSource & { connection: Pick<Connection, 'id' | 'generation'>; timezone: string; approval: Approval; route: string };
export type ReadEvidence = ReadRequest & { connection: Connection; consent: string; at: number };
type Live = ReadEvidence & { requested: boolean; botId: string; callSeq: number; expires: number };
type ReadDetails = ReturnType<typeof showRead>;
type Offer = ReadDetails & { id: string; kind: Kind; title: string; prompt: string; schedule: Cron; expiresAt: string };
type ReadAccess =
  | { state: 'unavailable'; reason: string }
  | { state: 'current'; read: ReadDetails }
  | { state: 'changed'; read: ReadDetails; review: string };
type OfferRow = { id: string; session: string; bot: string; account: string; connection: string; call_seq: number; service: ReadService; kind: Kind; timezone: string; approval: Approval; route: string; dismissal: string; expires: number; state: 'open' | 'dismissed' | 'accepted' };
type Draft = { botId: string; changeAlerts?: boolean | undefined; title: string; prompt: string; schedule: TimedSchedule };

const DAY = 86_400_000;
const HISTORY = 21 * DAY;
const FRESH = 10 * 60_000;
const RECENT_LIMIT = 256;
const STARTER_CRON = { tasks: '0 9 * * 5', calendar: '0 8 * * 1-5' };
const NOT_CONNECTED = 'The Google account or source approval has changed. Reconnect the same account in Settings and review access in the routine editor.';
const ROUTE_CHANGED = 'The scheduled provider or model has changed or is unavailable. Check your model settings and review access in the routine editor.';
const NO_READ = 'This routine’s Google access is unavailable here. Review a new suggestion on this workspace.';
const MOVED_READ = 'This routine’s Google access did not move. Remove it before creating a reviewed replacement on this workspace.';

export class RoutineSuggestions {
  readonly #db: Db;
  readonly #google: GoogleApps;
  readonly #tools: ToolRegistry;
  readonly #providers: Providers;
  readonly #owns: (botId: string, sessionId: string) => boolean;
  readonly #pause: (id: string) => void;
  readonly #live = new Map<string, Live>();
  #pruneAfter = 0;

  constructor(deps: { db: Db; google: GoogleApps; tools: ToolRegistry; providers: Providers; owns(botId: string, sessionId: string): boolean; pause(id: string): void }) {
    this.#db = deps.db;
    this.#google = deps.google;
    this.#tools = deps.tools;
    this.#providers = deps.providers;
    this.#owns = deps.owns;
    this.#pause = deps.pause;
    deps.google.onDisconnected((service, id) => {
      if (service === 'tasks' || service === 'calendar') this.#disconnected(service, id);
    });
  }

  #consent(): string | undefined {
    return this.#db.prepare<[], string>('SELECT consent FROM routine_suggestion_settings').pluck().get();
  }

  settings() {
    return { enabled: this.#consent() !== undefined };
  }

  configure(enabled: boolean, resetDismissals = false) {
    return this.#db.transaction(() => {
      if (enabled) {
        const latest = this.#db.prepare<[], number>('SELECT COALESCE(MAX(seq), 0) FROM events').pluck().get() ?? 0;
        this.#db.prepare('INSERT OR IGNORE INTO routine_suggestion_settings VALUES (1, ?)').run(`${latest}:${randomUUID()}`);
      } else {
        // Keep the daily display cap across toggles while dropping the read history.
        this.#db.exec(`
          DELETE FROM routine_suggestion_settings;
          DELETE FROM routine_suggestion_reads;
          DELETE FROM routine_suggestion_offers;
          DELETE FROM routine_suggestion_starters;
        `);
        this.#live.clear();
      }
      if (resetDismissals) this.#db.exec('DELETE FROM routine_suggestion_dismissals; DELETE FROM routine_suggestion_starters;');
      return { enabled };
    }).immediate();
  }

  #disconnected(service: ReadService, id: string) {
    const account = digest(id);
    this.#db.transaction(() => {
      this.#db.prepare('DELETE FROM routine_suggestion_reads WHERE service = ? AND account = ?').run(service, account);
      this.#db.prepare('DELETE FROM routine_suggestion_offers WHERE service = ? AND account = ?').run(service, account);
      this.#db.prepare('DELETE FROM routine_suggestion_starters WHERE service = ? AND account = ?').run(service, account);
    }).immediate();
    for (const [key, read] of this.#live) if (read.service === service && read.connection.id === id) this.#live.delete(key);
  }

  tick(now = Date.now()) {
    for (const [key, read] of this.#live) if (read.expires <= now) this.#live.delete(key);
    if (now < this.#pruneAfter) return;
    this.#db.transaction(() => {
      this.#db.prepare('DELETE FROM routine_suggestion_reads WHERE at < ?').run(now - HISTORY);
      this.#db.prepare('DELETE FROM routine_suggestion_offers WHERE expires <= ?').run(now);
      this.#db.prepare('DELETE FROM routine_suggestion_days WHERE until < ?').run(now - 2 * DAY);
    }).immediate();
    this.#pruneAfter = now + 60 * 60_000;
  }

  /** An opaque owner on the looked-up tool distinguishes Skydocked’s Google connector from a similarly named MCP server. */
  started(tool: Tool, call: Call, turn: Turn): ReadEvidence | null {
    if (tool.owner !== this.#google || (turn.origin.kind !== 'chat' && turn.origin.kind !== 'task') || turn.voiceCall !== undefined || !turn.scope) return null;
    const consent = this.#consent();
    const read = consent && readRequest(call.tool, call.input);
    if (!read) return null;
    const connection = this.#google.connection(read.service, read.email);
    return connection && consent ? { ...read, connection, consent, at: Date.now() } : null;
  }

  completed(sessionId: string, turn: Turn, events: AgentEvent[], read: ReadEvidence | undefined, now = Date.now()): void {
    if (turn.origin.kind === 'task') sessionId = turn.origin.parentSessionId;
    if (!read || !turn.scope || turn.calls.length !== 1 || this.#consent() !== read.consent) return;
    const index = events.findLastIndex((event) => event.kind === 'turn_started');
    const started = events[index];
    if (started?.kind !== 'turn_started' || started.turnId !== turn.turnId || !started.userStarted || started.from || started.card || started.assisted
      || started.seq <= Number(read.consent.split(':', 1)[0])) return;
    const suffix = events.slice(index + 1);
    if (suffix.some((event) => event.kind === 'turn_steered')) return;
    const [call] = turn.calls;
    const original = suffix.find((event) => event.kind === 'tool_call' && event.callId === call?.callId);
    if (!call?.finished || !original || !this.#owns(turn.scope, sessionId) || !isDeepStrictEqual(this.#google.connection(read.service, read.email), read.connection)) return;
    this.#live.set(digest(sessionId, turn.turnId), { ...read, requested: askedFor(started.text, read.service), botId: turn.scope, callSeq: original.seq, expires: now + FRESH });
    if (this.#live.size > RECENT_LIMIT) {
      const oldest = this.#live.keys().next().value;
      if (oldest) this.#live.delete(oldest);
    }
  }

  offer(sessionId: string, { botId, turnId, timezone, count }: { botId: string; turnId: string; timezone: string; count?: boolean | undefined }, now = Date.now()) {
    const none = { suggestion: null };
    const turn = digest(sessionId, turnId);
    const read = this.#live.get(turn);
    if (!read || read.botId !== botId || read.expires <= now || !this.#owns(botId, sessionId)) return none;
    const slot = localSlot(read.at, timezone);
    if (slot.day !== localSlot(now, timezone).day || (read.range && !isToday(read.range, slot.day, timezone))) return none;
    if (this.#consent() !== read.consent || !isDeepStrictEqual(this.#google.connection(read.service, read.email), read.connection)) return none;
    // A successful read alone does not establish intent. Keep only the short-lived evidence until a click.
    if (!read.requested && !count) return { ...none, eligible: true };
    const result = this.#db.transaction(() => {
      if (this.#consent() !== read.consent) return;
      const account = digest(read.connection.id);
      const match = matchKey(read, read.connection);
      const recipe = digest(match, botId, timezone, read.connection.generation);
      const recorded = this.#db.prepare('INSERT OR IGNORE INTO routine_suggestion_reads VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(turn, account, read.service, recipe, slot.day, slot.minute, Math.floor(read.at / 60_000) * 60_000);
      if (!recorded.changes) return;
      if (this.#db.prepare('SELECT 1 FROM routine_suggestion_days WHERE account = ? AND (day = ? OR until > ?) LIMIT 1').get(account, slot.day, now)) return null;
      const route = this.#providers.routineRoute();
      const approval = this.#approval(read.service);
      if (!route || !approval) return null;
      const repeat = repeatCron(slot, (day, firstMinute, lastMinute) => this.#db.prepare<[string, number, number, number, number], number>(`
        SELECT DISTINCT minute FROM routine_suggestion_reads
        WHERE recipe = ? AND day = ? AND minute BETWEEN ? AND ? AND at >= ?
      `).pluck().all(recipe, day, firstMinute, lastMinute, now - HISTORY), !read.requested);
      if (!repeat && !read.requested) return null;
      const kind = repeat ? 'repeat' : 'starter';
      const dismissal = kind === 'repeat' ? digest(kind, match, botId) : digest(kind, account, read.service);
      if (this.#db.prepare('SELECT 1 FROM routine_suggestion_dismissals WHERE key = ?').get(dismissal)
        || this.#alreadyScheduled(match, read, timezone)) return null;
      const first = this.#db.prepare('INSERT OR IGNORE INTO routine_suggestion_starters VALUES (?, ?)').run(account, read.service).changes > 0;
      if (!repeat && !first) return null;
      const row: OfferRow = {
        id: randomUUID(), session: digest(sessionId), bot: digest(botId), account, connection: digest(read.connection.generation, read.connection.preferred),
        call_seq: read.callSeq, service: read.service, kind, timezone, approval, route: route.fingerprint, dismissal, expires: now + FRESH, state: 'open',
      };
      this.#db.prepare(`
        INSERT INTO routine_suggestion_offers (id, session, bot, account, connection, call_seq, service, kind, timezone, approval, route, dismissal, expires)
        VALUES (@id,@session,@bot,@account,@connection,@call_seq,@service,@kind,@timezone,@approval,@route,@dismissal,@expires)
      `).run(row);
      this.#db.prepare('INSERT INTO routine_suggestion_days VALUES (?, ?, ?)').run(account, slot.day, midnight(slot.day + 1, timezone));
      return showOffer(row, read, route, repeat ?? STARTER_CRON[read.service]);
    }).immediate();
    this.#live.delete(turn);
    return result === undefined ? none : { suggestion: result, ...(count && { counted: true }) };
  }

  dismiss(sessionId: string, id: string, now = Date.now()): { dismissed: true } {
    return this.#db.transaction(() => {
      const { dismissal } = this.#open(sessionId, id, now);
      this.#db.prepare('INSERT OR IGNORE INTO routine_suggestion_dismissals VALUES (?)').run(dismissal);
      this.#db.prepare("UPDATE routine_suggestion_offers SET state = 'dismissed' WHERE id = ?").run(id);
      return { dismissed: true } as const;
    }).immediate();
  }

  create(routines: Routines, sessionId: string, id: string, draft: Draft, now = Date.now()) {
    return this.#db.transaction(() => {
      const row = this.#open(sessionId, id, now);
      if (row.bot !== digest(draft.botId) || !this.#owns(draft.botId, sessionId)) throw new HttpError(409, 'This suggestion belongs to a different Bot.');
      const original = this.#db.prepare<[number, string, string], { name: string; input: string }>(`
        SELECT json_extract(body, '$.tool') AS name, body -> '$.input' AS input
        FROM events WHERE seq = ? AND kind = 'tool_call'
          AND (session_id = ? OR session_id IN (SELECT session_id FROM chat_tasks WHERE parent = ?))
      `).get(row.call_seq, sessionId, sessionId);
      const read = original && readRequest(original.name, JSON.parse(original.input) as unknown);
      if (!read || read.service !== row.service) throw new HttpError(409, 'This suggestion has no matching Google read.');
      const connection = this.#google.connection(read.service, read.email);
      if (!connection || digest(connection.id) !== row.account || digest(connection.generation, connection.preferred) !== row.connection) throw new HttpError(409, NOT_CONNECTED);
      const route = this.#providers.routineRoute();
      if (!route || route.fingerprint !== row.route) throw new HttpError(409, ROUTE_CHANGED);
      if (this.#approval(read.service) !== row.approval) throw new HttpError(409, 'The approval rule has changed. Review a new suggestion.');
      const key = matchKey(read, connection);
      if (this.#alreadyScheduled(key, read, row.timezone)) throw new HttpError(409, 'A routine already exists for this Google read. Check your scheduled and paused routines.');
      const binding: ReviewedRead = {
        service: read.service, email: read.email, source: read.source, limit: read.limit, connection: { id: connection.id, generation: connection.generation },
        timezone: row.timezone, approval: row.approval, route: row.route,
      };
      const routine = routines.create(draft, new Date(now));
      this.#db.prepare('INSERT INTO routine_read_bindings VALUES (?, ?, ?)').run(routine.id, key, JSON.stringify(binding));
      this.#db.prepare("UPDATE routine_suggestion_offers SET state = 'accepted' WHERE id = ?").run(id);
      return { ...routine, restrictedRead: true as const };
    }).immediate();
  }

  #open(sessionId: string, id: string, now: number): OfferRow {
    if (!this.settings().enabled) throw new HttpError(409, 'Routine suggestions are turned off on this workspace.');
    const row = this.#db.prepare<[string, string], OfferRow>('SELECT * FROM routine_suggestion_offers WHERE id = ? AND session = ?').get(id, digest(sessionId));
    if (!row) throw new HttpError(404, 'This suggestion is no longer available for this chat. Check the Google connection and review a new suggestion.');
    if (row.expires <= now) throw new HttpError(409, 'This suggestion expired. Review a new suggestion before saving.');
    if (row.state !== 'open') throw new HttpError(409, 'This suggestion has already been reviewed.');
    return row;
  }

  #alreadyScheduled(key: string, read: ReadSource, timezone: string): boolean {
    if (this.#db.prepare('SELECT 1 FROM routine_read_bindings WHERE match_key = ?').get(key)) return true;
    const { prompt } = readDraft(read, 'starter', timezone);
    return !!this.#db.prepare(`
      SELECT 1 FROM routines
      WHERE json_extract(schedule, '$.kind') != 'event'
        AND (prompt GLOB 'Summarize the open Google Tasks in list *' OR prompt GLOB 'Summarize today''s Google Calendar agenda in *')
        AND substr(prompt, 1, 500) = substr(?, 1, 500) AND prompt = ? LIMIT 1
    `).get(prompt, prompt);
  }

  #approval(service: ReadService): Approval | null {
    const name = readToolName(service);
    const rule = this.#tools.ruleFor(name);
    if (rule === 'deny' || this.#tools.find(name)?.owner !== this.#google) return null;
    return rule === 'allow' ? 'allow' : 'ask';
  }

  #inspect(id: string) {
    const saved = this.#db.prepare<[string], { binding: string | null }>('SELECT binding FROM routine_read_bindings WHERE routine_id = ?').get(id);
    if (!saved?.binding) return { reason: saved ? MOVED_READ : NO_READ };
    const read = JSON.parse(saved.binding) as ReviewedRead;
    const current = this.#google.connection(read.service, read.email);
    if (current?.id !== read.connection.id) return { reason: NOT_CONNECTED };
    const reconnected = current.generation !== read.connection.generation;
    const route = this.#providers.routineRoute();
    if (!route) return { reason: ROUTE_CHANGED };
    const rule = this.#approval(read.service);
    if (!rule) {
      const denied = this.#tools.ruleFor(readToolName(read.service)) === 'deny';
      return { reason: denied ? 'This routine’s Google read is denied by your tool rule.' : NOT_CONNECTED };
    }
    const approval = read.approval === 'allow' && rule === 'allow' ? 'allow' : 'ask';
    const proposed: ReviewedRead = { ...read, connection: { id: current.id, generation: current.generation }, route: route.fingerprint, approval };
    const reason = reconnected ? NOT_CONNECTED : route.fingerprint !== read.route ? ROUTE_CHANGED : null;
    return { reason, read, proposed, route };
  }

  readAccess(routines: Routines, id: string, review?: string): ReadAccess & { updatedAt: string } {
    const check = (): ReadAccess & { updatedAt: string } => {
      const routine = routines.get(id);
      if (!routine?.restrictedRead) throw new HttpError(404, 'There is no such Google read routine.');
      const { updatedAt } = routine;
      const status = this.#inspect(id);
      if (review && routines.isBusy(id)) throw new HttpError(409, 'Wait for the active run to finish or stop it before reviewing access.');
      if (!status.proposed) {
        if (review) throw new HttpError(409, status.reason);
        return { state: 'unavailable', reason: status.reason, updatedAt };
      }
      const { proposed, route } = status;
      const read = showRead(proposed, route, proposed.approval, proposed.timezone);
      const token = digest(id, updatedAt, JSON.stringify(status.read), JSON.stringify(proposed));
      if (review) {
        if (!status.reason || review !== token) throw new HttpError(409, 'The routine or access changed. Reopen the editor to review it again.');
        this.#db.prepare('UPDATE routine_read_bindings SET binding = ? WHERE routine_id = ?').run(JSON.stringify(proposed), id);
        const paused = routines.update(id, { paused: true });
        if (!paused) throw new HttpError(404, 'There is no such Google read routine.');
        return { state: 'current', read, updatedAt: paused.updatedAt };
      }
      return status.reason ? { state: 'changed', read, review: token, updatedAt } : { state: 'current', read, updatedAt };
    };
    return review ? this.#db.transaction(check).immediate() : check();
  }

  bound({ jobId }: Pick<RestrictedOrigin, 'jobId'>): ReviewedRead {
    const status = this.#inspect(jobId);
    if (status.read && !status.reason) return status.read;
    this.#pause(jobId);
    throw new HttpError(409, status.reason ?? NO_READ);
  }

  planned(origin: RestrictedOrigin, now = Date.now()) {
    const read = this.bound(origin);
    return { name: readToolName(read.service), input: readInput(read, read.timezone, now) };
  }

  gate(origin: RestrictedOrigin, name: string, input: unknown, now = Date.now()): Gated & { denial?: string } {
    const read = this.bound(origin);
    if (name !== readToolName(read.service) || !isDeepStrictEqual(input, readInput(read, read.timezone, now))) {
      const range = readRequest(name, input)?.range;
      const expired = range && localSlot(range.from, read.timezone).day < localSlot(now, read.timezone).day;
      const denial = expired
        ? 'The date on this Calendar request expired at midnight. Choose Run now to check today’s calendar.'
        : 'This request does not match the Google read you reviewed.';
      return { tool: null, rule: 'deny', denial };
    }
    const tool = this.#tools.find(name);
    if (tool?.owner !== this.#google) return { tool: null, rule: 'deny' };
    return { tool, rule: read.approval === 'allow' && this.#approval(read.service) === 'allow' ? 'allow' : 'ask' };
  }
}

// Google names an account's main calendar both `primary` and by its email address.
const matchKey = ({ service, source, email }: ReadSource, { id }: Connection) =>
  digest(id, service, service === 'calendar' && source.toLowerCase() === email.toLowerCase() ? 'primary' : source);
function showRead({ service, email, source, limit }: ReadSource, route: Route, approval: Approval, timezone: string) {
  return { service, account: email, source, limit, timezone, tool: readToolName(service), provider: route.provider, model: route.model, approval };
}
function showOffer(row: OfferRow, read: ReadSource, route: Route, expression: string): Offer {
  const { id, kind, timezone, approval, expires } = row;
  return { id, kind, ...showRead(read, route, approval, timezone), ...readDraft(read, kind, timezone),
    schedule: { kind: 'cron', expression, timezone }, expiresAt: new Date(expires).toISOString() };
}
