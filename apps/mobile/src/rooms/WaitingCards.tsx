import type { Settlement } from '../api/schema';
import { DraftSendCard } from '../cards/draft-send/DraftSendCard';
import { QuestionCardView } from '../question-card/QuestionCardView';
import { Label } from '../ui/Label';
import type { WaitingCard } from './schema';

type Props = { card: WaitingCard; isBusy: boolean; onSettle: (sessionId: string, callId: string, settlement: Settlement) => void };

export function WaitingCardView({ card, isBusy, onSettle }: Props) {
  const { sessionId, callId } = card;
  if (card.kind === 'draft') return <DraftSendCard id={card.draftId} fallback={<Label color="textSoft">Loading the draft…</Label>} />;
  return <QuestionCardView sessionId={sessionId} card={{ callId, questions: card.questions, settlement: null }} isBusy={isBusy} onSettle={(id, settlement) => onSettle(sessionId, id, settlement)} />;
}
