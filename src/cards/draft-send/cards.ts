import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { DraftWorkspace, SlackDestination } from '../../connectors/slack/apps.js';
import type { Db } from '../../db.js';
import type { GoogleApps } from '../../google/apps.js';
import { errorMessage } from '../../logger.js';
import type { ToolRules } from '../../policy.js';
import type { Secrets } from '../../secrets.js';
import { NotSent, type DraftConnectors, type GmailReceipt, type PreparedSlackDraft } from './connectors.js';
import { Draft, DraftCardProblem, readyToSend, type SlackMessage } from './draft.js';
import { GmailFollowUps, type FollowUp } from './follow-ups.js';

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
  slack_delivery TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (session_id, call_id)
) STRICT;
`;
const COLUMNS = 'id, draft, state, revision, error, unconfirmed, sent_at AS sentAt, slack_delivery AS delivery';
const OPEN = `state IN ('pending', 'failed')`;
const CHANGED = 'This draft changed on another device. Check it, then send again.';
const REVIEW_SLACK = 'Review the Slack destination and message before sending.';

type SlackDelivery = SlackDestination & { messageTs: string | null };

export type DraftCard = {
  id: string;
  draft: Draft;
  state: 'pending' | 'sending' | 'sent' | 'discarded' | 'failed';
  /** Grows with every change. A Send names the revision that the user saw. */
  revision: number;
  error: string | null;
  /** Skydocked asked the service to send at least once, and does not know whether it did. A later try that fails does not change that. */
  unconfirmed: boolean;
  sentAt: string | null;
  followUp?: FollowUp;
  slackWorkspaces?: DraftWorkspace[];
  slackDelivery?: SlackDelivery & { url: string };
};
type Row = Omit<DraftCard, 'draft' | 'unconfirmed'> & { draft: string; unconfirmed: number; delivery: string | null };
type DraftReference = { id: string; sessionId: string; callId: string };
type Failure = { error: string; unconfirmed: boolean };

const checkFirst = (service: Draft['service']) => service === 'slack'
  ? 'may have been sent. Open the conversation in Slack to check.'
  : 'may have been sent. Check the Sent folder in Gmail before you send it again.';
const mayBeSent = (service: Draft['service'], reason: string): Failure => ({ error: `${reason} The message ${checkFirst(service)}`, unconfirmed: true });

function slackLink({ workspace, channel, messageTs }: SlackDelivery, threadTs: string): string {
  if (!/^(?:[\w-]+\.)+slack\.com$/.test(workspace.host)) return `https://app.slack.com/client/${workspace.id}/${channel.id}`;
  const thread = threadTs.trim();
  const ts = messageTs ?? thread;
  const link = `https://${workspace.host}/archives/${channel.id}${ts ? `/p${ts.replace('.', '')}` : ''}`;
  return messageTs && thread ? `${link}?thread_ts=${thread}&cid=${channel.id}` : link;
}

export class DraftCards {
  readonly followUps: GmailFollowUps;
  readonly #db: Db;
  readonly #secrets: Secrets;
  readonly #connectors: DraftConnectors;
  readonly #closing = new AbortController();
  readonly #sending = new Set<Promise<void>>();

  constructor(deps: { db: Db; secrets: Secrets; connectors: DraftConnectors; google?: GoogleApps; policy?: ToolRules }) {
    this.#db = deps.db;
    this.#secrets = deps.secrets;
    this.#connectors = deps.connectors;
    this.#db.transaction(() => {
      this.#db.exec(TABLE);
      this.#db.exec(`CREATE INDEX IF NOT EXISTS open_drafts ON draft_cards(session_id) WHERE ${OPEN}`);
      if (!this.#db.prepare(`SELECT 1 FROM pragma_table_info('draft_cards') WHERE name = 'slack_delivery'`).get()) {
        this.#db.exec('ALTER TABLE draft_cards ADD COLUMN slack_delivery TEXT');
      }
    }).immediate();
    this.followUps = new GmailFollowUps(deps.db, deps.google, deps.secrets, deps.policy);
    for (const { id, draft } of this.#rows(`state = 'sending'`)) this.#finish(id, mayBeSent(draft.service, 'Skydocked stopped while it was sending.'));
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
      SELECT id, session_id AS sessionId, call_id AS callId FROM draft_cards INDEXED BY open_drafts WHERE ${OPEN}
    `).all();
  }

  /** Takes only the fields that changed, so two devices do not undo each other's edits. */
  save(id: string, changes: Record<string, string>, revision: number): DraftCard {
    return this.#db
      .transaction(() => {
        const card = this.get(id);
        if (card.state !== 'pending' && card.state !== 'failed') return card;
        if (card.draft.service === 'slack' && card.unconfirmed) return card;
        if (card.revision !== revision) throw new DraftCardProblem('outdated', 'This draft changed on another device. Check both versions before saving.');
        const draft = Draft.parse({ ...card.draft, ...changes });
        this.#refuseSecrets(draft);
        this.#change(id, `draft = ?, slack_delivery = NULL`, OPEN, JSON.stringify(draft));
        return this.get(id);
      })
      .immediate();
  }

  /** The transaction is the lock: one caller moves this revision to `sending`, and only that caller reaches the connector. */
  async send(id: string, draft: Draft, revision: number): Promise<DraftCard> {
    if (this.get(id).draft.service !== draft.service) throw new DraftCardProblem('invalid', 'a draft cannot move to another service');
    this.#refuseSecrets(draft);
    const message = readyToSend(draft);
    if (message.service === 'slack') return this.#sendSlack(id, draft, revision, message);
    const isLocked = this.#changeAtRevision(id, revision, `state = 'sending', draft = ?, error = NULL`, JSON.stringify(draft));
    if (!isLocked) {
      const card = this.get(id);
      if (card.state === 'pending' || card.state === 'failed') throw new DraftCardProblem('outdated', CHANGED);
      return card;
    }
    return this.#deliver(id, 'gmail', () => this.#connectors.gmail(message, this.#signal()));
  }

  async reviewSlack(id: string, draft: Draft, revision: number): Promise<DraftCard> {
    const card = this.get(id);
    if (card.draft.service !== 'slack' || draft.service !== 'slack') throw new DraftCardProblem('invalid', 'Only a Slack draft has a Slack destination.');
    if (card.state !== 'pending' && card.state !== 'failed') return card;
    if (card.unconfirmed) return card;
    if (card.revision !== revision) throw new DraftCardProblem('outdated', CHANGED);
    this.#refuseSecrets(draft);
    const { destination } = await this.#prepareSlack(readyToSend(draft), this.#signal());
    if (!this.#changeAtRevision(id, revision, `draft = ?, slack_delivery = ?, state = 'pending', error = NULL`, JSON.stringify(draft), JSON.stringify({ ...destination, messageTs: null }))) {
      throw new DraftCardProblem('outdated', CHANGED);
    }
    return this.get(id);
  }

  async #sendSlack(id: string, draft: Draft, revision: number, message: SlackMessage): Promise<DraftCard> {
    const card = this.get(id);
    if (card.state !== 'pending' && card.state !== 'failed') return card;
    if (card.unconfirmed) return card;
    if (card.revision !== revision) throw new DraftCardProblem('outdated', CHANGED);
    if (!card.slackDelivery || !isDeepStrictEqual(card.draft, draft)) throw new DraftCardProblem('invalid', REVIEW_SLACK);
    const signal = this.#signal();
    const clearReview = () => this.#changeAtRevision(id, revision, `slack_delivery = NULL`);
    const { destination, post } = await this.#prepareSlack(message, signal).catch((error: unknown) => {
      if (!this.#closing.signal.aborted) clearReview();
      throw error;
    });
    const { workspace, channel } = card.slackDelivery;
    if (!isDeepStrictEqual({ workspace, channel }, destination)) {
      clearReview();
      throw new DraftCardProblem('outdated', 'The Slack destination changed. Review it again before sending.');
    }
    signal.throwIfAborted();
    if (!this.#changeAtRevision(id, revision, `state = 'sending', error = NULL`)) {
      const latest = this.get(id);
      if (latest.state === 'pending' || latest.state === 'failed') throw new DraftCardProblem('outdated', CHANGED);
      return latest;
    }
    return this.#deliver(id, 'slack', post);
  }

  #signal() {
    return AbortSignal.any([this.#closing.signal, AbortSignal.timeout(SEND_TIMEOUT_MS)]);
  }

  async #prepareSlack(message: SlackMessage, signal: AbortSignal): Promise<PreparedSlackDraft> {
    try {
      return await this.#connectors.slack.prepare(message, signal);
    } catch (error) {
      throw new DraftCardProblem('invalid', this.#secrets.redact(errorMessage(error)));
    }
  }

  async #deliver(id: string, service: Draft['service'], post: () => Promise<string | GmailReceipt | void>): Promise<DraftCard> {
    const sending = post().then(
      (receipt) => this.#db.transaction(() => {
        this.#finish(id, null, typeof receipt === 'string' ? receipt : undefined);
        if (typeof receipt === 'object') this.followUps.record(id, receipt);
      }).immediate(),
      (error: unknown) => {
        const reason = this.#secrets.redact(errorMessage(error));
        this.#finish(id, error instanceof NotSent ? { error: reason, unconfirmed: false } : mayBeSent(service, `The send was not confirmed (${reason}).`));
      },
    );
    this.#sending.add(sending);
    try {
      await sending;
    } finally {
      this.#sending.delete(sending);
    }
    return this.get(id);
  }

  discard(id: string, revision: number): DraftCard {
    const discarded = this.#changeAtRevision(id, revision, `state = 'discarded', error = NULL`);
    const card = this.get(id);
    if (!discarded && (card.state === 'pending' || card.state === 'failed')) {
      throw new DraftCardProblem('outdated', 'This draft changed on another device. Check it before discarding.');
    }
    return card;
  }

  async close(): Promise<void> {
    this.#closing.abort(new Error('Skydocked stopped'));
    await Promise.allSettled([...this.#sending, this.followUps.close()]);
  }

  #finish(id: string, failure: Failure | null, ts?: string | void): void {
    if (failure === null) {
      this.#change(id, `state = 'sent', sent_at = ?, unconfirmed = 0, slack_delivery = json_set(slack_delivery, '$.messageTs', ?)`, `state = 'sending'`, new Date().toISOString(), ts ?? null);
      return;
    }
    const { unconfirmed, draft } = this.get(id);
    const error = unconfirmed && !failure.unconfirmed ? `${failure.error} An earlier try ${checkFirst(draft.service)}` : failure.error;
    const unsure = Number(unconfirmed || failure.unconfirmed);
    this.#change(id, `state = 'failed', error = ?, unconfirmed = ?, slack_delivery = CASE WHEN ? THEN slack_delivery END`, `state = 'sending'`, error, unsure, unsure);
  }

  #change(id: string, set: string, only: string, ...values: (string | number | null)[]): boolean {
    return this.#db.prepare(`UPDATE draft_cards SET ${set}, revision = revision + 1, updated_at = ? WHERE id = ? AND ${only}`).run(...values, new Date().toISOString(), id).changes === 1;
  }

  #changeAtRevision(id: string, revision: number, set: string, ...values: (string | number | null)[]): boolean {
    return this.#db.transaction(() => this.get(id).revision === revision && this.#change(id, set, OPEN, ...values)).immediate();
  }

  #refuseSecrets(draft: Draft): void {
    if (!isDeepStrictEqual(this.#secrets.redactDeep(draft), draft)) throw new DraftCardProblem('invalid', 'This draft contains a secret that is saved in Skydocked. Remove it first.');
  }

  #read(where: string, ...values: string[]): DraftCard {
    const [card] = this.#rows(where, ...values);
    if (!card) throw new DraftCardProblem('missing', 'there is no such draft card');
    return card;
  }

  #rows(where: string, ...values: string[]): DraftCard[] {
    const rows = this.#db.prepare<string[], Row>(`SELECT ${COLUMNS} FROM draft_cards WHERE ${where}`).all(...values);
    return rows.map(({ draft: raw, delivery: info, unconfirmed, ...row }) => {
      const draft = JSON.parse(raw) as Draft;
      const card = { ...row, draft, unconfirmed: unconfirmed === 1 };
      if (draft.service !== 'slack') {
        const followUp = card.state === 'sent' && this.followUps.view(row.id);
        return followUp ? { ...card, followUp } : card;
      }
      const delivery = info === null ? null : JSON.parse(info) as SlackDelivery;
      return { ...card, slackWorkspaces: this.#connectors.slack.workspaces(), ...(delivery && { slackDelivery: { ...delivery, url: slackLink(delivery, draft.threadTs) } }) };
    });
  }
}
