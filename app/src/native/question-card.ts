import { cardItem, questionsIn } from "../core/question-card";
import type { Item } from "../core/types";
import type { AgentEvent } from "./events";

/** Runs after the event has changed `items`. The card takes the place of its own tool call and of the message that carries the answer. */
export function placeQuestionCard(items: Item[], event: AgentEvent) {
  const placeOf = (callId: string) => items.findLastIndex((item) => item.kind === "question" && item.card?.callId === callId);
  if (event.kind === "tool_call" && event.tool === "ask_question" && event.access !== "rejected") {
    const item = cardItem({ callId: event.callId, questions: questionsIn(event.input), settlement: null });
    if (!item) return;
    if (event.access === "safe") items.pop();
    items.push(item);
  }
  if (event.kind === "tool_result" && event.status !== "ok") {
    const at = placeOf(event.callId);
    if (at >= 0) items.splice(at, 1);
  }
  if (event.kind === "turn_started" && event.card) {
    const { callId, ...settlement } = event.card;
    const at = placeOf(callId);
    const item = items[at];
    if (item?.kind !== "question" || !item.card) return;
    items.pop();
    items[at] = cardItem({ ...item.card, settlement }) ?? item;
    return item.id;
  }
}
