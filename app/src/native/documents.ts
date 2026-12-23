import { params } from "../ui/params";
import type { DocumentStorage } from "../lib/storage";
import { shell } from "./bridge";

export const isMainWindow = params.quick === null;

interface ShellStorage extends DocumentStorage {
  refresh(): Promise<void>;
}

export async function openShellStorage(onLost: () => void): Promise<ShellStorage> {
  const read = () => shell.loadDocuments().then((saved) => new Map(Object.entries(saved)), () => null);
  let texts = await read();
  let queue = Promise.resolve();
  const later = (write: () => Promise<void>) => {
    if (isMainWindow) queue = queue.then(write).catch(onLost);
  };
  const loaded = () => {
    if (!texts) throw new Error("Orbit could not read its saved data");
    return texts;
  };
  return {
    getItem: (key) => loaded().get(key) ?? null,
    setItem(key, text) {
      loaded().set(key, text);
      later(() => shell.saveDocument(key, text));
    },
    removeItem(key) {
      loaded().delete(key);
      later(() => shell.removeDocument(key));
    },
    async refresh() {
      texts = (await read()) ?? texts;
    },
  };
}
