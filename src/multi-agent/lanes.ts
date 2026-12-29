import type { Db } from '../db.js';
import type { Engine } from '../engine.js';
import type { PendingCards } from '../pending-cards.js';
import type { Inbox } from './inbox.js';
import type { Turns } from './turns.js';

/** How many messages of one room a Bot works on at once. The next one waits. */
const MAX_LANES = 3;

type Deps = { cards: PendingCards; db: Db; engine: Engine; inbox: Inbox; turns: Turns };

/**
 * The sessions that a Bot has in a room. A session runs one turn at a time, so a Bot that is busy takes the next message in
 * another session. Each one keeps its own place in the messages of the room, so it catches up before it answers.
 */
export class Lanes {
  readonly #deps: Deps;

  constructor(deps: Deps) {
    this.#deps = deps;
  }

  /** The first session comes first, because it holds most of what the Bot did here. */
  of(roomId: string, agentId: string): string[] {
    return this.#deps.db
      .prepare<[string, string], string>('SELECT session_id FROM room_seats WHERE room_id = ? AND agent_id = ? ORDER BY lane')
      .pluck()
      .all(roomId, agentId);
  }

  pick(room: { id: string; title: string }, agentId: string): string {
    const { cards, db, engine, inbox, turns } = this.#deps;
    // Stay behind an undecided message. Once selected, a running turn can overlap a new one.
    const reserved = db.prepare<[string, string], string>(`
      SELECT i.session_id FROM room_routes r JOIN agent_inbox i ON i.ref = r.message_id
      JOIN room_seats s ON s.session_id = i.session_id
      WHERE r.room_id = ? AND s.agent_id = ? AND i.kind = 'room' AND i.state != 'done' AND i.state = 'waiting'
      ORDER BY i.seq LIMIT 1`).pluck().get(room.id, agentId);
    if (reserved !== undefined) return reserved;
    const lanes = this.of(room.id, agentId);
    const asking = cards().sessions;
    const free = lanes.find((lane) => !turns.isRunning(lane) && inbox.load(lane) === 0 && !asking.has(lane));
    if (free !== undefined) return free;
    if (lanes.length < MAX_LANES) {
      const lane = engine.createSession(`Room: ${room.title}`, { kind: 'room', roomId: room.id });
      db.prepare('INSERT INTO room_lanes (session_id, room_id, agent_id) VALUES (?, ?, ?)').run(lane, room.id, agentId);
      return lane;
    }
    const [least] = lanes.map((lane) => ({ lane, load: inbox.load(lane) })).sort((one, other) => one.load - other.load);
    if (!least) throw new Error('a member of a room has no session');
    return least.lane;
  }

  sawUpTo(sessionId: string, seq: number): void {
    for (const table of ['room_members', 'room_lanes']) {
      this.#deps.db.prepare(`UPDATE ${table} SET seen_seq = MAX(seen_seq, ?) WHERE session_id = ?`).run(seq, sessionId);
    }
  }

  forget(roomId: string, agentId: string): void {
    for (const table of ['room_members', 'room_lanes']) this.#deps.db.prepare(`DELETE FROM ${table} WHERE room_id = ? AND agent_id = ?`).run(roomId, agentId);
  }
}
