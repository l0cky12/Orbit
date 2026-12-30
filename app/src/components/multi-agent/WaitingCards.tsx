import { appFormFields, vaultFormFields } from "../../core/cards/vault-form";
import { DraftSendCard } from "../cards/draft-send/DraftSendCard";
import { VaultFormCard } from "../cards/vault-form/VaultFormCard";
import { QuestionCardView } from "../question-card/QuestionCardView";
import { client, type Approval, type WaitingCard } from "./client";
import { tell } from "./state";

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

/** agentd refuses a plain Allow for a Vault form, because only its values answer it. */
export const vaultFormOf = ({ tool, input, form }: Approval) => (vaultFormFields(tool, input) ?? appFormFields(form))?.vaultForm;

export function VaultApproval({ approval: { sessionId, callId }, form, onChange }: { approval: Approval; form: NonNullable<ReturnType<typeof vaultFormOf>>; onChange: () => Promise<void> }) {
  return (
    <VaultFormCard
      botId={sessionId}
      item={{ id: callId, state: "open" }}
      form={form}
      onAnswer={async (values) => {
        try {
          await client?.fillForm(sessionId, callId, values);
        } catch (error) {
          // A refused form leaves the list, and the message inside its card goes with it.
          tell(error);
          throw error;
        }
        await onChange();
      }}
    />
  );
}
