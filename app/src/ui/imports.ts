import { MB, parseCopies, previewImport, type ImportedConversation, type ImportedCopy } from "../core/import";
import { nowhere, openDocument, type StorageTrouble } from "../lib/storage";
import { createStore, useStore } from "../lib/store";
import { toast } from "./overlay-state";
import { isNative } from "../native/bridge";
import { params } from "./params";
import { core, savedToDisk, uiStorage } from "./session";

const TROUBLE = {
  unreadable: "Imported copies could not be read. Orbit kept the old data and started an empty list.",
  unsaved: "Imported copies could not be saved in this window",
} satisfies Record<StorageTrouble, string>;

/** The limit for one file and for all copies together. In a browser the copies share about 5 MB with the conversations. */
export const MAX_COPIES_MB = isNative ? 50 : 2;

const KEY = "orbit-imports";
const saved = params.frozen
  ? nowhere
  : openDocument({
      storage: uiStorage, key: KEY, version: 1, parse: parseCopies, onTrouble: (trouble) => toast(TROUBLE[trouble]),
    });

const imports = createStore<{ copies: readonly ImportedCopy[] }>({ copies: [] });
export const useCopies = () => useStore(imports, ({ copies }) => copies);

export const currentCopies = () => imports.get().copies;

let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(change: () => T | Promise<T>): Promise<T> {
  const result = queue.then(change);
  queue = result.catch(() => {});
  return result;
}

const stored = () => saved.read() ?? [];

/** Shows the copies only once they are on the disk. A failed write puts back what was there. */
async function write(copies: readonly ImportedCopy[]): Promise<boolean> {
  const before = stored();
  if (!saved.write(copies)) return false;
  if (!(await savedToDisk(KEY))) {
    saved.write(before);
    return false;
  }
  imports.set({ copies });
  return true;
}

export const refreshCopies = () => inTurn(() => imports.set({ copies: stored() }));

/** A page over plain HTTP has no `crypto.randomUUID`. */
const newId = () => crypto.getRandomValues(new Uint32Array(4)).join("-");

export const addCopies = (conversations: readonly ImportedConversation[]): Promise<{ added: number } | "full" | "unsaved"> =>
  inTurn(async () => {
    const copies = stored();
    const importedAt = new Date().toISOString();
    const added = previewImport(conversations, core.snapshot(), copies)
      .filter(({ state }) => state === "new")
      .map(({ conversation }): ImportedCopy => ({ ...conversation, id: newId(), importedAt }));
    const next = [...copies, ...added];
    if (added.length && JSON.stringify(next).length > MAX_COPIES_MB * MB) return "full";
    return !added.length || (await write(next)) ? { added: added.length } : "unsaved";
  });

export const removeCopy = (id: string): Promise<boolean> => inTurn(() => write(stored().filter((copy) => copy.id !== id)));
