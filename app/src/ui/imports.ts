import { parseCopies, previewImport, type ImportedConversation, type ImportedCopy } from "../core/import";
import { nowhere, openDocument, type StorageTrouble } from "../lib/storage";
import { createStore, useStore } from "../lib/store";
import { toast } from "./overlay-state";
import { params } from "./params";
import { core, uiStorage } from "./session";

const TROUBLE = {
  unreadable: "Imported copies could not be read. Orbit kept the old data and started an empty list.",
  unsaved: "Imported copies could not be saved in this window",
} satisfies Record<StorageTrouble, string>;

const saved = params.frozen
  ? nowhere
  : openDocument({
      storage: uiStorage, key: "orbit-imports", version: 1, parse: parseCopies, onTrouble: (trouble) => toast(TROUBLE[trouble]),
    });

const imports = createStore<{ copies: readonly ImportedCopy[] }>({ copies: [] });
export const useCopies = () => useStore(imports, ({ copies }) => copies);

/** Another window may have written the document since, so every change starts from what is stored. */
export function readCopies(): readonly ImportedCopy[] {
  const copies = saved.read() ?? [];
  imports.set({ copies });
  return copies;
}

function write(copies: readonly ImportedCopy[]): boolean {
  if (!saved.write(copies)) return false;
  imports.set({ copies });
  return true;
}

/** A page over plain HTTP has no `crypto.randomUUID`. */
const newId = () => crypto.getRandomValues(new Uint32Array(4)).join("-");

/** Adds only what is not a duplicate. Returns how many copies were added, or null when they could not be saved. */
export function addCopies(conversations: readonly ImportedConversation[]): number | null {
  const copies = readCopies();
  const importedAt = new Date().toISOString();
  const added = previewImport(conversations, core.snapshot(), copies)
    .filter(({ state }) => state === "new")
    .map(({ conversation }): ImportedCopy => ({ ...conversation, id: newId(), importedAt }));
  return !added.length || write([...copies, ...added]) ? added.length : null;
}

export const removeCopy = (id: string): boolean => write(readCopies().filter((copy) => copy.id !== id));
