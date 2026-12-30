import { number, object, type Parse } from "./parse";

export type StorageTrouble = "unreadable" | "unsaved";

export interface SavedDocument<T> {
  read(): T | null;
  write(value: T): boolean;
}

export type DocumentStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const nowhere = { read: () => null, write: () => true };

export function openDocument<T>({ storage, key, version, parse, onTrouble, serialize = (value, version) => JSON.stringify({ version, value }) }: {
  /** A function, because a browser that blocks storage throws on the first mention of `localStorage`. */
  storage: () => DocumentStorage;
  key: string;
  version: number;
  parse: Parse<T>;
  onTrouble: (trouble: StorageTrouble) => void;
  serialize?: (value: T, version: number) => string;
}) {
  const envelope = object<{ version: number; value: unknown }>({ version: number, value: (input) => input }, {});

  const store = (name: string | (() => string), content: string): boolean => {
    try {
      storage().setItem(typeof name === "string" ? name : name(), content);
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
  let lastSaved: string | undefined;

  function write(value: T, force: boolean) {
    if (originalKept) return false;
    const text = serialize(value, version);
    if (!force && text === lastSaved) return true;
    if (!store(key, text)) return false;
    if (!force || lastSaved !== undefined) lastSaved = text;
    return true;
  }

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
        console.warn("Skydocked found saved data that it cannot read.", error);
        if (store(freeCopyName, raw)) {
          storage().removeItem(key);
          onTrouble("unreadable");
        } else {
          originalKept = true;
        }
        return null;
      }
    },
    write: (value: T) => write(value, true),
    writeIfChanged: (value: T) => write(value, false),
    markCurrent(value: T) {
      lastSaved = serialize(value, version);
    },
  };
}
