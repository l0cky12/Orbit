import type { Db } from '../db.js';
import type { Persona } from '../events.js';
import type { Secrets } from '../secrets.js';
import type { Selection } from '../selection.js';
import { Refused } from './schema.js';

export type Agent = { id: string; name: string; about?: string | undefined; instructions: string; selection: Selection | null; sessionId: string };
type Row = Omit<Agent, 'selection'> & { selection: string | null };

const COLUMNS = 'id, name, instructions, selection, session_id AS sessionId';
const sameName = (one: string, other: string) => one.trim().toLowerCase() === other.trim().toLowerCase();

export const personaOf = ({ id, instructions }: Agent): Persona => ({ id, instructions });

/** The Bots, which belong to the desktop app. It sends the whole list whenever one changes. */
export class Roster {
  readonly #db: Db;
  readonly #secrets: Secrets;

  constructor(db: Db, secrets: Secrets) {
    this.#db = db;
    this.#secrets = secrets;
  }

  list(): Agent[] {
    return this.#db.prepare<[], Row>(`SELECT ${COLUMNS} FROM agents ORDER BY position`).all().map((row) => this.#toAgent(row));
  }

  get(id: string): Agent | null {
    const row = this.#db.prepare<[string], Row>(`SELECT ${COLUMNS}, about FROM agents WHERE id = ?`).get(id);
    return row ? this.#toAgent(row) : null;
  }

  /** The Bot of a session: its own chat, or its seat in a room. */
  ofSession(sessionId: string): Agent | null {
    const row = this.#db
      .prepare<[string, string, string], Row>(`SELECT ${COLUMNS} FROM agents WHERE session_id = ? OR id = (SELECT agent_id FROM room_members WHERE session_id = ?)
        OR EXISTS (SELECT 1 FROM chat_tasks t WHERE t.session_id = ? AND t.parent=agents.session_id AND t.bot=agents.id)`)
      .get(sessionId, sessionId, sessionId);
    return row ? this.#toAgent(row) : null;
  }

  resolve(wanted: string): Agent {
    const agents = this.list();
    const byId = agents.find(({ id }) => id === wanted.trim());
    if (byId) return byId;
    const named = agents.filter(({ name }) => sameName(name, wanted.replace(/^@/, '')));
    if (named.length === 1 && named[0]) return named[0];
    const known = agents.map(({ id, name }) => `${name} (${id})`).join(', ') || 'none';
    if (named.length > 1) throw new Refused('conflict', `more than one Bot is called ${wanted}. Use an id: ${known}`);
    throw new Refused('missing', `there is no Bot ${JSON.stringify(wanted)}. The Bots are: ${known}`);
  }

  replace(agents: Agent[]): void {
    if (new Set(agents.map(({ id }) => id)).size < agents.length || new Set(agents.map(({ sessionId }) => sessionId)).size < agents.length) {
      throw new Refused('invalid', 'each Bot needs its own id and its own session');
    }
    this.#db.prepare('DELETE FROM agents').run();
    const insert = this.#db.prepare('INSERT INTO agents (id, name, about, instructions, selection, session_id, position) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const [position, { id, name, about = '', instructions, selection, sessionId }] of agents.entries()) {
      insert.run(id, this.#secrets.redact(name), this.#secrets.redact(about), this.#secrets.redact(instructions), selection ? JSON.stringify(selection) : null, sessionId, position);
    }
  }

  #toAgent(row: Row): Agent {
    return { ...this.#secrets.redactDeep(row), selection: row.selection === null ? null : (JSON.parse(row.selection) as Selection) };
  }
}
