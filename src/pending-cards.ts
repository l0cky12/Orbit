import type { DraftCards } from './cards/draft-send/cards.js';
import { cardsIn, type QuestionCard } from './cards/question/card.js';
import type { decisionIndex } from './decision-index.js';
import type { EventLog } from './events.js';
import type { Secrets } from './secrets.js';

type Source = { sessionId: string; callId: string };
export type PendingCard = Source & ({ kind: 'question'; questions: QuestionCard['questions'] } | { kind: 'draft'; draftId: string });
export type PendingCards = { sessions(): Set<string>; of(sessionId: string): PendingCard[] };

type Deps = { index: ReturnType<typeof decisionIndex>; drafts: DraftCards; log: EventLog; secrets: Secrets };

/** The questions and message drafts that wait for the user. Approvals come from the engine. */
export function pendingCards({ index, drafts, log, secrets }: Deps): PendingCards {
  const asking = () => new Set(index.pending().filter(({ kind }) => kind === 'question').map(({ sessionId }) => sessionId));
  return {
    sessions: () => new Set([...asking(), ...drafts.openReferences().map(({ sessionId }) => sessionId)]),
    of(sessionId) {
      const questions = asking().has(sessionId) ? cardsIn(log.readForQuestionCards(sessionId)).filter(({ state }) => state === 'pending') : [];
      return secrets.redactDeep<PendingCard[]>([
        ...questions.map(({ callId, questions }) => ({ kind: 'question' as const, sessionId, callId, questions })),
        ...drafts.openReferences().filter((draft) => draft.sessionId === sessionId).map(({ id, callId }) => ({ kind: 'draft' as const, sessionId, callId, draftId: id })),
      ]);
    },
  };
}
