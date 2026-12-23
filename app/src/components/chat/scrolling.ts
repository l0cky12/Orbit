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
  /** Changes whenever the dock takes another height. */
  dock: string;
}

const isOpen = (item: Item | undefined) => item !== undefined && "expanded" in item && item.expanded === true;

/** Opening or closing a fold leaves its heading under the pointer, so it must not move the page. */
const folded = (before: readonly Item[], now: readonly Item[]) =>
  before !== now && before.length === now.length && now.every((item, i) => item === before[i] || isOpen(item) !== isOpen(before[i]));

/** Keeps the end in view while the reader is there, and leaves the page alone when they have scrolled up. */
export function useScrolling({ botId, items, ready, status, dock }: Shown) {
  const pinned = useRef(true);
  const last = useRef<Shown>(null);

  useLayoutEffect(() => {
    const el = scroller();
    if (!el) return;
    const before = last.current;
    last.current = { botId, items, ready, status, dock };
    if (before?.botId !== botId || before.ready !== ready) {
      pinned.current = true;
      return toEnd(el, "instant");
    }
    const known = new Set(before.items.map(({ id }) => id));
    const added = items.some(({ id }) => !known.has(id));
    const newest = items.at(-1);
    const mine = newest !== undefined && "from" in newest && newest.from === "user";
    if (folded(before.items, items)) return;
    /* A new status moves the end too, so the page lands there at once and buttons in the new message hold still. */
    if (pinned.current && (!added || before.status !== status)) toEnd(el, "instant");
    else if (added && (pinned.current || mine)) toEnd(el, "smooth");
  }, [botId, items, ready, status, dock]);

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
    return () => {
      el.removeEventListener("scroll", onScroll);
      resized.disconnect();
    };
  }, []);
}
