import { useEffect, useLayoutEffect, useRef } from "react";
import type { Item, Status } from "../../core/types";
import { params } from "../../ui/params";
import { fitComposer } from "./fit-composer";

export const SCROLLER_ID = "chat-scroll";
const NEAR_END = 40;

export const scroller = () => document.getElementById(SCROLLER_ID);

/* Returns nothing on purpose. Newer browsers give a promise from `scrollTo`, and React would call that as a cleanup. */
function toEnd(el: Element, behavior: ScrollBehavior) {
  void el.scrollTo({ top: el.scrollHeight, behavior: params.frozen ? "instant" : behavior });
}

interface Shown {
  botId: string;
  items: readonly Item[];
  ready: boolean;
  status: Status | undefined;
  dockKey: string;
}

const foldOf = (item: Item | undefined) => (item !== undefined && "expanded" in item ? item.expanded : undefined);

const onlyFoldsChanged = (before: readonly Item[], now: readonly Item[]) =>
  before !== now && before.length === now.length && now.every((item, i) => item === before[i] || foldOf(item) !== foldOf(before[i]));

export function useScrolling({ botId, items, ready, status, dockKey }: Shown) {
  const pinned = useRef(true);
  const last = useRef<Shown>(null);

  useLayoutEffect(() => {
    const el = scroller();
    if (!el) return;
    const before = last.current;
    last.current = { botId, items, ready, status, dockKey };
    if (before?.botId !== botId || before.ready !== ready) {
      pinned.current = true;
      return toEnd(el, "instant");
    }
    const known = new Set(before.items.map(({ id }) => id));
    const added = items.some(({ id }) => !known.has(id));
    const newest = items.at(-1);
    const mine = newest !== undefined && "from" in newest && newest.from === "user";
    if (onlyFoldsChanged(before.items, items)) return;
    const newStatus = before.status !== status;
    if (pinned.current && (!added || newStatus)) toEnd(el, "instant");
    else if (added && (pinned.current || mine)) toEnd(el, "smooth");
  }, [botId, items, ready, status, dockKey]);

  useEffect(() => {
    const el = scroller();
    if (!el) return;
    const onScroll = () => {
      pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END;
    };
    const resized = new ResizeObserver(() => {
      const atEnd = pinned.current;
      fitComposer();
      if (atEnd) toEnd(el, "instant");
    });
    el.addEventListener("scroll", onScroll, { passive: true });
    resized.observe(el);
    const messages = el.querySelector(".chat-column");
    if (messages) resized.observe(messages);
    return () => {
      el.removeEventListener("scroll", onScroll);
      resized.disconnect();
    };
  }, []);
}
