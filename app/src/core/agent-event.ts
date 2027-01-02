import type { AccessNeeded } from "./providers/types";
import type { Settlement } from "./question-card";

interface EventBase {
  readonly seq: number;
  readonly turnId?: string;
  readonly at: string;
  /** The request or voice call of the chat that the event belongs to. */
  readonly task?: { readonly call?: boolean };
}
interface CallEvent extends EventBase {
  readonly callId: string;
}

/** Who wrote the text of a turn, when it was not the user. */
type TurnSource =
  | { readonly kind: "teammate"; readonly id: string; readonly name: string }
  | { readonly kind: "subagent"; readonly id: string; readonly title: string; readonly status: "completed" | "failed" | "stopped" }
  | { readonly kind: "meeting"; readonly meeting?: string; readonly catchUp?: number };

type ShownEvent =
  | (EventBase & { readonly kind: "assistant_draft"; readonly turnId: string; readonly text: string })
  | (EventBase & { readonly kind: "review_started"; readonly turnId: string })
  | (EventBase & { readonly kind: "chat_pending"; readonly turnId: string; readonly text: string; readonly notice?: string; readonly clarify?: { readonly prompt?: string; readonly labels?: readonly string[] } })
  | (EventBase & { readonly kind: "chat_cancel"; readonly turnId: string })
  | (EventBase & { readonly kind: "limit_reached"; readonly turnId: string; readonly limit: { readonly kind: "bot" | "routine"; readonly tokens: number }; readonly model: string })
  | (EventBase & { readonly kind: "turn_started"; readonly turnId: string; readonly text: string; readonly from?: TurnSource; readonly voiceCall?: "standard" | "offline"; readonly assisted?: boolean; readonly card?: Settlement & { readonly callId: string } })
  | (EventBase & { readonly kind: "assistant_message"; readonly content: readonly { readonly type: string; readonly text?: string; readonly name?: string }[] })
  | (CallEvent & {
      readonly kind: "tool_call";
      readonly tool: string;
      readonly input: unknown;
      readonly access: "safe" | "needs_approval" | "rejected";
      readonly policyReason?: string;
    })
  | (CallEvent & { readonly kind: "waiting_approval"; readonly reason: string; readonly form?: unknown })
  | (CallEvent & { readonly kind: "approval_decided"; readonly decision: "approve" | "deny" })
  | (CallEvent & { readonly kind: "tool_started" })
  | (CallEvent & {
      readonly kind: "tool_result";
      readonly status: "ok" | "error" | "denied" | "interrupted" | "cancelled";
      readonly output: string;
    })
  | (EventBase & { readonly kind: "turn_ended"; readonly status: "completed" | "failed" | "cancelled"; readonly reason: string; readonly access?: AccessNeeded });

type ShownCall = EventBase & { readonly kind: "call_ended"; readonly callId: string; readonly startedAt: string; readonly endedAt: string };

/** What the Bot goes on with after a call, and its answer in writing. */
type CallWork =
  | (EventBase & { readonly kind: "call_task"; readonly callId: string; readonly turnId: string })
  | (EventBase & { readonly kind: "call_result"; readonly callId: string; readonly turnId: string; readonly status: "completed" | "failed" | "cancelled"; readonly reason: string; readonly text: string });

type HiddenEvent = EventBase & { readonly kind: "model_deferred" | "session_created" | "segment_started" | "request_rejected" | "turn_steered" | "call_report" | "call_closed" };

export type AgentEvent = ShownEvent | ShownCall | CallWork | HiddenEvent;
