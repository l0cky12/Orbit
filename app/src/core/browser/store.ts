import { createStore } from "../../lib/store";
import type { BrowserAction, BrowserRequest, BrowserService, BrowserView } from "./types";

interface LiveBrowser {
  readonly view: BrowserView;
  readonly loading: boolean;
  readonly trouble: string | null;
}

const WAITING: LiveBrowser = { view: { kind: "waiting" }, loading: false, trouble: null };
/** The longest text and the longest distance that agentd takes in one action. */
export const ACTION_LIMIT = 10_000;

const isShort = (distance: number) => Math.abs(distance) <= ACTION_LIMIT;

/** A wheel and a fast typist send more than a page can answer one by one. */
function merged(first: BrowserAction, second: BrowserAction): BrowserAction | null {
  if (first.kind === "text" && second.kind === "text") {
    const text = first.text + second.text;
    return text.length <= ACTION_LIMIT ? { kind: "text", text } : null;
  }
  if (first.kind === "scroll" && second.kind === "scroll") {
    const deltaX = first.deltaX + second.deltaX;
    const deltaY = first.deltaY + second.deltaY;
    return isShort(deltaX) && isShort(deltaY) ? { ...second, deltaX, deltaY } : null;
  }
  return null;
}

const LOADS: readonly BrowserAction["kind"][] = ["open", "back", "forward", "reload"];

export function createBrowser(service: BrowserService, troubleOf: (error: unknown) => string) {
  const store = createStore<LiveBrowser>(WAITING);
  let watched: { readonly botId: string } | null = null;
  /* The shell can overtake one request with the next, so each one waits for the one before it. */
  let following = Promise.resolve();
  let queue: BrowserRequest[] = [];
  let isSending = false;

  function follow(target: typeof watched) {
    watched = target;
    store.set(WAITING);
    const onView = (view: BrowserView) => {
      if (target && watched === target) store.set({ view });
    };
    following = following.then(() => service.followBrowser(target?.botId ?? null, onView)).catch((error: unknown) => {
      if (watched === target) store.set({ trouble: troubleOf(error) });
    });
  }

  async function send() {
    if (isSending) return;
    isSending = true;
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { botId, action } = next;
      const show = (state: Partial<LiveBrowser>) => {
        if (watched?.botId === botId) store.set(state);
      };
      show({ loading: LOADS.includes(action.kind), trouble: null });
      try {
        await service.actInBrowser(next);
        show({ loading: false });
      } catch (error) {
        /* What follows was meant for a page that this action did not lead to. */
        queue = queue.filter((request) => request.botId !== botId);
        show({ loading: false, trouble: troubleOf(error) });
      }
    }
    isSending = false;
  }

  function act(action: BrowserAction, seen?: string) {
    const { view } = store.get();
    if (!watched || (view.kind !== "page" && !(view.kind === "closed" && action.kind === "open"))) return;
    const request = { botId: watched.botId, page: view.kind === "page" ? seen ?? view.page : null, action };
    const last = queue.at(-1);
    const both = last?.botId === request.botId && last.page === request.page ? merged(last.action, action) : null;
    if (both) queue[queue.length - 1] = { ...request, action: both };
    else queue.push(request);
    void send();
  }

  return {
    get: store.get,
    subscribe: store.subscribe,
    watch(botId: string) {
      const target = { botId };
      follow(target);
      return () => {
        if (watched === target) follow(null);
      };
    },
    /** `seen` is the page whose picture is on the screen, when that can be older than the newest view. */
    act,
    open(typed: string) {
      const text = typed.trim();
      const url = /^https?:\/\//i.test(text) ? text : `https://${text}`;
      if (URL.canParse(url)) act({ kind: "open", url });
      else store.set({ trouble: "That is not a web address." });
    },
  };
}
