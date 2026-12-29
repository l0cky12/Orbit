import { z } from 'zod';
import type { Db } from '../db.js';
import type { Routines } from '../routines/routines.js';
import type { Secrets } from '../secrets.js';
import { EventSchedule, type TriggerEvent } from './event.js';
import { evaluate } from './filter.js';
import { samplesFor } from './samples.js';

type Outcome = 'matched' | 'filtered' | 'cooldown' | 'rate_limited' | 'paused';
type Decision = { outcome: Outcome; reason: string };
export type IngestResult = Outcome | 'duplicate' | 'unknown';
/** `payload` is null when the event was too large to keep. */
export type LoggedEvent = Decision & { id: number; source: string; type: string; payload: unknown; receivedAt: string; sessionId: string | null };
export type DryRun = { type: string; receivedAt: string | null; matched: boolean; reason: string; payload: unknown };

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const KEPT_EVENTS = 200;
const SHOWN_EVENTS = 100;
const TESTED_EVENTS = 20;
const SEEN_FOR_MS = 90 * DAY_MS;
const MAX_KEPT_BYTES = 32_768;

export const TestFilter = z.strictObject({ schedule: EventSchedule, routineId: z.string().max(100).optional() });

const ago = (now: Date, ms: number) => new Date(now.getTime() - ms).toISOString();

export class Triggers {
  readonly #db: Db;
  readonly #routines: Routines;
  readonly #secrets: Secrets;

  constructor(deps: { db: Db; routines: Routines; secrets: Secrets }) {
    this.#db = deps.db;
    this.#routines = deps.routines;
    this.#secrets = deps.secrets;
  }

  /** The dedupe key, the log row and the run are saved together, so a crash leaves all of them or none. */
  ingest(routineId: string, arrived: Omit<TriggerEvent, 'receivedAt'>, now = new Date()): IngestResult {
    const event: TriggerEvent = { ...arrived, receivedAt: now.toISOString() };
    return this.#db.transaction((): IngestResult => {
      const routine = this.#routines.onEvents(routineId);
      if (!routine || routine.schedule.source.kind !== event.source) return 'unknown';
      const seen = this.#db.prepare('INSERT OR IGNORE INTO trigger_seen (routine_id, dedupe_key, seen_at) VALUES (?, ?, ?)').run(routineId, event.dedupeKey, now.toISOString());
      if (seen.changes === 0) return 'duplicate';
      const { outcome, reason } = routine.paused ? { outcome: 'paused' as const, reason: '' } : this.#decide(routineId, routine.schedule, event, now);
      const sessionId = outcome === 'matched' ? this.#routines.startOnEvent(routine, event, now).sessionId : null;
      if (outcome === 'rate_limited') {
        this.#db.prepare(`INSERT INTO routine_health (routine_id, skipped) VALUES (?, 1)
          ON CONFLICT (routine_id) DO UPDATE SET skipped = skipped + 1`).run(routineId);
      }
      this.#record(routineId, event, { outcome, reason }, sessionId, now);
      return outcome;
    }).immediate();
  }

  events(routineId: string, limit = SHOWN_EVENTS): LoggedEvent[] {
    const rows = this.#db
      .prepare<[string, number], Omit<LoggedEvent, 'payload'> & { payload: string }>(
        `SELECT id, source, type, payload, received_at AS receivedAt, outcome, reason, session_id AS sessionId
         FROM trigger_events WHERE routine_id = ? ORDER BY id DESC LIMIT ?`,
      )
      .all(routineId, limit);
    return this.#secrets.redactDeep(rows.map((row) => ({ ...row, payload: JSON.parse(row.payload) as unknown })));
  }

  /** Starts nothing and records nothing. */
  test({ schedule, routineId }: z.infer<typeof TestFilter>): DryRun[] {
    const recent = routineId === undefined ? [] : this.events(routineId, TESTED_EVENTS).filter(({ source, payload }) => source === schedule.source.kind && payload !== null);
    const samples = samplesFor(schedule.source).map((sample) => ({ ...sample, receivedAt: null }));
    return [...recent, ...samples].map(({ type, payload, receivedAt }) => {
      const verdict = evaluate(schedule.filter, { type, payload });
      return { type, receivedAt, payload, matched: verdict.matched, reason: verdict.matched ? '' : verdict.reason };
    });
  }

  #decide(routineId: string, { filter, cooldownSeconds, maxRunsPerHour }: EventSchedule, event: TriggerEvent, now: Date): Decision {
    const verdict = evaluate(filter, event);
    if (!verdict.matched) return { outcome: 'filtered', reason: verdict.reason };
    const runsSince = (ms: number) =>
      this.#db
        .prepare<[string, string], { runs: number }>(`SELECT COUNT(*) AS runs FROM trigger_events WHERE routine_id = ? AND received_at > ? AND outcome = 'matched'`)
        .get(routineId, ago(now, ms))?.runs ?? 0;
    if (cooldownSeconds > 0 && runsSince(cooldownSeconds * 1000) > 0) return { outcome: 'cooldown', reason: `the last run started less than ${cooldownSeconds} seconds before` };
    if (runsSince(HOUR_MS) >= maxRunsPerHour) return { outcome: 'rate_limited', reason: `already started ${maxRunsPerHour} runs within an hour` };
    return { outcome: 'matched', reason: '' };
  }

  #record(routineId: string, { source, type, payload, receivedAt }: TriggerEvent, { outcome, reason }: Decision, sessionId: string | null, now: Date): void {
    const clean = JSON.stringify(this.#secrets.redactDeep(payload) ?? null);
    const kept = Buffer.byteLength(clean) > MAX_KEPT_BYTES ? 'null' : clean;
    this.#db
      .prepare('INSERT INTO trigger_events (routine_id, source, type, payload, received_at, outcome, reason, session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(routineId, source, this.#secrets.redact(type), kept, receivedAt, outcome, this.#secrets.redact(reason), sessionId);
    // The cooldown and the hourly cap count matched rows, so a flood of other events must not push those out.
    this.#db
      .prepare(
        `DELETE FROM trigger_events WHERE routine_id = @routineId AND NOT (outcome = 'matched' AND received_at > @day)
           AND id NOT IN (SELECT id FROM trigger_events WHERE routine_id = @routineId ORDER BY id DESC LIMIT @kept)`,
      )
      .run({ routineId, day: ago(now, DAY_MS), kept: KEPT_EVENTS });
    this.#db.prepare('DELETE FROM trigger_seen WHERE routine_id = ? AND seen_at < ?').run(routineId, ago(now, SEEN_FOR_MS));
  }
}
