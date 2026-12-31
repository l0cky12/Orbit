import { withQuote } from "../../core/text";
import type { Item } from "../../core/types";

export function markdownOf(item: Item | undefined): string | null {
  if (item?.kind !== "text") return null;
  return item.replyTo ? withQuote(item.md, item.replyTo) : item.md;
}

export function canReply(item: Item, native: boolean): boolean {
  if (item.kind === "text" && item.replyable === false) return false;
  return !native || (item.kind === "text" && /^t[0-9]+$/.test(item.id));
}

export interface Resend {
  readonly label: "Send again" | "Ask again";
  readonly text: string;
}

/** The message of the user that started this turn, unless there was more than one. */
export function askedIn(items: readonly Item[], turnId: string): string | null {
  const [question, ...others] = items.filter((item) => item.kind === "text" && item.from === "user" && item.turnId === turnId);
  return others.length ? null : markdownOf(question);
}

export function resendOf(items: readonly Item[], itemId: string): Resend | null {
  const at = items.findIndex(({ id }) => id === itemId);
  const item = items[at];
  if (item?.kind !== "text") return null;
  if (item.from === "user") {
    const text = markdownOf(item);
    return text === null ? null : { label: "Send again", text };
  }
  if (items.findLastIndex((other) => other.kind === "text" && other.from === "bot") !== at) return null;
  if (!item.turnId) return null;
  const questions = items.filter((other) => other.kind === "text" && other.from === "user" && other.turnId === item.turnId);
  const question = questions[0];
  if (questions.length !== 1 || !question || items.indexOf(question) >= at) return null;
  const text = markdownOf(question);
  return text === null ? null : { label: "Ask again", text };
}
