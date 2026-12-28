import { DraftSendCard } from "../cards/draft-send/DraftSendCard";
import { QuestionCardView } from "../question-card/QuestionCardView";
import { client, type WaitingCard } from "./client";

export function WaitingCardView({ card, busy, onChange }: { card: WaitingCard; busy: boolean; onChange: () => Promise<void> }) {
  const { sessionId, callId } = card;
  if (card.kind === "draft") return <DraftSendCard id={card.draftId} fallback={<p role="status">Loading the draft…</p>} />;
  return (
    <QuestionCardView
      botId={sessionId}
      card={{ callId, questions: card.questions, settlement: null }}
      source={{
        busy,
        settle: async (settlement) => {
          await client?.settle(sessionId, callId, settlement);
          await onChange();
        },
      }}
    />
  );
}
