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

const oneLine = (text: string) => text.replace(/\s+/g, " ");
const literal = (query: string) => new RegExp(`(${oneLine(query).replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")})`, "iu");

export function findMessages(query: string, { bots, conversations }: Pick<World, "bots" | "conversations">) {
  const match = literal(query);
  const found = bots.flatMap((bot) => {
    const conversation = conversations[bot.id];
    if (conversation?.phase !== "ready") return [];
    return conversation.items
      .filter((item) => item.kind === "text")
      .map((item): Found => ({ bot, item, text: oneLine(plainText(item)) }))
      .filter(({ text }) => match.test(text));
  });
  return { shown: found.slice(0, MESSAGE_LIMIT), total: found.length };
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

  endHighlight();
  message.dataset.jumped = "";
  const timer = setTimeout(() => endHighlight(), HIGHLIGHT_MS);
  endHighlight = () => {
    clearTimeout(timer);
    delete message.dataset.jumped;
  };
  return message;
}
