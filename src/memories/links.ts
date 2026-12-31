import type { Db } from '../db.js';
import type { MemorySource } from '../memory.js';

/** The place in an app where a source is: a message or a call in the chat of a Bot, or a room. */
export type Place = { kind: 'chat'; botId: string; itemId: string } | { kind: 'room'; roomId: string };
export type LinkedSource = Omit<MemorySource, 'callId' | 'sessionId' | 'seq' | 'scope'> & {
  /** The user typed the fact in Settings, on the phone or with agentctl. */
  typed?: true;
  /** A Bot without a chat that the user can open read or saved it. */
  from?: 'routine' | 'event';
  /** Missing when the chat is gone. Then there is nothing to open. */
  open?: Place;
};

type Event = { seq: number; session: string; kind: string; turnId: string | null };
type Origin = { kind: string; parentSessionId?: string; roomId?: string };

const EVENT = `SELECT seq, session_id AS session, kind, json_extract(body, '$.turnId') AS turnId FROM events`;

export class SourceLinks {
  readonly #db: Db;
  readonly #chatOwner: (sessionId: string) => string | null;

  /** `chatOwner` names the Bot whose current chat a session is. A chat from before a reset has none, because no app shows it. */
  constructor(db: Db, chatOwner: (sessionId: string) => string | null) {
    this.#db = db;
    this.#chatOwner = chatOwner;
  }

  link({ callId, sessionId, seq, scope: _, ...source }: MemorySource): LinkedSource {
    if (sessionId === 'api') return { ...source, typed: true };
    const at = this.#messageOf(sessionId, callId, seq);
    return at ? { ...source, ...this.#placeOf(at) } : source;
  }

  /** The message that the fact comes from, or the one that started the turn in which a Bot read or saved it. */
  #messageOf(sessionId: string, callId: string, seq: number | undefined): Event | undefined {
    const event = seq === undefined
      ? this.#db.prepare<[string, string], Event>(`${EVENT} WHERE session_id = ? AND kind = 'tool_call' AND json_extract(body, '$.callId') = ?`).get(sessionId, callId)
      : this.#db.prepare<[number], Event>(`${EVENT} WHERE seq = ?`).get(seq);
    if (!event || event.kind === 'turn_started') return event;
    return this.#db.prepare<[string, string | null], Event>(`${EVENT} WHERE session_id = ? AND kind = 'turn_started' AND json_extract(body, '$.turnId') = ?`).get(event.session, event.turnId);
  }

  #placeOf({ seq, session }: Event): Pick<LinkedSource, 'open' | 'from'> {
    const origin = this.#originOf(session);
    const inChat = (chat: string | undefined, itemId: string): Pick<LinkedSource, 'open'> => {
      const botId = chat === undefined ? null : this.#chatOwner(chat);
      return botId === null ? {} : { open: { kind: 'chat', botId, itemId } };
    };
    switch (origin?.kind) {
      case 'chat':
        return inChat(session, `t${seq}`);
      case 'task':
        return inChat(origin.parentSessionId, `t${seq}`);
      case 'call': {
        // The words of a call are gone, so the row of the call in the chat stands for them.
        const ended = this.#db.prepare<[string, string], number>(`SELECT seq FROM events WHERE session_id = ? AND kind = 'call_ended' AND json_extract(body, '$.callId') = ?`).pluck().get(origin.parentSessionId ?? '', session);
        return ended === undefined ? {} : inChat(origin.parentSessionId, `call${ended}`);
      }
      case 'room':
        return origin.roomId !== undefined && this.#db.prepare('SELECT 1 FROM rooms WHERE id = ?').get(origin.roomId) ? { open: { kind: 'room', roomId: origin.roomId } } : {};
      case 'subagent': {
        const started = this.#db.prepare<[string], Event>(
          `${EVENT} WHERE kind = 'tool_call' AND (session_id, json_extract(body, '$.callId')) IN (SELECT parent_session, call_id FROM subagents WHERE session_id = ?)`,
        ).get(session);
        const turn = started && this.#db.prepare<[string, string | null], Event>(`${EVENT} WHERE session_id = ? AND kind = 'turn_started' AND json_extract(body, '$.turnId') = ?`).get(started.session, started.turnId);
        return turn ? this.#placeOf(turn) : {};
      }
      case 'cron':
        return { from: 'routine' };
      case 'trigger':
        return { from: 'event' };
      default:
        return {};
    }
  }

  #originOf(session: string): Origin | undefined {
    const origin = this.#db.prepare<[string], string>(`SELECT json_extract(body, '$.origin') FROM events WHERE session_id = ? AND kind = 'session_created'`).pluck().get(session);
    return origin === undefined ? undefined : (JSON.parse(origin) as Origin);
  }
}
