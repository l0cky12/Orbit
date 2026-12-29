import { useEffect } from "react";
import type { CloudAction, CloudView } from "../../core/cloud/types";
import { createStore, useStore } from "../../lib/store";
import { troubleOf } from "../../native/bridge";
import { client } from "./client";
import { isChanging, RESERVED } from "./words";

const BUSY_POLL_MS = 2_000;
const IDLE_POLL_MS = 15_000;

interface Shown {
  readonly view: CloudView | null;
  /** Why the last action failed. It stays until the next action. */
  readonly trouble: string | null;
  /** Why the last poll failed. */
  readonly away: string | null;
  readonly busy: CloudAction["kind"] | null;
}
const shown = createStore<Shown>({ view: null, trouble: null, away: null, busy: null });

let actions = 0;

export async function refresh(): Promise<void> {
  const before = actions;
  const answer = await client.view().then(
    (view) => ({ view, away: null }),
    (error: unknown) => ({ away: troubleOf(error) }),
  );
  if (before === actions) shown.set(answer);
}

/** The box that Skydocked Home runs on stays out of reach of Open and Delete, whatever asks. */
function isReserved(action: CloudAction): boolean {
  const { view } = shown.get();
  return (action.kind === "open_box" || action.kind === "delete_box") && view?.state === "signed_in"
    && view.account.boxes.some(({ id, isHome }) => id === action.id && isHome === true);
}

export async function act(action: CloudAction): Promise<void> {
  if (shown.get().busy) return shown.set({ trouble: "Another cloud action was in progress. Please try again." });
  if (isReserved(action)) return shown.set({ trouble: RESERVED });
  actions++;
  shown.set({ busy: action.kind, trouble: null });
  try {
    shown.set({ view: await client.act(action) });
  } catch (error) {
    shown.set({ trouble: troubleOf(error) });
  } finally {
    actions++;
    shown.set({ busy: null });
  }
}

const pauseFor = ({ view }: Shown) => (view?.state === "signed_in" && view.account.boxes.some(isChanging) ? BUSY_POLL_MS : IDLE_POLL_MS);

export function useCloud(): Shown {
  const pause = useStore(shown, pauseFor);
  useEffect(() => {
    let timer = 0;
    let watching = true;
    const poll = async () => {
      clearTimeout(timer);
      await refresh();
      clearTimeout(timer);
      if (watching) timer = window.setTimeout(poll, pause);
    };
    void poll();
    const comeBack = () => void poll();
    addEventListener("focus", comeBack);
    return () => {
      watching = false;
      clearTimeout(timer);
      removeEventListener("focus", comeBack);
    };
  }, [pause]);
  return useStore(shown, (state) => state);
}
