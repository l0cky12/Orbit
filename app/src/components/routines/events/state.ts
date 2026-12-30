import { useCallback, useEffect, useRef, useState } from "react";
import type { EventLog, EventRoutine } from "../../../core/triggers/types";
import { troubleOf } from "../../../native/bridge";
import { triggers } from "./client";

const REFRESH_MS = 5_000;

interface Shown {
  readonly log: EventLog | null;
  readonly trouble: string | null;
}

const empty: Shown = { log: null, trouble: null };

/** Wait for each read before starting the next. Several manual refreshes need only one follow-up. */
export function watchEventLog(routine: () => EventRoutine, show: (value: Shown) => void) {
  let log: EventLog | null = null;
  let stopped = false;
  let reading = false;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = async () => {
    if (stopped) return;
    if (reading) { again = true; return; }
    clearTimeout(timer);
    reading = true;
    try {
      log = await triggers.log(routine());
      if (!stopped) show({ log, trouble: null });
    } catch (error) {
      if (!stopped) show({ log, trouble: troubleOf(error) });
    } finally {
      reading = false;
      if (!stopped) {
        if (again) { again = false; void refresh(); }
        else timer = setTimeout(refresh, REFRESH_MS);
      }
    }
  };
  void refresh();
  return { refresh, stop: () => { stopped = true; clearTimeout(timer); } };
}

export function useEventLog(routine: EventRoutine): Shown & { readonly refresh: () => void } {
  const [shown, setShown] = useState<Shown & { id: string }>();
  const latest = useRef(routine);
  const watch = useRef<ReturnType<typeof watchEventLog> | null>(null);
  useEffect(() => {
    latest.current = routine;
  });
  useEffect(() => {
    watch.current = watchEventLog(() => latest.current, value => setShown({ ...value, id: routine.id }));
    return watch.current.stop;
  }, [routine.id]);
  const refresh = useCallback(() => { void watch.current?.refresh(); }, []);
  return { ...(shown?.id === routine.id ? shown : empty), refresh };
}
