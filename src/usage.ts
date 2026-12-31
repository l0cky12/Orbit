import { z } from 'zod';
import type { Db } from './db.js';
import type { SessionOrigin, TurnSource } from './events.js';
import type { Secrets } from './secrets.js';

const MAX_WINDOW_MS = 8 * 24 * 60 * 60 * 1000;
const Instant = z.iso.datetime().transform((text) => new Date(text).toISOString());
export const UsageWindow = z
  .strictObject({ start: Instant, end: Instant })
  .refine(({ start, end }) => start < end && Date.parse(end) - Date.parse(start) <= MAX_WINDOW_MS, 'must be a window of at most 8 days');

/** Who caused a model call. A background worker counts for the chat or routine that started it. */
type Cause = { source: 'you' | 'bot' | 'unknown'; routineId: null } | { source: 'routine'; routineId: string };
/** One model call. It holds no text of the conversation. `tokens` is null when the call was not counted, and `routineName` when the routine is gone. */
export type UsageCall = {
  at: string;
  tokens: number | null;
  estimated: boolean;
  source: Cause['source'];
  botId: string | null;
  routineId: string | null;
  routineName: string | null;
  provider: string | null;
  model: string | null;
};

type CallRow = { seq: number; sessionId: string; at: string; kind: string; reply: string };
type Reply = { usage?: { contextTokens?: number; outputTokens?: number; estimated?: true }; model?: string; provider?: string };
type TurnRow = { seq: number; turnId: string; from: string | null; isAnswer: number; provider: string | null };
type Place = { sessionId: string; turn: TurnRow };
type Attribution = Cause & { botId: string | null; provider: string | null; isCopy: boolean };

const YOU: Cause = { source: 'you', routineId: null };
const BOT: Cause = { source: 'bot', routineId: null };
const UNKNOWN: Cause = { source: 'unknown', routineId: null };
const UNPLACED: Attribution = { ...UNKNOWN, botId: null, provider: null, isCopy: false };
const PROMPT_LENGTH = 60;
const IS_CALL = `seq > 0 AND (kind = 'assistant_message' OR (kind = 'segment_started' AND json_extract(body, '$.summary') IS NOT NULL)
  OR kind = 'call_closed' OR (kind = 'turn_ended' AND json_extract(body, '$.failedCall') IS NOT NULL))`;
const replyAt = (path: string) => `json_object('usage', json_extract(body, '${path}.usage'), 'model', json_extract(body, '${path}.model'), 'provider', json_extract(body, '${path}.provider'))`;
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** Reads what each model call used from the event log, with the attribution that was true when the call ran. */
export class UsageHistory {
  readonly #db: Db;
  readonly #secrets: Secrets;
  readonly #turns;
  readonly #origin;
  readonly #persona;
  readonly #copy;
  readonly #summaries;

  constructor(db: Db, secrets: Secrets) {
    this.#db = db;
    this.#secrets = secrets;
    db.exec(`
      DROP INDEX IF EXISTS model_calls_by_time;
      CREATE INDEX IF NOT EXISTS model_calls_at ON events (created_at) WHERE ${IS_CALL};
      CREATE INDEX IF NOT EXISTS turns_by_id ON events (json_extract(body, '$.turnId')) WHERE kind = 'turn_started';
    `);
    // Include the last turn before the first call. A turn can cross the window's start.
    this.#turns = db.prepare<{ sessionId: string; first: number; last: number }, TurnRow>(`
      SELECT turn.seq, json_extract(turn.body, '$.turnId') AS turnId, json_extract(turn.body, '$.from') AS "from", json_extract(turn.body, '$.card') IS NOT NULL AS isAnswer,
        CASE WHEN json_extract(turn.body, '$.selection') IS NOT NULL THEN json_extract(turn.body, '$.selection.provider')
        ELSE (SELECT json_extract(body, '$.selection.provider') FROM events WHERE session_id = @sessionId AND kind = 'session_created' ORDER BY seq LIMIT 1) END AS provider
      FROM events AS turn WHERE turn.session_id = @sessionId AND turn.kind = 'turn_started'
        AND turn.seq BETWEEN COALESCE((SELECT max(seq) FROM events WHERE session_id = @sessionId AND kind = 'turn_started' AND seq BETWEEN 1 AND @first), 1) AND @last
      ORDER BY turn.seq`);
    this.#origin = db.prepare<[string], { seq: number; origin: string | null }>(`
      SELECT seq, json_extract(body, '$.origin') AS origin FROM events WHERE session_id = ? AND seq > 0 AND kind = 'session_created' ORDER BY seq LIMIT 1`);
    this.#persona = db.prepare<[string, number], string>(`
      SELECT json_extract(body, '$.persona.id') FROM events
      WHERE session_id = ? AND seq BETWEEN 1 AND ? AND kind = 'turn_started' AND json_extract(body, '$.persona.id') IS NOT NULL ORDER BY seq DESC LIMIT 1`).pluck();
    this.#copy = db.prepare(`
      SELECT 1 FROM events WHERE kind = 'turn_started' AND json_extract(body, '$.turnId') = @turnId AND seq BETWEEN 1 AND @seq - 1 AND session_id != @sessionId
        AND json_extract(body, '$.text') = (SELECT json_extract(body, '$.text') FROM events WHERE seq = @seq)`);
    this.#summaries = db.prepare<[string, number], number | null>(`
      SELECT json_extract(body, '$.summary.through') FROM events WHERE session_id = ? AND seq BETWEEN 1 AND ? AND kind = 'segment_started' ORDER BY seq DESC LIMIT 2`).pluck();
  }

  /** The Bot and the routine that the newest turn of a session counts for. */
  ownerOf(sessionId: string): { botId?: string; routineId?: string } {
    const turn = this.#turns.get({ sessionId, first: Number.MAX_SAFE_INTEGER, last: Number.MAX_SAFE_INTEGER });
    if (!turn) return {};
    const place = { sessionId, turn };
    const botId = this.#botOf(place);
    const { routineId } = this.#causeOf(place);
    return { ...(botId !== null && { botId }), ...(routineId !== null && { routineId }) };
  }

  /** The calls of a window, in the order that they ran. `after` leaves out what an earlier look at the log has seen. */
  calls({ start, end }: z.infer<typeof UsageWindow>, after = 0): UsageCall[] {
    const window = `${IS_CALL} AND created_at >= ? AND created_at < ? AND seq > ?`;
    const spans = this.#db.prepare<[string, string, number], { sessionId: string; first: number; last: number }>(
      `SELECT session_id AS sessionId, min(seq) AS first, max(seq) AS last FROM events WHERE ${window} GROUP BY session_id`,
    );
    const turns = new Map<string, TurnRow[]>();
    for (const span of spans.iterate(start, end, after)) turns.set(span.sessionId, this.#turns.all(span));
    const rows = this.#db
      .prepare<[string, string, number], CallRow>(
        `SELECT seq, session_id AS sessionId, created_at AS at, kind, CASE kind WHEN 'assistant_message' THEN ${replyAt('$')} WHEN 'call_closed' THEN ${replyAt('$')} WHEN 'turn_ended' THEN ${replyAt('$.failedCall')} ELSE ${replyAt('$.summaryCall')} END AS reply
         FROM events WHERE ${window} ORDER BY created_at, seq`,
      )
      .iterate(start, end, after);
    const names = this.#routineNames();
    const known = new Map<number, Attribution>();
    const calls: UsageCall[] = [];
    for (const { seq, sessionId, at, kind, reply } of rows) {
      const { usage, model, provider: recorded } = JSON.parse(reply) as Reply;
      // Timestamps can move backwards. Match by sequence while keeping display order.
      const boundaries = turns.get(sessionId) ?? [];
      let low = 0, high = boundaries.length;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (boundaries[mid]!.seq <= seq) low = mid + 1;
        else high = mid;
      }
      const turn = boundaries[low - 1];
      const attribution = turn ? (known.get(turn.seq) ?? this.#attribute({ sessionId, turn })) : UNPLACED;
      if (turn) known.set(turn.seq, attribution);
      const { source, routineId, botId, isCopy } = attribution;
      if (!recorded && (isCopy || (kind === 'segment_started' && this.#repeatsSummary(sessionId, seq)))) continue;
      const provider = recorded ?? attribution.provider;
      const { contextTokens, outputTokens } = usage ?? {};
      if (contextTokens === 0 && outputTokens === 0) continue;
      calls.push({
        at,
        tokens: isCount(contextTokens) && isCount(outputTokens) ? contextTokens + outputTokens : null,
        // Before the log named the provider, it did not say either whether a count was an estimate. Only Anthropic always reports one.
        estimated: recorded ? usage?.estimated === true : provider !== 'anthropic',
        source,
        botId,
        routineId,
        routineName: routineId === null ? null : (names.get(routineId) ?? null),
        provider,
        model: model || null,
      });
    }
    return this.#secrets.redactDeep(calls);
  }

  #routineNames(): Map<string, string> {
    const { redact } = this.#secrets;
    const named = (sql: string) => this.#db.prepare<[], { id: string; name: string }>(sql).all();
    return new Map([
      ...named('SELECT id, title AS name FROM routines').map(({ id, name }) => [id, name] as const),
      // Half of a secret is not recognized, so this redacts before it cuts.
      ...named('SELECT id, prompt AS name FROM cron_jobs').map(({ id, name }) => [id, redact(name).slice(0, PROMPT_LENGTH)] as const),
    ]);
  }

  #attribute(place: Place): Attribution {
    return { ...this.#causeOf(place), botId: this.#botOf(place), provider: place.turn.provider, isCopy: this.#isCopy(place) };
  }

  #botOf({ sessionId, turn }: Place): string | null {
    const persona = this.#persona.get(sessionId, turn.seq);
    if (persona !== undefined) return persona;
    const origin = this.#originOf(sessionId)?.origin;
    if (origin?.kind === 'cron' || origin?.kind === 'trigger') return origin.botId ?? null;
    const parent = this.#parentOf(sessionId);
    return parent && this.#botOf(parent);
  }

  #causeOf({ sessionId, turn }: Place): Cause {
    const from = turn.from === null ? null : (JSON.parse(turn.from) as TurnSource);
    if (from?.kind === 'teammate') return BOT;
    if (from?.kind === 'subagent') {
      const worker = this.#db.prepare<[string], string>('SELECT session_id FROM subagents WHERE id = ?').pluck().get(from.id);
      return worker === undefined ? UNKNOWN : this.#causeOfWorker(worker);
    }
    const origin = this.#originOf(sessionId)?.origin;
    switch (origin?.kind) {
      case 'chat':
      case 'call':
        return YOU;
      case 'cron':
      case 'trigger':
        return { source: 'routine', routineId: origin.jobId };
      case 'subagent':
        return this.#causeOfWorker(sessionId);
      case 'room': {
        if (turn.isAnswer) return YOU;
        // A message of the user starts a chain with its own id. What a Bot says stays in the chain that it answers.
        const item = this.#db.prepare<[string], { ref: string | null; chainId: string }>('SELECT ref, chain_id AS chainId FROM agent_inbox WHERE id = ?').get(turn.turnId);
        if (!item) return UNKNOWN;
        return item.ref === item.chainId ? YOU : BOT;
      }
      default:
        return UNKNOWN;
    }
  }

  #causeOfWorker(sessionId: string): Cause {
    const parent = this.#parentOf(sessionId);
    return parent ? this.#causeOf(parent) : UNKNOWN;
  }

  /** A worker starts during a turn of its parent, so that turn is the last one before the worker's own session. */
  #parentOf(sessionId: string): Place | null {
    const created = this.#originOf(sessionId);
    if (created?.origin?.kind !== 'subagent') return null;
    const { parentSessionId } = created.origin;
    const turn = this.#turns.get({ sessionId: parentSessionId, first: created.seq, last: created.seq });
    return turn ? { sessionId: parentSessionId, turn } : null;
  }

  /** Skydocked once let the user fork a chat. That wrote the earlier turns again, under their old ids and at the time of the fork. */
  #isCopy({ sessionId, turn }: Place): boolean {
    const original = this.#copy.get({ sessionId, turnId: turn.turnId, seq: turn.seq });
    return original !== undefined;
  }

  /** A segment can carry the summary of the one before it. Only a new summary took a model call. */
  #repeatsSummary(sessionId: string, seq: number): boolean {
    const [through, before] = this.#summaries.all(sessionId, seq);
    return through === before;
  }

  #originOf(sessionId: string): { seq: number; origin: SessionOrigin | null } | null {
    const row = this.#origin.get(sessionId);
    return row ? { seq: row.seq, origin: row.origin === null ? null : (JSON.parse(row.origin) as SessionOrigin) } : null;
  }
}
