import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Db } from '../../db.js';
import { errorMessage } from '../../logger.js';
import type { Secrets } from '../../secrets.js';
import { NotSent, type DraftConnectors } from './connectors.js';
import { Draft, DraftCardProblem, readyToSend, type Mail, type SlackMessage } from './draft.js';

const SEND_TIMEOUT_MS = 45_000;

const TABLE = `
CREATE TABLE IF NOT EXISTS draft_cards (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  call_id TEXT NOT NULL,
  draft TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'sending', 'sent', 'discarded', 'failed')),
  revision INTEGER NOT NULL DEFAULT 0,
  error TEXT CHECK ((error IS NOT NULL) = (state = 'failed')),
  unconfirmed INTEGER NOT NULL DEFAULT 0 CHECK (unconfirmed = 0 OR state IN ('sending', 'failed', 'discarded')),
  sent_at TEXT CHECK ((sent_at IS NOT NULL) = (state = 'sent')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (session_id, call_id)
) STRICT;
`;
const COLUMNS = 'id, draft, state, revision, error, unconfirmed, sent_at AS sentAt';
const OPEN = `state IN ('pending', 'failed')`;

export type DraftCard = {
  id: string;
  draft: Draft;
  state: 'pending' | 'sending' | 'sent' | 'discarded' | 'failed';
  /** Grows with every change. A Send names the revision that the user saw. */
  revision: number;
  error: string | null;
  /** Orbit asked the service to send at least once, and does not know whether it did. A later try that fails does not change that. */
  unconfirmed: boolean;
  sentAt: string | null;
};
type Row = Omit<DraftCard, 'draft' | 'unconfirmed'> & { draft: string; unconfirmed: number };
type DraftReference = { id: string; sessionId: string; callId: string; openedAt: string; revision: number };
type Failure = { error: string; unconfirmed: boolean };

const SENT_PLACE: Record<Draft['service'], string> = { gmail: 'the Sent folder in Gmail', slack: 'the conversation in Slack' };
const checkFirst = (service: Draft['service']) => `may have been sent. Check ${SENT_PLACE[service]} before you send it again.`;
const mayBeSent = (service: Draft['service'], reason: string): Failure => ({ error: `${reason} The message ${checkFirst(service)}`, unconfirmed: true });

export class DraftCards {
  readonly #db: Db;
  readonly #secrets: Secrets;
  readonly #connectors: DraftConnectors;
  readonly #closing = new AbortController();
  readonly #sending = new Set<Promise<void>>();

  constructor(deps: { db: Db; secrets: Secrets; connectors: DraftConnectors }) {
    this.#db = deps.db;
    this.#secrets = deps.secrets;
    this.#connectors = deps.connectors;
    this.#db.exec(TABLE);
    for (const { id, draft } of this.#rows(`state = 'sending'`)) this.#finish(id, mayBeSent(draft.service, 'Orbit stopped while it was sending.'));
  }

  create(draft: Draft, { sessionId, callId }: { sessionId: string; callId: string }): DraftCard {
    this.#refuseSecrets(draft);
    const now = new Date().toISOString();
    this.#db
      .prepare(`INSERT INTO draft_cards (id, session_id, call_id, draft, state, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?) ON CONFLICT (session_id, call_id) DO NOTHING`)
      .run(randomUUID(), sessionId, callId, JSON.stringify(draft), now, now);
    return this.#read('session_id = ? AND call_id = ?', sessionId, callId);
  }

  get = (id: string): DraftCard => this.#read('id = ?', id);

  openReferences(): DraftReference[] {
    return this.#db.prepare<[], DraftReference>(`
      SELECT id, session_id AS sessionId, call_id AS callId, created_at AS openedAt, revision
      FROM draft_cards WHERE ${OPEN}
    `).all();
  }

  /** Takes only the fields that changed, so two devices do not undo each other's edits. */
  save(id: string, changes: Record<string, string>): DraftCard {
    return this.#db
      .transaction(() => {
        const draft = Draft.parse({ ...this.get(id).draft, ...changes });
        this.#refuseSecrets(draft);
        this.#change(id, `draft = ?`, OPEN, JSON.stringify(draft));
        return this.get(id);
      })
      .immediate();
  }

  /** The transaction is the lock: one caller moves this revision to `sending`, and only that caller reaches the connector. */
  async send(id: string, draft: Draft, revision: number): Promise<DraftCard> {
    if (this.get(id).draft.service !== draft.service) throw new DraftCardProblem('invalid', 'a draft cannot move to another service');
    this.#refuseSecrets(draft);
    const message = readyToSend(draft);
    const isLocked = this.#db
      .transaction(() => this.get(id).revision === revision && this.#change(id, `state = 'sending', draft = ?, error = NULL`, OPEN, JSON.stringify(draft)))
      .immediate();
    if (!isLocked) {
      const card = this.get(id);
      if (card.state === 'pending' || card.state === 'failed') throw new DraftCardProblem('outdated', 'This draft changed on another device. Check it, then send again.');
      return card;
    }
    const sending = this.#deliver(message).then((failure) => this.#finish(id, failure));
    this.#sending.add(sending);
    try {
      await sending;
    } finally {
      this.#sending.delete(sending);
    }
    return this.get(id);
  }

  discard(id: string): DraftCard {
    this.#change(id, `state = 'discarded', error = NULL`, OPEN);
    return this.get(id);
  }

  async close(): Promise<void> {
    this.#closing.abort(new Error('Orbit stopped'));
    await Promise.allSettled(this.#sending);
  }

  async #deliver(message: Mail | SlackMessage): Promise<Failure | null> {
    const signal = AbortSignal.any([this.#closing.signal, AbortSignal.timeout(SEND_TIMEOUT_MS)]);
    try {
      if (message.service === 'gmail') await this.#connectors.gmail(message, signal);
      else await this.#connectors.slack(message, signal);
      return null;
    } catch (error) {
      const reason = this.#secrets.redact(errorMessage(error));
      return error instanceof NotSent ? { error: reason, unconfirmed: false } : mayBeSent(message.service, `The send was not confirmed (${reason}).`);
    }
  }

  #finish(id: string, failure: Failure | null): void {
    if (failure === null) {
      this.#change(id, `state = 'sent', sent_at = ?, unconfirmed = 0`, `state = 'sending'`, new Date().toISOString());
      return;
    }
    const { unconfirmed, draft } = this.get(id);
    const error = unconfirmed && !failure.unconfirmed ? `${failure.error} An earlier try ${checkFirst(draft.service)}` : failure.error;
    this.#change(id, `state = 'failed', error = ?, unconfirmed = ?`, `state = 'sending'`, error, Number(unconfirmed || failure.unconfirmed));
  }

  #change(id: string, set: string, only: string, ...values: (string | number)[]): boolean {
    return this.#db.prepare(`UPDATE draft_cards SET ${set}, revision = revision + 1, updated_at = ? WHERE id = ? AND ${only}`).run(...values, new Date().toISOString(), id).changes === 1;
  }

  #refuseSecrets(draft: Draft): void {
    if (!isDeepStrictEqual(this.#secrets.redactDeep(draft), draft)) throw new DraftCardProblem('invalid', 'This draft contains a secret that is saved in Orbit. Remove it first.');
  }

  #read(where: string, ...values: string[]): DraftCard {
    const [card] = this.#rows(where, ...values);
    if (!card) throw new DraftCardProblem('missing', 'there is no such draft card');
    return card;
  }

  #rows(where: string, ...values: string[]): DraftCard[] {
    const rows = this.#db.prepare<string[], Row>(`SELECT ${COLUMNS} FROM draft_cards WHERE ${where}`).all(...values);
    return rows.map((row) => ({ ...row, draft: JSON.parse(row.draft) as Draft, unconfirmed: row.unconfirmed === 1 }));
  }
}
