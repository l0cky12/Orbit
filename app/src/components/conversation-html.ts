import {
  approvalStatus, createDateLabel, DRAFT_OUTCOMES, fileTime, loadedItems, progress, QUESTION_OUTCOMES, safeName, type ExportFile,
} from "../core/export";
import type { Item, Sender, Step, TimeItem, World } from "../core/types";
import { escapeHtml } from "../lib/html";
import transcriptStyles from "./transcript.css?inline";
import pageStyles from "./transcript-page.css?inline";
import { markdown } from "./markdown";

const when = (value: unknown, html: string) => (value ? html : "");
const paragraph = (text: string | undefined, className?: string) =>
  when(text, `<p${className ? ` class="${className}"` : ""}>${escapeHtml(text ?? "")}</p>`);
const list = (entries: readonly string[]) => when(entries.length, `<ul>${entries.map((entry) => `<li>${entry}</li>`).join("")}</ul>`);
const pre = (text: string) => `<pre>${escapeHtml(text)}</pre>`;
const box = (checked: boolean) => `<span role="img" aria-label="${checked ? "Done" : "Not done"}">${checked ? "☑" : "☐"}</span> `;

function stepHtml({ label, detail, done = false }: Step): string {
  if (!label.includes("\n")) return box(done) + escapeHtml(detail ? `${label}: ${detail}` : label);
  return `${box(done)}${escapeHtml(detail ?? "Output")}${pre(label)}`;
}

const entry = (from: Sender, heading: string, ...body: readonly string[]) =>
  `<article class="transcript-entry" data-from="${from}"><h3>${escapeHtml(heading)}</h3>${body.join("")}</article>`;

function itemHtml(
  item: Item,
  botName: string,
  nameOf: (botId: string) => string,
  dateLabel: (item: TimeItem) => string,
): string {
  const by = (from: Sender) => (from === "user" ? "You" : botName);
  switch (item.kind) {
    case "time":
      return paragraph(dateLabel(item), "transcript-aside");
    case "note":
      return paragraph(item.label, "transcript-aside");
    case "event":
      return paragraph([item.lead, item.detail].filter(Boolean).join(": "), "transcript-aside");
    case "text":
      return entry(
        item.from,
        item.author ? nameOf(item.author) : by(item.from),
        when(item.replyTo, `<blockquote>${escapeHtml(item.replyTo ?? "")}</blockquote>`),
        markdown(item.md, { controls: false }),
        paragraph(item.reaction && `Reaction: ${item.reaction}`, "transcript-status"),
      );
    case "question": {
      const answer = new Set(item.answer);
      return entry(
        "bot",
        `${botName} asked: ${item.title}`,
        paragraph(item.subtitle),
        list([
          ...item.options.map((option, i) => box(answer.has(i)) + escapeHtml(option)),
          ...(item.otherText?.trim() ? [box(true) + escapeHtml(`Something else: ${item.otherText}`)] : []),
        ]),
        paragraph(QUESTION_OUTCOMES[item.state], "transcript-status"),
      );
    }
    case "tool":
      return entry("bot", `${botName} used a tool: ${item.title} (${progress(item)})`, list(item.steps.map(stepHtml)));
    case "approval":
      return entry(
        "bot",
        `${botName} asked for approval: ${item.title} (${item.app})`,
        paragraph(item.body),
        when(item.detail, pre(item.detail ?? "")),
        paragraph(approvalStatus(item), "transcript-status"),
      );
    case "draft":
      return entry(
        "bot",
        `${botName} wrote a draft: ${item.title} (${item.app})`,
        paragraph(item.leadValue && [item.lead, item.leadValue].filter(Boolean).join(": ")),
        pre(item.body),
        paragraph(DRAFT_OUTCOMES[item.state], "transcript-status"),
      );
    case "files":
      return entry(
        item.from,
        `${by(item.from)} shared files`,
        list(item.items.map(({ name, type, size }) => escapeHtml(`${name} (${size ? `${type}, ${size}` : type})`))),
      );
    case "images":
      return entry(
        item.from,
        `${by(item.from)} shared images`,
        list(item.items.map(({ name, pending }) => escapeHtml(pending ? `${name} (not ready yet)` : name))),
      );
    case "meeting":
      return entry("bot", botName, paragraph(item.text));
    default:
      return item satisfies never;
  }
}

export const conversationHtml = (items: readonly Item[], botName: string, nameOf: (botId: string) => string): string => {
  const dateLabel = createDateLabel();
  return items.map((item) => itemHtml(item, botName, nameOf, dateLabel)).join("\n");
};

const POLICY = ["default-src 'none'", "style-src 'unsafe-inline'", "base-uri 'none'", "form-action 'none'"].join("; ");

export function exportHtml(world: World, botId: string, now = new Date()): ExportFile | null {
  const bot = world.bots.find(({ id }) => id === botId);
  const items = loadedItems(world, botId);
  if (!bot || !items) return null;
  const nameOf = (author: string) => world.bots.find(({ id }) => id === author)?.name ?? "Deleted Bot";
  const name = escapeHtml(bot.name);
  const exported = now.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  return {
    name: `skydocked-${safeName(bot.name)}-${fileTime(now)}.html`,
    // The app window may open a blob: page with the app's own rights, so this file must not be typed as HTML.
    type: "application/octet-stream",
    text: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${POLICY}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name} · Skydocked conversation</title>
<style>${pageStyles}${transcriptStyles}</style>
</head>
<body>
<header><h1>${name}</h1><p>Exported from Skydocked on ${exported}</p></header>
<main class="transcript">
${conversationHtml(items, bot.name, nameOf)}
</main>
</body>
</html>
`,
  };
}
