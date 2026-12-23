import { number, object, type Parse } from "./parse";

export type StorageTrouble = "unreadable" | "unsaved";

export interface SavedDocument<T> {
  read(): T | null;
  write(value: T): void;
}

export const nowhere: SavedDocument<never> = { read: () => null, write() {} };

export function openDocument<T>({ key, version, parse, onTrouble }: {
  key: string;
  version: number;
  parse: Parse<T>;
  onTrouble: (trouble: StorageTrouble) => void;
}): SavedDocument<T> {
  const envelope = object<{ version: number; value: unknown }>({ version: number, value: (input) => input }, {});

  const store = (name: string, content: string): boolean => {
    try {
      localStorage.setItem(name, content);
      return true;
    } catch {
      onTrouble("unsaved");
      return false;
    }
  };

  let originalKept = false;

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
        console.warn("Orbit found saved data that it cannot read.", error);
        if (store(`${key}.unreadable`, raw)) {
          localStorage.removeItem(key);
          onTrouble("unreadable");
        } else {
          originalKept = true;
        }
        return null;
      }
    },
    write(value) {
      if (!originalKept) store(key, JSON.stringify({ version, value }));
    },
  };
}
