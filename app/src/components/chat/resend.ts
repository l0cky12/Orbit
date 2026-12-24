import { firstLine } from "../../core/text";
import type { Item } from "../../core/types";
import type { OutgoingMessage } from "../../ui/actions";

export const markdownOf = (item: Item): string | null => (item.kind === "text" ? item.md : null);

/** An item keeps only the first line of the message it quotes, so the newest earlier message that starts with that line stands in for it. */
function messageAt(items: readonly Item[], at: number): OutgoingMessage | null {
  const item = items[at];
  if (item?.kind !== "text") return null;
  const { md, replyTo } = item;
  const quoted = replyTo && items.slice(0, at).findLast((earlier) => firstLine(earlier) === replyTo);
  return { text: md, ...(quoted && { replyTo: quoted.id }) };
}

export interface Resend {
  readonly label: "Send again" | "Ask again";
  readonly message: OutgoingMessage;
}

export function resendOf(items: readonly Item[], itemId: string): Resend | null {
  const at = items.findIndex(({ id }) => id === itemId);
  const item = items[at];
  if (item?.kind !== "text") return null;
  if (item.from === "user") {
    const message = messageAt(items, at);
    return message && { label: "Send again", message };
  }
  if (items.findLastIndex((other) => other.kind === "text" && other.from === "bot") !== at) return null;
  const message = messageAt(items, items.slice(0, at).findLastIndex((other) => "from" in other && other.from === "user"));
  return message && { label: "Ask again", message };
}
