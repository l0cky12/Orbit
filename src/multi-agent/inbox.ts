import { randomUUID } from 'node:crypto';
import type { Db } from '../db.js';
import type { TurnSource } from '../events.js';
import type { Secrets } from '../secrets.js';

export const HOP_BUDGET = 6;
export const SPAWN_BUDGET = 20;
const BUDGETS = { hops: HOP_BUDGET, spawns: SPAWN_BUDGET };

type Kind = 'teammate' | 'room' | 'subagent' | 'steer';
/** `ref` is the message of the room that a `room` item delivers. */
export type InboxItem = { id: string; ref: string | null; sessionId: string; kind: Kind; source: TurnSource | null; text: string; chainId: string };
type NewItem = Omit<InboxItem, 'id' | 'ref' | 'source'> & { dedupeKey: string; wakes: boolean; ref?: string; source?: TurnSource };
type Row = Omit<InboxItem, 'source'> & { source: string | null };

// SQLite needs the literal partial-index predicate to use open_agent_inbox for waiting and running rows.
export const WAITING = `state != 'done' AND state = 'waiting'`;

const COLUMNS = 'id, ref, session_id AS sessionId, kind, source, text, chain_id AS chainId';
const toItem = (row: Row): InboxItem => ({ ...row, source: row.source === null ? null : (JSON.parse(row.source) as TurnSource) });

/**
 * Everything that agentd itself has to tell a session. An item that wakes becomes a turn with the id of the item, so the
 * event log refuses to start it twice. Any other item joins the next turn, in the transaction that starts that turn.
 */
export class Inbox {
  readonly #db: Db;
  readonly #secrets: Secrets;

  constructor(db: Db, secrets: Secrets) {
    this.#db = db;
    this.#secrets = secrets;
  }

  has(dedupeKey: string): boolean {
    return this.#db.prepare('SELECT 1 FROM agent_inbox WHERE dedupe_key = ?').get(dedupeKey) !== undefined;
  }

  put({ sessionId, kind, ref, source, text, chainId, dedupeKey, wakes }: NewItem): void {
    this.#db
      .prepare(
        `INSERT INTO agent_inbox (id, dedupe_key, ref, session_id, kind, source, text, wakes, chain_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (dedupe_key) DO NOTHING`,
      )
      .run(randomUUID(), dedupeKey, ref ?? null, sessionId, kind, source ? JSON.stringify(this.#secrets.redactDeep(source)) : null, this.#secrets.redact(text), wakes ? 1 : 0, chainId, new Date().toISOString());
  }

  find(id: string): InboxItem | null {
    const row = this.#db.prepare<[string], Row>(`SELECT ${COLUMNS} FROM agent_inbox WHERE id = ?`).get(id);
    return row ? toItem(row) : null;
  }

  sessionsToWake(): string[] {
    return this.#db
      .prepare<[], { sessionId: string }>(`SELECT session_id AS sessionId FROM agent_inbox WHERE ${WAITING} AND wakes = 1 GROUP BY session_id ORDER BY MIN(seq)`)
      .all()
      .map(({ sessionId }) => sessionId);
  }

  nextWake(sessionId: string): InboxItem | null {
    // Check after LIMIT so a later delivery cannot overtake a pending routing decision.
    const row = this.#db.prepare<[string], Row>(`
      SELECT * FROM (SELECT ${COLUMNS} FROM agent_inbox WHERE ${WAITING} AND wakes = 1 AND session_id = ? ORDER BY seq LIMIT 1)
      WHERE kind != 'room' OR NOT EXISTS (SELECT 1 FROM room_routes WHERE message_id = ref)`).get(sessionId);
    return row ? toItem(row) : null;
  }

  reservedSeats(messageId: string): Set<string> {
    const rows = this.#db.prepare<[string], { seat: string }>(`SELECT session_id AS seat FROM agent_inbox WHERE ${WAITING} AND kind = 'room' AND ref = ?`).all(messageId);
    return new Set(rows.map(({ seat }) => seat));
  }

  /** Only the original seats still waiting for this decision can receive the message. */
  resolveRoom(messageId: string, text: string, chosen: ReadonlySet<string>): number {
    const waiting = `${WAITING} AND kind = 'room' AND ref = ? AND session_id = ?`;
    const fill = this.#db.prepare(`UPDATE agent_inbox SET text = ? WHERE ${waiting}`);
    const drop = this.#db.prepare(`DELETE FROM agent_inbox WHERE ${waiting}`);
    const redacted = this.#secrets.redact(text);
    let delivered = 0;
    for (const seat of this.reservedSeats(messageId)) {
      if (chosen.has(seat)) delivered += fill.run(redacted, messageId, seat).changes;
      else drop.run(messageId, seat);
    }
    return delivered;
  }

  isWaiting(sessionId: string): boolean {
    return this.nextWake(sessionId) !== null;
  }

  /** How many turns a session still has to run, with the one that runs now. */
  load(sessionId: string): number {
    return this.#db.prepare<[string], number>(`SELECT COUNT(*) FROM agent_inbox WHERE state != 'done' AND (state = 'running' OR wakes = 1) AND session_id = ?`).pluck().get(sessionId) ?? 0;
  }

  running(): InboxItem[] {
    return this.#db.prepare<[], Row>(`SELECT ${COLUMNS} FROM agent_inbox WHERE state != 'done' AND state = 'running' ORDER BY seq`).all().map(toItem);
  }

  /** A turn that answers a question card stays in the chain of the turn that asked, and its reply goes to the same room. */
  adopt(turnId: string, sessionId: string, askedInTurn: string): void {
    this.#db
      .prepare(
        `INSERT INTO agent_inbox (id, dedupe_key, session_id, kind, text, wakes, chain_id, state, turn_id, created_at)
         VALUES (@turnId, 'answer:' || @turnId, @sessionId, 'room', '', 0, @chainId, 'running', @turnId, @at)`,
      )
      .run({ turnId, sessionId, chainId: this.chainOf(askedInTurn), at: new Date().toISOString() });
  }

  start(id: string): void {
    this.#db.prepare(`UPDATE agent_inbox SET state = 'running', turn_id = id WHERE id = ?`).run(id);
  }

  finish(id: string): void {
    this.#db.prepare(`UPDATE agent_inbox SET state = 'done' WHERE id = ?`).run(id);
  }

  takeQueued(sessionId: string, turnId: string, parent?: string): InboxItem[] {
    const local = this.#take(sessionId, turnId, 'wakes = 0');
    // A topic can take its Bot's mail. Worker results and room deliveries stay local.
    return parent ? local.concat(this.#take(parent, turnId, `wakes = 0 AND kind = 'teammate'`)) : local;
  }

  takeSteering(sessionId: string, turnId: string): InboxItem[] {
    return this.#take(sessionId, turnId, `kind = 'steer'`);
  }

  drop(sessionId: string): void {
    this.#db.prepare(`DELETE FROM agent_inbox WHERE ${WAITING} AND session_id = ?`).run(sessionId);
  }

  /** Drops what waits for a session, except the end of a worker, which then waits for the next turn. */
  hush(sessionId: string): void {
    this.#db.prepare(`UPDATE agent_inbox SET wakes = 0 WHERE ${WAITING} AND kind = 'subagent' AND session_id = ?`).run(sessionId);
    this.#db.prepare(`DELETE FROM agent_inbox WHERE ${WAITING} AND kind != 'subagent' AND session_id = ?`).run(sessionId);
  }

  /** The user starts a new chain with each message. A turn that agentd started stays in the chain of its item. */
  chainOf(turnId: string): string {
    return this.find(turnId)?.chainId ?? turnId;
  }

  spend(chainId: string, what: keyof typeof BUDGETS): boolean {
    this.#db.prepare('INSERT INTO agent_chains (id) VALUES (?) ON CONFLICT (id) DO NOTHING').run(chainId);
    return this.#db.prepare(`UPDATE agent_chains SET ${what} = ${what} + 1 WHERE id = ? AND ${what} < ?`).run(chainId, BUDGETS[what]).changes === 1;
  }

  #take(sessionId: string, turnId: string, which: string): InboxItem[] {
    const where = `${WAITING} AND session_id = ? AND ${which}`;
    const items = this.#db.prepare<[string], Row>(`SELECT ${COLUMNS} FROM agent_inbox WHERE ${where} ORDER BY seq`).all(sessionId).map(toItem);
    this.#db.prepare(`UPDATE agent_inbox SET state = 'done', turn_id = ? WHERE ${where}`).run(turnId, sessionId);
    return items;
  }
}
