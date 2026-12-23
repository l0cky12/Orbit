import type { Item, TimeItem } from "./types";

/** What an item says without its Markdown marks, for previews, quotes, copying and announcements. */
export function plainText(item: Item): string {
  switch (item.kind) {
    case "text":
      return item.md.replace(/```\w*\n?/g, "").replace(/[*_`#>|]/g, "").trim();
    case "question":
    case "tool":
    case "approval":
    case "draft":
      return item.title;
    case "files":
    case "images":
      return item.items.map((entry) => entry.name).join(", ");
    case "time":
    case "note":
    case "event":
      return "";
    default:
      return item satisfies never;
  }
}

export const firstLine = (item: Item): string => plainText(item).split("\n")[0] ?? "";

const DAY_MS = 86_400_000;
const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);

export function timeLabel({ label, at }: TimeItem, now = Date.now()): string {
  if (at === undefined) return label;
  const days = Math.round((midnight(now) - midnight(at)) / DAY_MS);
  const day =
    days <= 0 ? "Today"
    : days === 1 ? "Yesterday"
    : days < 7 ? new Date(at).toLocaleDateString("en-US", { weekday: "long" })
    : new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `${day} ${label}`;
}
