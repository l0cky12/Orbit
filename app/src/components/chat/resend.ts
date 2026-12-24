import { withQuote } from "../../core/text";
import type { Item } from "../../core/types";

export function markdownOf(item: Item | undefined): string | null {
  if (item?.kind !== "text") return null;
  return item.replyTo ? withQuote(item.md, item.replyTo) : item.md;
}

export interface Resend {
  readonly label: "Send again" | "Ask again";
  readonly text: string;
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
  const text = markdownOf(items.slice(0, at).findLast((other) => "from" in other && other.from === "user"));
  return text === null ? null : { label: "Ask again", text };
}
