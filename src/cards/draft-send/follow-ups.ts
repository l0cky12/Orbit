import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Db } from '../../db.js';
import type { GoogleApps } from '../../google/apps.js';
import { checkReply, composeMail } from '../../google/tools.js';
import type { ToolRules } from '../../policy.js';
import type { Secrets } from '../../secrets.js';
import { deliverGmail, NotSent, type GmailReceipt } from './connectors.js';
import { Draft, DraftCardProblem, readyToSend } from './draft.js';

const revision = z.int().nonnegative();
export const FollowUpAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('schedule'), revision, dueAt: z.iso.datetime() }),
  z.strictObject({ action: z.literal('cancel'), revision }),
  z.strictObject({ action: z.literal('check'), revision }),
  z.strictObject({ action: z.literal('review'), revision, draft: Draft }),
  z.strictObject({ action: z.literal('send'), revision, draft: Draft }),
]);
type Action = z.infer<typeof FollowUpAction>;
type Status = Awaited<ReturnType<typeof checkReply>> | 'available' | 'scheduled' | 'unknown' | 'reviewed' | 'sending' | 'sent' | 'uncertain' | 'refused';
export type FollowUp = { email: string; threadId: string; status: Status; revision: number; dueAt: string | null; body: string };
type Row = Omit<FollowUp, 'email' | 'threadId'> & { receipt: string; draft: string };
const changed = () => new DraftCardProblem('outdated', 'This follow-up changed. Check the current message before continuing.');

// Keep the receipt and reading permission local to this Google connection. A Home move does not transfer them.
export class GmailFollowUps {
  readonly #running = new Set<Promise<void>>();
  readonly #closing = new AbortController();
  constructor(private db: Db, private google: GoogleApps | undefined, private secrets: Secrets, private policy?: ToolRules) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS gmail_follow_ups (
        card_id TEXT PRIMARY KEY REFERENCES draft_cards(id) ON DELETE CASCADE,
        receipt TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'available',
        revision INTEGER NOT NULL DEFAULT 0,
        due_at TEXT,
        body TEXT NOT NULL DEFAULT ''
      ) STRICT;
      CREATE INDEX IF NOT EXISTS gmail_checks_due ON gmail_follow_ups(due_at) WHERE status = 'scheduled';
      UPDATE gmail_follow_ups SET status='uncertain', revision=revision+1 WHERE status='sending';
    `);
  }

  record(id: string, receipt: GmailReceipt) {
    this.db.prepare('INSERT INTO gmail_follow_ups(card_id, receipt) VALUES (?, ?)').run(id, JSON.stringify(receipt));
  }

  view(id: string) {
    return this.db.prepare<[string], FollowUp>(`
      SELECT json_extract(receipt, '$.email') AS email, json_extract(receipt, '$.threadId') AS threadId,
        status, revision, due_at AS dueAt, body FROM gmail_follow_ups WHERE card_id=?
    `).get(id);
  }

  tick() {
    if (this.#running.size || this.#closing.signal.aborted) return;
    const due = this.db.prepare<[string], { id: string; revision: number }>(`
      SELECT card_id AS id, revision FROM gmail_follow_ups WHERE status='scheduled' AND due_at<=? ORDER BY due_at LIMIT 1
    `).get(new Date().toISOString());
    if (due) void this.act(due.id, { action: 'check', revision: due.revision }).catch(() => {
      this.db.prepare("UPDATE gmail_follow_ups SET status='unknown', revision=revision+1 WHERE card_id=? AND revision=?").run(due.id, due.revision);
    });
  }

  async act(id: string, action: Action) {
    const task = this.#apply(id, action);
    this.#running.add(task);
    try { await task; } finally { this.#running.delete(task); }
  }

  async settled() {
    await Promise.allSettled(this.#running);
  }

  close() {
    this.#closing.abort();
    return this.settled();
  }

  async #apply(id: string, action: Action) {
    const row = this.db.prepare<[string], Row>(`
      SELECT f.receipt, f.status, f.revision, f.due_at AS dueAt, f.body, c.draft
      FROM gmail_follow_ups f JOIN draft_cards c ON f.card_id=c.id WHERE c.id=? AND c.state='sent'
    `).get(id);
    if (!row || row.revision !== action.revision || ['sending', 'sent', 'uncertain'].includes(row.status)) throw changed();
    const set = (status: Status, body = row.body, due = row.dueAt) => {
      const result = this.db.prepare('UPDATE gmail_follow_ups SET status=?, body=?, due_at=?, revision=revision+1 WHERE card_id=? AND revision=?')
        .run(status, body, due, id, row.revision);
      if (!result.changes) throw changed();
      row.revision++;
    };
    if (action.action === 'cancel') return set('available', '', null);
    if (action.action === 'schedule') {
      if (Date.parse(action.dueAt) <= Date.now()) throw new DraftCardProblem('invalid', 'Choose a future time.');
      return set('scheduled', row.body, new Date(action.dueAt).toISOString());
    }
    if (!row.dueAt || Date.parse(row.dueAt) > Date.now()) throw changed();
    const original = Draft.parse(JSON.parse(row.draft));
    if (original.service !== 'gmail') throw changed();
    const receipt = JSON.parse(row.receipt) as GmailReceipt;
    const draft = { ...original, account: receipt.email, threadId: receipt.threadId, cc: '', bcc: '', body: row.body };
    if (action.action === 'review' || action.action === 'send') {
      if (!['ready', 'refused', 'reviewed'].includes(row.status)) throw changed();
      if (action.action === 'review') draft.body = action.draft.body;
      if (!isDeepStrictEqual(draft, action.draft) || (action.action === 'send' && row.status !== 'reviewed')) throw changed();
      if (!isDeepStrictEqual(this.secrets.redactDeep(draft), draft)) throw new DraftCardProblem('invalid', 'Remove saved secrets from the follow-up.');
      readyToSend(draft);
      if (action.action === 'review') return set('reviewed', draft.body);
    }
    const message = readyToSend({ ...draft, body: draft.body || original.body });
    if (message.service !== 'gmail') throw changed();
    const { google } = this;
    const current = () => {
      const account = google?.connection('gmail', receipt.email);
      if (account?.id !== receipt.accountId || account.generation !== receipt.generation) return false;
      const groups = this.policy?.permissions?.current.groups;
      if (groups?.['mcp__orbit-gmail:reads'] === 'deny' || this.policy?.ruleFor('mcp__orbit-gmail__read_message') === 'deny') return false;
      if (action.action === 'send' && (groups?.['mcp__orbit-gmail:writes'] === 'deny' || this.policy?.ruleFor('mcp__orbit-gmail__send_message') === 'deny')) return false;
      return !this.db.prepare(`SELECT 1 FROM draft_cards c LEFT JOIN chat_tasks t ON t.session_id=c.session_id
        JOIN retired_chat_queues r ON r.session_id=coalesce(t.parent,c.session_id) WHERE c.id=?`).get(id);
    };
    if (!google || !current()) return set('unknown');
    const signal = AbortSignal.any([this.#closing.signal, AbortSignal.timeout(45_000)]);
    let posting = false;
    try {
      const requests = google.watchedRequestsFor('gmail', receipt.accountId, signal, current);
      const mail = action.action === 'send' ? await composeMail({ ...message, replyTo: receipt.id }, requests.google, receipt.threadId) : null;
      const status = await checkReply(requests.google, receipt.threadId, receipt.id, message.to);
      if (this.#closing.signal.aborted) return;
      if (!requests.current()) return set('unknown');
      if (!mail || status !== 'ready') return set(status);
      // Claim this exact reviewed revision only after the last thread read.
      set('sending');
      posting = true;
      await deliverGmail(mail, requests.google);
      set('sent');
    } catch (error) {
      if (error instanceof DraftCardProblem) throw error;
      if (!posting && this.#closing.signal.aborted) return;
      set(!posting ? 'unknown' : error instanceof NotSent ? 'refused' : 'uncertain');
    }
  }
}
