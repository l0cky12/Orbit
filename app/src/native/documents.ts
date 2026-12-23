import { params } from "../ui/params";
import type { DocumentStorage } from "../lib/storage";
import { shell } from "./bridge";

/** Only the main window saves. The shell opens Quick Chat with a `quick` query, and that window reads the saved copy. */
export const isMainWindow = params.quick === null;

interface ShellStorage extends DocumentStorage {
  /** Reads what the main window has saved since. */
  refresh(): Promise<void>;
}

/** Holds the shell's documents in memory, because the app reads its saved copy at once and the shell answers later. */
export async function openShellStorage(onLost: () => void): Promise<ShellStorage> {
  const read = () => shell.loadDocuments().then((saved) => new Map(Object.entries(saved)), () => null);
  let texts = await read();
  let queue = Promise.resolve();
  const later = (write: () => Promise<void>) => {
    if (isMainWindow) queue = queue.then(write).catch(onLost);
  };
  /* After a failed read, a write would replace saved data that this window has never seen. */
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
