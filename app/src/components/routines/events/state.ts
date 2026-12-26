import { useCallback, useEffect, useRef, useState } from "react";
import type { EventLog, EventRoutine } from "../../../core/triggers/types";
import { troubleOf } from "../../../native/bridge";
import { triggers } from "./client";

const REFRESH_MS = 5_000;

interface Shown {
  readonly log: EventLog | null;
  readonly trouble: string | null;
}

/** Reads the log now and every 5 seconds while the page is open. Only the newest answer is shown, so a slow one cannot undo a newer one. */
export function useEventLog(routine: EventRoutine): Shown & { readonly refresh: () => void } {
  const [shown, setShown] = useState<Shown>({ log: null, trouble: null });
  const latest = useRef(routine);
  const asked = useRef(0);
  useEffect(() => {
    latest.current = routine;
  });
  const refresh = useCallback(() => {
    const attempt = ++asked.current;
    triggers.log(latest.current).then(
      (log) => {
        if (attempt === asked.current) setShown({ log, trouble: null });
      },
      (error: unknown) => {
        if (attempt === asked.current) setShown((before) => ({ ...before, trouble: troubleOf(error) }));
      },
    );
  }, []);
  useEffect(() => {
    refresh();
    const polls = window.setInterval(refresh, REFRESH_MS);
    return () => {
      clearInterval(polls);
      asked.current++;
    };
  }, [refresh, routine.id]);
  return { ...shown, refresh };
}
