import { MAX_IMPORT_CONVERSATIONS, WEB_COPIES_MB, planTransfer, type TransferFile } from "./transfer";
import { gapIn } from "./activity";
import { plainQuestions } from "./question-card";
import { approvalOutcome } from "./text";
import type { ApprovalItem, Bot, DraftItem, Item, QuestionItem, Sender, Step, TimeItem, ToolItem, World } from "./types";

const MAX_NAME = 60;
const MAX_NAME_BYTES = 255 - "skydocked--YYYY-MM-DD-HHmmss.html".length;

const escaped = (text: string) =>
  text.replace(/\s+/g, " ").trim()
    .replace(/[\\`*_~<[\]]|&(?=#?\w+;)/g, "\\$&")
    .replace(/^(?=[-+#>])|^\d+(?=[.)](?: |$))/, "$&\\");

function fenced(text: string): string {
  const longest = (text.match(/`+/g) ?? []).reduce((most, run) => Math.max(most, run.length), 2);
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
}

// Four spaces or a tab make a fence literal code, not a block boundary.
const OPENING = /^( {0,3}(?:(?:[-*+]|\d+[.)])\s+)*)(`{3,}(?!.*`)|~{3,}|<!--(?!.*-->)|<(pre|textarea|style|script)(?=[\s>]|$))/i;

function isClosedBy(line: string, mark: string): boolean {
  if (mark === "<!--") return line.includes("-->");
  if (mark.startsWith("</")) return line.toLowerCase().includes(mark);
  return /^ {0,3}(`+|~+)[ \t]*$/.exec(line)?.[1]?.startsWith(mark) ?? false;
}

function columns(prefix: string) {
  let width = 0;
  for (const char of prefix) width += char === "\t" ? 4 - width % 4 : 1;
  return width;
}

function withClosing(md: string): string {
  md = md.replace(/\r(?!\n)/g, "\n");
  let mark = "";
  let indent = "";
  for (const line of md.split(/\r?\n/)) {
    // Leaving a list ends its block. The same line can open a new top-level fence.
    if (mark && indent.trim() && line.trim() && columns(/^[ \t]*/.exec(line)?.[0] ?? "") < columns(indent)) mark = "";
    if (mark) {
      if (isClosedBy(line, mark)) mark = "";
      continue;
    }
    const opening = OPENING.exec(line);
    if (!opening) continue;
    const [, prefix = "", token = "", tag] = opening;
    indent = prefix;
    mark = tag ? `</${tag.toLowerCase()}>` : token;
    if (tag && isClosedBy(line, mark)) mark = "";
  }
  const endsWithItsList = indent.trim() !== "";
  return mark && !endsWithItsList ? `${md}\n${indent}${mark === "<!--" ? "-->" : mark}` : md;
}

const blocks = (...parts: readonly (string | false | undefined)[]) => parts.filter(Boolean).join("\n\n");

const checkbox = (checked: boolean, text: string) => `- [${checked ? "x" : " "}] ${text}`;

// Keep the local time zone current between exports and skip setup for undated chats.
export function createDateLabel() {
  let formatter: Intl.DateTimeFormat | undefined;
  return ({ label, at }: TimeItem): string => {
    if (at === undefined) return label;
    const date = new Date(at);
    if (Number.isNaN(date.getTime())) return `${date.toString()}, ${label}`;
    formatter ??= new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
    return `${formatter.format(date)}, ${label}`;
  };
}

export const QUESTION_OUTCOMES = { open: "Not answered yet", answered: "Answered", skipped: "Skipped" } satisfies Record<QuestionItem["state"], string>;

export const DRAFT_OUTCOMES = {
  open: "Not sent", editing: "Not sent", sent: "Sent", discarded: "Discarded",
} satisfies Record<DraftItem["state"], string>;

export const approvalStatus = (item: ApprovalItem): string =>
  approvalOutcome(item) ?? (item.state === "processing" ? "Being processed" : "Waiting for an answer");

function questionBody({ subtitle, options, state, answer = [], otherText }: QuestionItem): string {
  const list = options.map((option, i) => checkbox(answer.includes(i), escaped(option)));
  if (otherText?.trim()) list.push(checkbox(true, `Something else: ${escaped(otherText)}`));
  return blocks(subtitle && escaped(subtitle), list.join("\n"), QUESTION_OUTCOMES[state]);
}

function stepLine({ label, detail, done = false }: Step): string {
  if (!label.includes("\n")) return checkbox(done, detail ? `${escaped(label)}: ${escaped(detail)}` : escaped(label));
  return blocks(checkbox(done, detail ? escaped(detail) : "Output"), fenced(label).replace(/^(?=.)/gm, "  "));
}

export const progress = ({ state, took }: ToolItem) => (state === "running" ? "running" : took ?? "done");

const approvalBody = (item: ApprovalItem): string =>
  blocks(item.body && escaped(item.body), item.detail && fenced(item.detail), escaped(approvalStatus(item)));

function draftBody({ lead, leadValue, body, state }: DraftItem): string {
  return blocks(leadValue && escaped(lead ? `${lead}: ${leadValue}` : leadValue), fenced(body), DRAFT_OUTCOMES[state]);
}

function itemMarkdown(
  item: Item,
  botName: string,
  nameOf: (botId: string) => string | undefined,
  dateLabel: (item: TimeItem) => string,
): string {
  const bot = escaped(botName);
  const by = (from: Sender) => (from === "user" ? "You" : bot);
  switch (item.kind) {
    case "time":
      return `---\n\n*${escaped(dateLabel(item))}*`;
    case "note":
      return `*${escaped(item.label)}*`;
    case "event":
      return `*${escaped([item.lead, item.detail].filter(Boolean).join(": "))}*`;
    case "text": {
      const author = item.author && (nameOf(item.author) ?? "Deleted Bot");
      return blocks(
        `**${author ? escaped(author) : by(item.from)}:**`,
        item.replyTo && `> ${escaped(item.replyTo)}`,
        withClosing(item.md),
        item.reaction && `*Reaction: ${escaped(item.reaction)}*`,
      );
    }
    case "question":
      return blocks(`**${bot} asked:** ${escaped(item.title)}`, questionBody(item));
    case "tool":
      return blocks(`**${bot} used a tool:** ${escaped(item.title)} (${escaped(progress(item))})`, item.steps.map(stepLine).join("\n"));
    case "approval":
      return blocks(`**${bot} asked for approval:** ${escaped(item.title)} (${escaped(item.app)})`, approvalBody(item));
    case "draft":
      return blocks(`**${bot} wrote a draft:** ${escaped(item.title)} (${escaped(item.app)})`, draftBody(item));
    case "files":
      return blocks(
        `**${by(item.from)} shared files:**`,
        item.items.map(({ name, type, size }) => `- ${escaped(name)} (${escaped(size ? `${type}, ${size}` : type)})`).join("\n"),
      );
    case "images":
      return blocks(
        `**${by(item.from)} shared images:**`,
        item.items.map(({ name, pending }) => `- ${escaped(name)}${pending ? " (not ready yet)" : ""}`).join("\n"),
      );
    case "meeting":
      return blocks(`**${bot}:**`, escaped(item.text));
    default:
      return item satisfies never;
  }
}

export function safeName(name: string): string {
  const words = name.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? ["conversation"];
  const stem = [...words.join("-")].slice(0, MAX_NAME).join("");
  // encodeInto stops before a character that would exceed the UTF-8 filename budget.
  const { read } = new TextEncoder().encodeInto(stem, new Uint8Array(MAX_NAME_BYTES));
  return stem.slice(0, read).replace(/-$/, "");
}

/** The desktop app replaces a download of the same name without asking. */
export const fileTime = (now: Date): string => now.toLocaleString("sv-SE").replace(" ", "-").replaceAll(":", "");

export const CONVERSATION_FORMAT = "skydocked-conversation";
export const WORKSPACE_FORMAT = "skydocked-workspace";
export const EXPORT_VERSION = 1;

export type ExportFormat = "md" | "json";

export interface ExportFile {
  readonly name: string;
  readonly type: string;
  readonly text: string;
}

export function loadedItems({ conversations }: World, botId: string): readonly Item[] | null {
  const conversation = conversations[botId];
  if (conversation?.phase !== "ready" || gapIn(conversation) !== null) return null;
  return conversation.items.flatMap((item): readonly Item[] => (item.kind === "question" && item.card ? plainQuestions(item.card) : [item]));
}

type Conversation = { bot: Pick<Bot, "id" | "name">; items: readonly Item[] };

/** An imported copy adds a timestamp and four decimal Uint32s joined with hyphens. */
const copyOf = (conversation: Conversation, exportedAt: string) => ({
  ...conversation, exportedAt, importedAt: exportedAt, id: "4294967295-4294967295-4294967295-4294967295",
});

export function exportConversation(world: World, botId: string, format: ExportFormat, now = new Date(), maxMb = WEB_COPIES_MB): TransferFile | null {
  const bot = world.bots.find(({ id }) => id === botId);
  const items = loadedItems(world, botId);
  if (!bot || !items) return null;
  const { id, name } = bot;
  const fileName = `skydocked-${safeName(name)}.${format}`;
  if (format === "json") {
    const exportedAt = now.toISOString();
    const author = { id, name };
    return planTransfer(items, (part) => {
      const saved = { format: CONVERSATION_FORMAT, version: EXPORT_VERSION, exportedAt, bot: author, items: part };
      return { name: fileName, type: "application/json", text: `${JSON.stringify(saved, null, 2)}\n` };
    }, { maxMb, count: Infinity, noun: "items", copies: (part) => [copyOf({ bot: author, items: part }, exportedAt)] });
  }
  const nameOf = (author: string) => world.bots.find((other) => other.id === author)?.name;
  const dateLabel = createDateLabel();
  const parts = [`# ${escaped(name)}`, ...items.map((item) => itemMarkdown(item, name, nameOf, dateLabel))];
  return { name: fileName, type: "text/markdown", text: `${parts.join("\n\n")}\n` };
}

export function exportWorkspace(world: World, now = new Date(), maxMb = WEB_COPIES_MB): TransferFile | null {
  const conversations: Conversation[] = [];
  for (const { id, name } of world.bots) {
    const items = loadedItems(world, id);
    if (!items) return null;
    conversations.push({ bot: { id, name }, items });
  }
  if (!conversations.length) return null;
  const exportedAt = now.toISOString();
  return planTransfer(conversations, (part) => {
    const saved = { format: WORKSPACE_FORMAT, version: EXPORT_VERSION, exportedAt, conversations: part };
    return {
      name: `skydocked-backup-${fileTime(now)}.json`,
      type: "application/json",
      text: `${JSON.stringify(saved, null, 2)}\n`,
    };
  }, {
    maxMb, count: MAX_IMPORT_CONVERSATIONS, noun: "conversations",
    splitOne: ({ bot, items }) => {
      const at = Math.ceil(items.length / 2);
      return items.length > 1 ? [{ bot, items: items.slice(0, at) }, { bot, items: items.slice(at) }] : null;
    },
    copies: (part) => part.filter(({ items }) => items.length).map((entry) => copyOf(entry, exportedAt)),
  });
}
