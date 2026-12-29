import { useEffect } from "react";
import { createStore, useStore } from "../lib/store";
import { troubleOf } from "../native/bridge";

/** Multiple views may poll one store. Explicit changes still refresh independently of any poll in flight. */
export function coalescePoll(refresh: () => Promise<void>) {
  let pending: Promise<void> | null = null;
  return () => {
    pending ??= refresh().finally(() => {
      pending = null;
    });
  };
}

interface Shown<T> {
  readonly value: T | null;
  readonly trouble: string | null;
}

/** A value that agentd holds. A page shows the last one that arrived, and asks again while it is open. */
export function createPolled<T>(load: () => Promise<T>, pauseFor: (value: T | null) => number) {
  const shown = createStore<Shown<T>>({ value: null, trouble: null });
  let newest = Promise.resolve();

  /** Only the newest answer is shown, so a slow poll cannot undo a change on the page. An older call waits for it. */
  function refresh(): Promise<void> {
    const mine: Promise<void> = load()
      .then(
        (value) => ({ value, trouble: null }),
        (error: unknown) => ({ trouble: troubleOf(error) }),
      )
      .then((answer) => (mine === newest ? shown.set(answer) : newest));
    newest = mine;
    return mine;
  }

  function usePolling(): void {
    const pause = useStore(shown, ({ value }) => pauseFor(value));
    useEffect(() => {
      let timer = 0;
      let watching = true;
      const poll = async () => {
        await refresh();
        if (watching) timer = window.setTimeout(poll, pause);
      };
      void poll();
      return () => {
        watching = false;
        clearTimeout(timer);
      };
    }, [pause]);
  }

  return {
    refresh,
    usePolling,
    get: () => shown.get().value,
    show: (value: T) => shown.set({ value }),
    useValue: <Part>(pick: (value: T | null) => Part) => useStore(shown, ({ value }) => pick(value)),
    useTrouble: () => useStore(shown, ({ trouble }) => trouble),
  };
}
