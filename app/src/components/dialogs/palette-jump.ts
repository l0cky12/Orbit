import { plainMarkdown, plainText } from "../../core/text";
import type { Bot, Conversation, Item, World } from "../../core/types";
import type { FoundMessages } from "../../native/bridge";
import { jumpBy, scroller } from "../chat/scrolling";

export const MESSAGE_LIMIT = 20;
const LEAD = 24;
const SNIPPET = 90;

interface Found {
  readonly bot: Bot;
  readonly item: Item;
  readonly parts: readonly string[];
}

const oneLine = (text: string) => /[^\S ]| {2}/.test(text) ? text.replace(/\s+/g, " ") : text;
const literal = (query: string) => new RegExp(`(${oneLine(query).replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")})`, "iu");

export function findMessages(query: string, { bots, conversations }: Pick<World, "bots" | "conversations">) {
  const match = literal(query);
  const shown: Found[] = [];
  let total = 0;
  for (const bot of bots) {
    const conversation = conversations[bot.id];
    if (conversation?.phase !== "ready") continue;
    for (const item of conversation.items) {
      if (item.kind !== "text") continue;
      const text = oneLine(plainText(item));
      const index = text.search(match);
      if (index < 0) continue;
      total++;
      if (shown.length < MESSAGE_LIMIT) {
        let start = Math.max(0, index - LEAD);
        let end = start + query.length + SNIPPET;
        // Expand either edge that falls between the two UTF-16 units of a character.
        if ((text.codePointAt(start - 1) ?? 0) > 0xffff) start--;
        if ((text.codePointAt(end - 1) ?? 0) > 0xffff) end++;
        const excerpt = (start ? "…" : "") + text.slice(start, end);
        /* The capture group keeps every match as an odd-numbered part. */
        shown.push({ bot, item, parts: excerpt.split(match) });
      }
    }
  }
  return { shown, total };
}

function snippetParts(snippet: readonly string[]) {
  // Restore the FTS boundaries so Markdown can span a highlighted word.
  const mark = "\u0001";
  const parts = plainMarkdown(snippet.join(mark)).split(mark);
  // A match inside a fence's language label must stay visible.
  return (parts.length === snippet.length ? parts : snippet).map(oneLine);
}

export const searchTarget = (chat: Conversation | undefined, id: string) =>
  chat?.phase === "ready" ? chat.searchTargets?.get(id) ?? id : id;

export const foundInAgentd = ({ hits }: FoundMessages, bots: readonly Bot[]) =>
  hits.flatMap(({ botId, seq, snippet }) => {
    const bot = bots.find(({ id }) => id === botId);
    return bot ? [{ bot, itemId: `t${seq}`, parts: snippetParts(snippet) }] : [];
  });

const COVERED = { top: 120, bottom: 130 };
const HIGHLIGHT_MS = 2000;

let endHighlight: (() => void) | undefined;

export function jumpToMessage(itemId: string) {
  const el = scroller();
  const message = el?.querySelector<HTMLElement>(`[data-key="${CSS.escape(itemId)}"]`);
  if (!el || !message) return null;
  const box = message.getBoundingClientRect();
  const spare = el.clientHeight - COVERED.top - COVERED.bottom - box.height;
  jumpBy(el, box.top - COVERED.top - Math.max(0, spare / 2));

  endHighlight?.();
  message.dataset.jumped = "";
  const timer = setTimeout(() => endHighlight?.(), HIGHLIGHT_MS);
  endHighlight = () => {
    clearTimeout(timer);
    delete message.dataset.jumped;
    endHighlight = undefined;
  };
  return message;
}
