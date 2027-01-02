import type { ApprovalItem, Item, TimeItem, ToolItem, SharedFact } from "./types";

const UNPRINTABLE = /(?!\n)[\p{Cc}\p{Cf}\u2028\u2029]/gu;

export const visible = (text: string) =>
  text.replace(UNPRINTABLE, (character) => character.split("").map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`).join(""));
export const oneLine = (text: string) => visible(text).replaceAll("\n", "\\n");

function unformat(text: string): string {
  if (/^[#>|]/m.test(text)) {
    text = text.replace(/^(?:#{1,3}|>) /gm, "").replace(/^\|.*$/gm, (row) => row.replaceAll("|", ""));
  }
  if (text.includes("**")) text = text.replace(/\*\*(?=\S)(.+?)(?<!\s)\*\*/gs, "$1");
  if (text.includes("*")) text = text.replace(/(^|[\s(])\*([^*\s][^*\n]*)\*/g, "$1$2");
  return text;
}

function prose(text: string): string {
  if (!text.includes("`")) return unformat(text);
  // Protect code before removing emphasis, including when the whole phrase is italic.
  const literals: string[] = [];
  const masked = text.replace(/`([^`\n]+)`|\uE000/g, (match, code) => {
    literals.push(code ?? match);
    return "\uE000";
  });
  let next = 0;
  return unformat(masked).replace(/\uE000/g, () => literals[next++]!);
}

export function plainMarkdown(md: string): string {
  if (!md.includes("```")) return prose(md).trim();
  // Like the chat renderer, treat everything up to the next fence (or end of reply) as code.
  return md.trim().split(/^```[^\n]*\n?/m).map((part, i) => i % 2 ? part : prose(part)).join("").trimEnd();
}

export function plainText(item: Item): string {
  switch (item.kind) {
    case "text":
      return plainMarkdown(item.md);
    case "question":
    case "tool":
    case "approval":
    case "draft":
      return item.title;
    case "files":
    case "images":
      return item.items.map((entry) => entry.name).join(", ");
    case "meeting":
      return item.text;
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

/** A rule can approve a call without a waiting_approval event, which would have supplied the body. */
export function hasChatCard(item: ApprovalItem | ToolItem): boolean {
  if (item.kind === "approval") return item.state !== "allowed" || item.body !== undefined || !!item.vaultForm;
  return !!(item.blocked || item.pageCall?.page || item.draftCardId);
}

export function messageReceipt(item: ToolItem, name = item.teammateMessage?.to): string {
  if (!item.teammateMessage || !name || item.state !== "done" || !item.steps[0]?.done) return "";
  return item.teammateMessage.priority ? `Sent a message to ${name}` : `Queued a message for ${name}`;
}

/** The small line in the chat after a Bot shared a fact. */
/** `scope` is who reads the fact after Undo. Null means that another Bot or the user shared it too. */
export const undoneText = (scope: string | null) => (scope === null ? "Your Bots still share this fact, because you or another Bot shared it too" : "Only this Bot has the fact now");

export const sharedLine = ({ text, replaced }: SharedFact) => `Shared with all your Bots: ${text}${replaced === undefined ? "" : `. It replaces: ${replaced}`}`;

export function announcement(item: Item): string {
  if ("from" in item && item.from === "user") return "";
  switch (item.kind) {
    case "event":
      return [item.lead, item.detail].filter(Boolean).join(", ");
    case "approval":
      return hasChatCard(item) ? approvalOutcome(item) ?? item.title : "";
    case "images":
      return item.items.some((picture) => picture.pending) ? "" : plainText(item);
    case "tool":
      return item.shared ? sharedLine(item.shared) : messageReceipt(item);
    default:
      return plainText(item);
  }
}

/** Compare by ID even across replays and reorders, but only strip markdown for changed rows. */
export function newAnnouncements(before: readonly Item[], items: readonly Item[]): string[] {
  const byId = new Map(before.map((item) => [item.id, item]));
  const messages: string[] = [];
  for (const item of items) {
    const previous = byId.get(item.id);
    if (previous === item) continue;
    const text = announcement(item);
    if (text && (!previous || announcement(previous) !== text)) messages.push(text);
  }
  return messages;
}

export const firstLine = (item: Item): string => plainText(item).split("\n")[0] ?? "";

export const withQuote = (md: string, quoted: string) => `> ${quoted}\n\n${md}`;

const DAY_MS = 86_400_000;
const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);
export const daysAgo = (at: number, now: number): number => Math.round((midnight(now) - midnight(at)) / DAY_MS);

export const clock = (at: number): string =>
  new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

export function timeLabel({ label, at }: Pick<TimeItem, "label" | "at">, now = Date.now()): string {
  if (at === undefined) return label;
  const days = daysAgo(at, now);
  const day =
    days <= 0 ? "Today"
    : days === 1 ? "Yesterday"
    : days < 7 ? new Date(at).toLocaleDateString("en-US", { weekday: "long" })
    : new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `${day} ${label}`;
}
