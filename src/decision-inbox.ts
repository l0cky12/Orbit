import type { DraftCards } from './cards/draft-send/cards.js';
import type { Db } from './db.js';
import { decisionIndex } from './decision-index.js';
import type { Secrets } from './secrets.js';

type Source = { sessionId: string; callId: string };
export type DecisionTarget =
  | { kind: 'approval' | 'question'; source: Source }
  | { kind: 'draft'; source: Source & { draftId: string } };
type Reference = { openedAt: string; revision: number; reason: string } & DecisionTarget;
type Owner = { bot: { id: string; name: string } | null; routineId?: string };
type InboxDeps = { db: Db; secrets: Secrets; drafts: DraftCards; ownerOf(sessionId: string): Owner | undefined };

const APPROVAL_REASONS = new Map([
  ['write_file', 'Write a file'],
  ['run_command', 'Run a command'],
  ['remember', 'Save a memory'],
  ['memory_forget', 'Remove a memory'],
]);

export function decisionInbox({ db, secrets, drafts, ownerOf }: InboxDeps) {
  const index = decisionIndex(db, secrets);

  function list() {
    const references: Reference[] = [];
    for (const { sessionId, callId, kind, openedAt, revision, tool } of index.pending()) {
      const reason = kind === 'question' ? 'Answer a question' : APPROVAL_REASONS.get(tool) ?? 'Approve a tool call';
      references.push({ kind, source: { sessionId, callId }, openedAt, revision, reason });
    }
    for (const { id, sessionId, callId, openedAt, revision, unconfirmedService } of drafts.openReferences()) {
      const reason = unconfirmedService === 'slack' ? 'Check delivery in Slack' : unconfirmedService === 'gmail' ? 'Check Sent in Gmail' : 'Review a message draft';
      references.push({ kind: 'draft', source: { sessionId, callId, draftId: id }, openedAt, revision, reason });
    }

    const owners = new Map<string, Owner | undefined>();
    return references.sort((a, b) => a.openedAt.localeCompare(b.openedAt)).flatMap((reference) => {
      const { sessionId } = reference.source;
      if (!owners.has(sessionId)) owners.set(sessionId, ownerOf(sessionId));
      const owner = owners.get(sessionId);
      if (!owner) return [];
      const { bot, routineId } = owner;
      // Keep mobile deep links and desktop cards in the single visible chat.
      const parent = db.prepare<[string], string>('SELECT parent FROM chat_tasks WHERE session_id=?').pluck().get(sessionId);
      if (parent) reference.source.sessionId = parent;
      return [secrets.redactDeep({ ...reference, ...(routineId && { routineId }), bot: bot ? { id: bot.id, name: bot.name } : { id: null, name: 'Skydocked' } })];
    });
  }

  function counts() {
    const sessions = new Map<string, number>();
    for (const { sessionId, count } of [...index.counts(), ...drafts.openCounts()]) sessions.set(sessionId, (sessions.get(sessionId) ?? 0) + count);
    if (!sessions.size) return [];
    const bots = new Map<string, number>();
    const routines = new Map<string, number>();
    for (const [sessionId, count] of sessions) {
      const owner = ownerOf(sessionId);
      const id = owner?.routineId ?? owner?.bot?.id;
      if (!owner || !id) continue;
      const group = owner.routineId ? routines : bots;
      group.set(id, (group.get(id) ?? 0) + count);
    }
    return secrets.redactDeep([
      ...Array.from(bots, ([botId, count]) => ({ botId, count })),
      ...Array.from(routines, ([routineId, count]) => ({ routineId, count })),
    ]);
  }

  return { list, counts };
}
