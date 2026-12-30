import { params } from "../ui/params";
import type { DocumentStorage, StorageTrouble } from "../lib/storage";
import { shell } from "./bridge";

export const isMainWindow = params.quick === null;

interface ShellStorage extends DocumentStorage {
  refresh(): Promise<void>;
  /** Whether the last write of this document reached the disk. */
  settled(key: string): Promise<boolean>;
}

export async function openShellStorage(onTrouble: (problem: StorageTrouble) => void): Promise<ShellStorage> {
  const read = () => shell.loadDocuments().then((saved) => {
    const entries = Object.entries(saved);
    for (const [key, value] of entries) {
      if (value && typeof value !== "string") {
        console.warn(`Skydocked cannot read ${key}. Changes to this document are blocked.`, value.error);
        onTrouble("unreadable");
      }
    }
    return new Map(entries);
  }, () => null);
  let texts = await read();
  let queue = Promise.resolve(true);
  const writes = new Map<string, Promise<boolean>>();
  const later = (key: string, write: () => Promise<void>) => {
    if (!isMainWindow) return;
    queue = queue.then(write).then(() => true, () => {
      onTrouble("unsaved");
      return false;
    });
    writes.set(key, queue);
  };
  const loaded = (key: string) => {
    if (!texts) throw new Error("Skydocked could not read its saved data");
    const value = texts.get(key);
    if (value && typeof value !== "string") throw new Error(`Cannot read ${key}: ${value.error}`);
    return texts;
  };
  return {
    getItem(key) {
      const value = loaded(key).get(key);
      return typeof value === "string" ? value : null;
    },
    setItem(key, text) {
      loaded(key).set(key, text);
      later(key, () => shell.saveDocument(key, text));
    },
    removeItem(key) {
      loaded(key).delete(key);
      later(key, () => shell.removeDocument(key));
    },
    async refresh() {
      texts = (await read()) ?? texts;
    },
    settled: async (key) => writes.get(key) ?? false,
  };
}
