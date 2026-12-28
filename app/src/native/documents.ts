import { params } from "../ui/params";
import type { DocumentStorage } from "../lib/storage";
import { shell } from "./bridge";

export const isMainWindow = params.quick === null;

interface ShellStorage extends DocumentStorage {
  refresh(): Promise<void>;
  /** Whether the last write of this document reached the disk. */
  settled(key: string): Promise<boolean>;
}

export async function openShellStorage(onLost: () => void): Promise<ShellStorage> {
  const read = () => shell.loadDocuments().then((saved) => new Map(Object.entries(saved)), () => null);
  let texts = await read();
  let queue = Promise.resolve(true);
  const writes = new Map<string, Promise<boolean>>();
  const later = (key: string, write: () => Promise<void>) => {
    if (!isMainWindow) return;
    queue = queue.then(write).then(() => true, () => {
      onLost();
      return false;
    });
    writes.set(key, queue);
  };
  const loaded = () => {
    if (!texts) throw new Error("Skydocked could not read its saved data");
    return texts;
  };
  return {
    getItem: (key) => loaded().get(key) ?? null,
    setItem(key, text) {
      loaded().set(key, text);
      later(key, () => shell.saveDocument(key, text));
    },
    removeItem(key) {
      loaded().delete(key);
      later(key, () => shell.removeDocument(key));
    },
    async refresh() {
      texts = (await read()) ?? texts;
    },
    settled: async (key) => writes.get(key) ?? false,
  };
}
