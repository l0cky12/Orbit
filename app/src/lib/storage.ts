import { number, object, type Parse } from "./parse";

export type StorageTrouble = "unreadable" | "unsaved";

export interface SavedDocument<T> {
  read(): T | null;
  write(value: T): boolean;
}

export type DocumentStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const nowhere: SavedDocument<never> = { read: () => null, write: () => true };

export function openDocument<T>({ storage, key, version, parse, onTrouble }: {
  /** A function, because a browser that blocks storage throws on the first mention of `localStorage`. */
  storage: () => DocumentStorage;
  key: string;
  version: number;
  parse: Parse<T>;
  onTrouble: (trouble: StorageTrouble) => void;
}): SavedDocument<T> {
  const envelope = object<{ version: number; value: unknown }>({ version: number, value: (input) => input }, {});

  const store = (name: string, content: string): boolean => {
    try {
      storage().setItem(name, content);
      return true;
    } catch {
      onTrouble("unsaved");
      return false;
    }
  };

  const freeCopyName = () => {
    let name = `${key}.unreadable`;
    for (let n = 2; storage().getItem(name) !== null; n++) name = `${key}.unreadable-${n}`;
    return name;
  };

  let originalKept = false;

  return {
    read() {
      let raw: string | null;
      try {
        raw = storage().getItem(key);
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
        if (store(freeCopyName(), raw)) {
          storage().removeItem(key);
          onTrouble("unreadable");
        } else {
          originalKept = true;
        }
        return null;
      }
    },
    write: (value) => !originalKept && store(key, JSON.stringify({ version, value })),
  };
}
