import type { ApprovalItem, Item, TimeItem } from "./types";

/** The note that stands in for a conversation when agentd cannot be reached. */
export const OFFLINE_ID = "offline";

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

export function approvalOutcome({ state, rule }: ApprovalItem): string | null {
  if (state === "allowed") return `Allowed · ${rule}`;
  if (state === "denied") return `Denied · ${rule}`;
  if (state === "stopped") return `Stopped · ${rule}`;
  return null;
}

export function announcement(item: Item): string {
  if ("from" in item && item.from === "user") return "";
  switch (item.kind) {
    case "event":
      return [item.lead, item.detail].filter(Boolean).join(", ");
    case "approval":
      return approvalOutcome(item) ?? item.title;
    case "images":
      return item.items.some((picture) => picture.pending) ? "" : plainText(item);
    case "tool":
      return "";
    default:
      return plainText(item);
  }
}

export const firstLine = (item: Item): string => plainText(item).split("\n")[0] ?? "";

const DAY_MS = 86_400_000;
const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);

export const clock = (at: number): string =>
  new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

export function timeLabel({ label, at }: Pick<TimeItem, "label" | "at">, now = Date.now()): string {
  if (at === undefined) return label;
  const days = Math.round((midnight(now) - midnight(at)) / DAY_MS);
  const day =
    days <= 0 ? "Today"
    : days === 1 ? "Yesterday"
    : days < 7 ? new Date(at).toLocaleDateString("en-US", { weekday: "long" })
    : new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `${day} ${label}`;
}
