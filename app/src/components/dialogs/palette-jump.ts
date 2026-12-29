import type { Bot, Item, World } from "../../core/types";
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
      const text = oneLine(item.md);
      const index = text.search(match);
      if (index < 0) continue;
      total++;
      if (shown.length < MESSAGE_LIMIT) {
        const at = Math.max(0, index - LEAD);
        const excerpt = (at ? "…" : "") + text.slice(at, at + query.length + SNIPPET);
        /* The capture group keeps every match as an odd-numbered part. */
        shown.push({ bot, item, parts: excerpt.split(match) });
      }
    }
  }
  return { shown, total };
}

/* `addEvents` in native/events.ts names a message after the number of its event. */
export const foundInAgentd = ({ hits }: FoundMessages, bots: readonly Bot[]) =>
  hits.flatMap(({ botId, seq, snippet }) => {
    const bot = bots.find(({ id }) => id === botId);
    return bot ? [{ bot, itemId: `t${seq}`, parts: snippet }] : [];
  });

const COVERED = { top: 120, bottom: 130 };
const HIGHLIGHT_MS = 2000;

let endHighlight: (() => void) | undefined;

export function jumpToMessage(itemId: string) {
  const el = scroller();
  const id = CSS.escape(itemId);
  const message = el?.querySelector<HTMLElement>(`[data-id="${id}"], [data-started-id="${id}"]`);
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
