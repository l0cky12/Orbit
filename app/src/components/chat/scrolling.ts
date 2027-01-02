import { useEffect, useLayoutEffect, useRef } from "react";
import type { Item, Status } from "../../core/types";
import { params } from "../../ui/params";
import { fitComposer } from "./fit-composer";

export const SCROLLER_ID = "chat-scroll";
const NEAR_END = 40;
/** A wheel or a key can move the chat for a moment after its event. */
const SCROLLS_FOR_MS = 500;
const USER_SCROLLS = ["wheel", "touchmove", "keydown"] as const;
const SCROLL_KEYS = new Set(["ArrowUp", "PageUp", "Home", " "]);

export const scroller = () => document.getElementById(SCROLLER_ID);

/* Returns nothing on purpose. Newer browsers give a promise from `scrollTo`, and React would call that as a cleanup. */
function toEnd(el: Element, behavior: ScrollBehavior) {
  void el.scrollTo({ top: el.scrollHeight, behavior: params.frozen ? "instant" : behavior });
}

export const isNearEnd = (el: Element) => el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END;

/** Whether the open chat follows its end. Only one chat is open at a time. */
let pinned = true;

/** Its scroll event comes a frame later. A chat that grows before that would go back to its end. */
export function jumpBy(el: Element, top: number) {
  el.scrollBy({ top, behavior: "instant" });
  pinned = isNearEnd(el);
}

/** Native anchoring would add the previous transcript's offset. Find in chat needs it back once the messages are laid out. */
function restore(el: HTMLElement, position: number) {
  el.style.overflowAnchor = "none";
  el.scrollTop = position;
  requestAnimationFrame(() => requestAnimationFrame(() => { el.style.overflowAnchor = ""; }));
}

interface Shown {
  botId: string;
  items: readonly Item[];
  ready: boolean;
  status: Status | undefined;
  dockKey: string;
  rememberPosition?: boolean;
}

const foldOf = (item: Item | undefined) => (item !== undefined && "expanded" in item ? item.expanded : undefined);

const onlyFoldsChanged = (before: readonly Item[], now: readonly Item[]) =>
  before !== now && before.length === now.length && now.every((item, i) => item === before[i] || foldOf(item) !== foldOf(before[i]));

export function useScrolling({ botId, items, ready, status, dockKey, rememberPosition = false }: Shown) {
  // A Bot switch replaces the transcript before layout effects run. Record the
  // reading position while its own messages are still on screen.
  const positions = useRef(new Map<string, number>());
  const last = useRef<Shown>(null);

  useLayoutEffect(() => {
    const el = scroller();
    if (!el) return;
    const before = last.current;
    last.current = { botId, items, ready, status, dockKey };
    if (before?.botId !== botId || before.ready !== ready) {
      const position = ready && rememberPosition ? positions.current.get(botId) : undefined;
      pinned = position === undefined;
      if (position === undefined) return toEnd(el, "instant");
      restore(el, position);
      return;
    }
    const known = new Set(before.items.map(({ id }) => id));
    const added = items.some(({ id }) => !known.has(id));
    const newest = items.at(-1);
    const mine = newest !== undefined && "from" in newest && newest.from === "user";
    if (onlyFoldsChanged(before.items, items)) return;
    const newStatus = before.status !== status;
    if (pinned && (!added || newStatus)) toEnd(el, "instant");
    else if (added && (pinned || mine)) {
      pinned = true;
      toEnd(el, "smooth");
    }
  }, [botId, items, ready, status, dockKey, rememberPosition]);

  useEffect(() => {
    const el = scroller();
    if (!el) return;
    let { scrollTop: top, scrollHeight: height } = el;
    let scrolledAt = -Infinity;
    const onUser = (event: Event) => {
      if (event.type !== "keydown" || SCROLL_KEYS.has((event as KeyboardEvent).key)) scrolledAt = performance.now();
    };
    const onScroll = () => {
      const isNear = isNearEnd(el);
      // On its way down to a new message the end is still far off. Only a scroll up leaves the end.
      // WebKit also moves a chat up when a card in it changes its height. The user did not do that.
      const isUser = el.scrollHeight === height || performance.now() - scrolledAt < SCROLLS_FOR_MS;
      if (isNear || (el.scrollTop < top && isUser)) pinned = isNear;
      const chat = last.current;
      if (rememberPosition && chat?.ready) {
        if (isNear) positions.current.delete(chat.botId);
        else if (!pinned) positions.current.set(chat.botId, el.scrollTop);
      }
      ({ scrollTop: top, scrollHeight: height } = el);
    };
    let frame: number | undefined;
    const resized = new ResizeObserver(() => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        fitComposer();
        // Find can start a smooth scroll before its first scroll event clears the pin.
        if (pinned && !CSS.highlights?.has("find-current")) toEnd(el, "instant");
      });
    });
    el.addEventListener("scroll", onScroll, { passive: true });
    for (const type of USER_SCROLLS) el.addEventListener(type, onUser, { passive: true });
    resized.observe(el);
    const messages = el.querySelector(".chat-column");
    if (messages) resized.observe(messages);
    return () => {
      el.removeEventListener("scroll", onScroll);
      for (const type of USER_SCROLLS) el.removeEventListener(type, onUser);
      resized.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [rememberPosition]);
}
