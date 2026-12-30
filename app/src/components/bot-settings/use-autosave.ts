import { useEffect, useRef } from "react";

const PAUSE_MS = 500;

/**
 * Saves text when the typing pauses, when the field loses the focus and when the page or the app closes.
 * `adopt` gets a text that was saved elsewhere, such as in chat, unless an edit here still waits.
 */
export function useAutosave(saved: string, save: (text: string) => void, adopt: (text: string) => void) {
  const known = useRef(saved);
  const waiting = useRef<string | null>(null);
  const timer = useRef(0);
  const latest = useRef({ save, adopt });
  useEffect(() => {
    latest.current = { save, adopt };
  });
  useEffect(() => {
    if (saved === known.current) return;
    known.current = saved;
    if (waiting.current === null) latest.current.adopt(saved);
  }, [saved]);

  const flush = () => {
    clearTimeout(timer.current);
    const text = waiting.current;
    waiting.current = null;
    if (text === null || text === known.current) return;
    known.current = text;
    latest.current.save(text);
  };
  const queue = (text: string) => {
    waiting.current = text;
    clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, PAUSE_MS);
  };
  const last = useRef(flush);
  useEffect(() => {
    last.current = flush;
  });
  useEffect(() => {
    const leave = () => last.current();
    addEventListener("pagehide", leave);
    return () => {
      removeEventListener("pagehide", leave);
      leave();
    };
  }, []);
  return { queue, flush };
}
