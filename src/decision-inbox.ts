import type { DraftCards } from './cards/draft-send/cards.js';
import { cardEntries } from './cards/question/card.js';
import type { EventLog } from './events.js';
import { awaitingApproval, fold } from './session.js';

type Source = { sessionId: string; callId: string };
export type DecisionTarget =
  | { kind: 'approval' | 'question'; source: Source }
  | { kind: 'draft'; source: Source & { draftId: string } };
type Reference = { openedAt: string; revision: number; reason: string } & DecisionTarget;
type Bot = { id: string; name: string };

const APPROVAL_REASONS = new Map([
  ['write_file', 'Write a file'],
  ['run_command', 'Run a command'],
  ['remember', 'Save a memory'],
  ['memory_forget', 'Remove a memory'],
]);

type InboxDeps = { log: EventLog; drafts: DraftCards; botOf(sessionId: string): Bot | null | undefined };

export function decisionInbox({ log, drafts, botOf }: InboxDeps) {
  const references: Reference[] = [];
  for (const sessionId of log.sessionsWithOpenTurn()) {
    const events = log.readForView(sessionId);
    const { turn } = fold(events);
    const pending = new Map(awaitingApproval(turn).map(({ callId, tool }) => [callId, tool]));
    for (const event of events) {
      if (event.kind !== 'waiting_approval' || event.turnId !== turn?.turnId) continue;
      const tool = pending.get(event.callId);
      if (tool !== undefined) references.push({
        kind: 'approval', source: { sessionId, callId: event.callId }, openedAt: event.at, revision: event.seq,
        reason: APPROVAL_REASONS.get(tool) ?? 'Approve a tool call',
      });
    }
  }
  for (const sessionId of log.questionSessionIds()) {
    for (const { card, opened } of cardEntries(log.readForQuestionCards(sessionId))) {
      if (card.state === 'pending') references.push({
        kind: 'question', source: { sessionId, callId: card.callId }, openedAt: opened.at, revision: opened.seq,
        reason: 'Answer a question',
      });
    }
  }
  for (const { id, sessionId, callId, openedAt, revision } of drafts.openReferences()) {
    references.push({ kind: 'draft', source: { sessionId, callId, draftId: id }, openedAt, revision, reason: 'Review a message draft' });
  }

  const bots = new Map<string, Bot | null | undefined>();
  return references.sort((a, b) => a.openedAt.localeCompare(b.openedAt)).flatMap((reference) => {
    const { sessionId } = reference.source;
    if (!bots.has(sessionId)) bots.set(sessionId, botOf(sessionId));
    const bot = bots.get(sessionId);
    if (bot === undefined) return [];
    return [{ ...reference, bot: bot ? { id: bot.id, name: bot.name } : { id: null, name: 'Orbit' } }];
  });
}
