import type { Db } from '../db.js';
import type { AgentEvent, EventLog, TurnStatus } from '../events.js';

type Latest = { kind: 'turn_started' | 'turn_ended'; turnId: string };
export type Outcome = { status: TurnStatus; reason: string; reply: string };

export const textOf = (event: AgentEvent): string =>
  event.kind === 'assistant_message' ? event.content.flatMap((block) => (block.type === 'text' ? [String(block.text)] : [])).join('\n\n').trim() : '';

export class Turns {
  readonly #db: Db;
  readonly #log: EventLog;

  constructor(db: Db, log: EventLog) {
    this.#db = db;
    this.#log = log;
  }

  exists(sessionId: string): boolean {
    return this.#db.prepare(`SELECT 1 FROM events WHERE session_id = ? AND kind='session_created' AND COALESCE(json_extract(body,'$.origin.kind'),'chat') NOT IN ('task','call') LIMIT 1`).get(sessionId) !== undefined;
  }

  /** The Bot that the turns of a session belong to, or null when no turn has named one. */
  personaOf(sessionId: string): string | null {
    const named = this.#db
      .prepare<[string], { id: string }>(
        `SELECT json_extract(body, '$.persona.id') AS id FROM events WHERE session_id = ? AND kind = 'turn_started' AND json_extract(body, '$.persona.id') IS NOT NULL ORDER BY seq DESC LIMIT 1`,
      )
      .get(sessionId);
    return named?.id ?? this.#db.prepare<[string], string>(
      'SELECT bot FROM chat_tasks WHERE parent=? AND bot IS NOT NULL LIMIT 1',
    ).pluck().get(sessionId) ?? null;
  }

  isRunning(sessionId: string): boolean {
    return this.#latest(sessionId)?.kind === 'turn_started';
  }

  currentTurn(sessionId: string): string | null {
    const latest = this.#latest(sessionId);
    return latest?.kind === 'turn_started' ? latest.turnId : null;
  }

  lastStartedOffline(sessionId: string): boolean {
    return this.#db
      .prepare<[string], string>(`SELECT json_extract(body, '$.voiceCall') FROM events WHERE session_id = ? AND kind = 'turn_started' ORDER BY seq DESC LIMIT 1`)
      .pluck()
      .get(sessionId) === 'offline';
  }

  /** How the last turn of a session ended, or null while it runs or before there is one. */
  lastOutcome(sessionId: string): (Outcome & { turnId: string }) | null {
    const latest = this.#latest(sessionId);
    if (latest?.kind !== 'turn_ended') return null;
    const outcome = this.outcome(sessionId, latest.turnId);
    return outcome && { ...outcome, turnId: latest.turnId };
  }

  outcome(sessionId: string, turnId: string): Outcome | null {
    const ended = this.#db
      .prepare<[string, string], { status: TurnStatus; reason: string }>(
        `SELECT json_extract(body, '$.status') AS status, json_extract(body, '$.reason') AS reason FROM events
         WHERE session_id = ? AND kind = 'turn_ended' AND json_extract(body, '$.turnId') = ?`,
      )
      .get(sessionId, turnId);
    if (!ended) return null;
    const said = this.#log.read(sessionId).findLast((event) => event.kind === 'assistant_message' && event.turnId === turnId && textOf(event) !== '');
    return { ...ended, reply: said ? textOf(said) : '' };
  }

  #latest(sessionId: string): Latest | undefined {
    return this.#db
      .prepare<[string], Latest>(
        `SELECT kind, json_extract(body, '$.turnId') AS turnId FROM events
         WHERE session_id = ? AND kind IN ('turn_started', 'turn_ended') ORDER BY seq DESC LIMIT 1`,
      )
      .get(sessionId);
  }
}
