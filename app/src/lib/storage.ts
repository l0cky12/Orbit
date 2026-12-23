import { number, object, type Parse } from "./parse";

export type StorageTrouble = "unreadable" | "unsaved";

export interface SavedDocument<T> {
  /** The saved value, or null when there is none that this version can read. */
  read(): T | null;
  /** Saves shortly after the last call, and at once when the page goes away. */
  write(value: T): void;
}

export const nowhere: SavedDocument<never> = { read: () => null, write() {} };

const SETTLE_MS = 250;

export function openDocument<T>({ key, version, parse, onTrouble }: {
  key: string;
  version: number;
  parse: Parse<T>;
  onTrouble: (trouble: StorageTrouble) => void;
}): SavedDocument<T> {
  const envelope = object<{ version: number; value: unknown }>({ version: number, value: (input) => input }, {});
  let waiting: { value: T } | null = null;
  let timer = 0;
  let failed = false;

  const store = (name: string, content: string) => {
    try {
      localStorage.setItem(name, content);
      failed = false;
    } catch {
      if (!failed) onTrouble("unsaved");
      failed = true;
    }
  };
  const flush = () => {
    clearTimeout(timer);
    if (waiting) store(key, JSON.stringify({ version, value: waiting.value }));
    waiting = null;
  };
  addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });

  return {
    read() {
      let raw: string | null;
      try {
        raw = localStorage.getItem(key);
      } catch {
        return null;
      }
      if (raw === null) return null;
      try {
        const saved = envelope(JSON.parse(raw), key);
        if (saved.version !== version) throw new Error(`${key} has version ${saved.version}, not ${version}`);
        return parse(saved.value, key);
      } catch (error) {
        console.warn("Orbit kept unreadable saved data aside.", error);
        store(`${key}.unreadable`, raw);
        onTrouble("unreadable");
        return null;
      }
    },
    write(value) {
      waiting = { value };
      clearTimeout(timer);
      timer = setTimeout(flush, SETTLE_MS);
    },
  };
}
