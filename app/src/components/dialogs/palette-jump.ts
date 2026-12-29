import { plainText } from "../../core/text";
import type { Bot, Item, World } from "../../core/types";
import type { FoundMessages } from "../../native/bridge";
import { scroller } from "../chat/scrolling";

export const MESSAGE_LIMIT = 20;
const LEAD = 24;
const SNIPPET = 90;

interface Found {
  readonly bot: Bot;
  readonly item: Item;
  readonly text: string;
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
      if (!match.test(text)) continue;
      total++;
      if (shown.length < MESSAGE_LIMIT) shown.push({ bot, item, text });
    }
  }
  return { shown, total };
}

/* Every second part is a match, because `split` keeps what the group in `literal` caught. */
export function snippet(text: string, query: string): readonly string[] {
  const match = literal(query);
  const at = Math.max(0, text.search(match) - LEAD);
  return ((at ? "…" : "") + text.slice(at, at + query.length + SNIPPET)).split(match);
}

const withoutMarkdown = (part: string) => oneLine(part.replace(/```\w*\n?|[*_`#>|]/g, ""));

/* `addEvents` in native/events.ts names a message after the number of its event. */
export const foundInAgentd = ({ hits }: FoundMessages, bots: readonly Bot[]) =>
  hits.flatMap(({ botId, seq, snippet }) => {
    const bot = bots.find(({ id }) => id === botId);
    return bot ? [{ bot, itemId: `t${seq}`, parts: snippet.map(withoutMarkdown) }] : [];
  });

const COVERED = { top: 120, bottom: 130 };
const HIGHLIGHT_MS = 2000;

let endHighlight = () => {};

export function jumpToMessage(itemId: string) {
  const el = scroller();
  const message = el?.querySelector<HTMLElement>(`[data-id="${CSS.escape(itemId)}"]`);
  if (!el || !message) return null;
  const box = message.getBoundingClientRect();
  const spare = el.clientHeight - COVERED.top - COVERED.bottom - box.height;
  el.scrollBy({ top: box.top - COVERED.top - Math.max(0, spare / 2), behavior: "instant" });
  // The browser reports a scroll only at the next frame. A chat that resizes before then would go back to its end.
  el.dispatchEvent(new Event("scroll"));

  endHighlight();
  message.dataset.jumped = "";
  const timer = setTimeout(() => endHighlight(), HIGHLIGHT_MS);
  endHighlight = () => {
    clearTimeout(timer);
    delete message.dataset.jumped;
  };
  return message;
}
