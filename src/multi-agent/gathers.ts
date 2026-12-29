import type { Db } from '../db.js';
import type { PendingCards } from '../pending-cards.js';

type State = 'collecting' | 'asked' | 'closed';
type Gather = { requestId: string; roomId: string; speakerId: string; round: number; state: State };
export type Report = { seq: number; id: string; kind: 'agent' | 'note'; authorId: string; authorName: string; text: string; at: string };

const GATHER = 'request_id AS requestId, room_id AS roomId, speaker_id AS speakerId, round, state';
const REPORT = 'seq, id, kind, author_id AS authorId, author_name AS authorName, text, created_at AS at';

/**
 * A message of the user that one Bot answers for all. It is `collecting` while the others work, `asked` once the speaker has
 * what they said, and `closed` when nothing more comes. The chain of the message holds the work of all of them.
 */
export class Gathers {
  readonly #db: Db;
  readonly #cards: PendingCards;

  constructor(db: Db, cards: PendingCards) {
    this.#db = db;
    this.#cards = cards;
  }

  start(roomId: string, requestId: string, speakerId: string): void {
    this.#db.prepare('INSERT INTO room_gathers (request_id, room_id, speaker_id) VALUES (?, ?, ?)').run(requestId, roomId, speakerId);
  }

  of(requestId: string): Gather | null {
    return this.#db.prepare<[string], Gather>(`SELECT ${GATHER} FROM room_gathers WHERE request_id = ?`).get(requestId) ?? null;
  }

  collecting(): Gather[] {
    return this.#db.prepare<[], Gather>(`SELECT ${GATHER} FROM room_gathers WHERE state = 'collecting'`).all();
  }

  inRoom(roomId: string): Gather[] {
    return this.#db.prepare<[string], Gather>(`SELECT ${GATHER} FROM room_gathers WHERE room_id = ? ORDER BY rowid`).all(roomId);
  }

  move(requestId: string, state: State): void {
    this.#db.prepare(`UPDATE room_gathers SET round = round + (@state = 'collecting'), state = @state WHERE request_id = @requestId`).run({ requestId, state });
  }

  /** The Bots that still owe the speaker something: a turn, the end of a worker, or a question that the user has not answered. */
  waitingFor({ requestId, roomId, speakerId }: Gather): string[] {
    const working = this.#db
      .prepare<{ requestId: string }, string>(
        `SELECT s.agent_id FROM agent_inbox i JOIN room_seats s ON s.session_id = i.session_id
         WHERE i.state != 'done' AND (i.wakes = 1 OR i.state = 'running') AND i.chain_id = @requestId
         UNION SELECT s.agent_id FROM subagents w JOIN room_seats s ON s.session_id = w.parent_session WHERE w.status = 'running' AND w.chain_id = @requestId`,
      )
      .pluck()
      .all({ requestId });
    return [...new Set([...working, ...this.#asking(requestId, roomId)])].filter((id) => id !== speakerId);
  }

  /** The Bots with a question on this message that the user has not answered. Their own turn or a worker of theirs asked it. */
  #asking(requestId: string, roomId: string): string[] {
    const cards = this.#cards();
    if (cards.sessions.size === 0) return [];
    const sessions = this.#db
      .prepare<[string, string, string], { agentId: string; sessionId: string; isWorker: 0 | 1 }>(
        `SELECT agent_id AS agentId, session_id AS sessionId, 0 AS isWorker FROM room_seats WHERE room_id = ?
         UNION ALL SELECT s.agent_id, w.session_id, 1 FROM subagents w JOIN room_seats s ON s.session_id = w.parent_session WHERE s.room_id = ? AND w.chain_id = ?`,
      )
      .all(roomId, roomId, requestId);
    return sessions
      .filter(({ sessionId, isWorker }) =>
        cards.sessions.has(sessionId) && cards.of(sessionId).some((card) => card.kind === 'question' && (isWorker === 1 || this.#chainOf(card.turnId) === requestId)))
      .map(({ agentId }) => agentId);
  }

  report(requestId: string, { id, kind, authorId, authorName, text }: Omit<Report, 'seq' | 'at'>): void {
    this.#db
      .prepare('INSERT INTO room_reports (id, request_id, kind, author_id, author_name, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING')
      .run(id, requestId, kind, authorId, authorName, text, new Date().toISOString());
  }

  reports(requestId: string): Report[] {
    return this.#db.prepare<[string], Report>(`SELECT ${REPORT} FROM room_reports WHERE request_id = ? ORDER BY seq`).all(requestId);
  }

  forget(requestId: string): void {
    this.#db.prepare('DELETE FROM room_reports WHERE request_id = ?').run(requestId);
    this.#db.prepare('DELETE FROM room_gathers WHERE request_id = ?').run(requestId);
  }

  #chainOf(turnId: string): string | undefined {
    return this.#db.prepare<[string], string>('SELECT chain_id FROM agent_inbox WHERE id = ?').pluck().get(turnId);
  }
}
