import { MB, WEB_COPIES_MB } from "../core/transfer";
import { parseCopies, previewImport, type ImportedConversation, type ImportedCopy } from "../core/import";
import { nowhere, openDocument, type StorageTrouble } from "../lib/storage";
import { createStore, useStore } from "../lib/store";
import { toast } from "./overlay-state";
import { isNative } from "../native/bridge";
import { params } from "./params";
import { core, movedDocument, savedToDisk, uiStorage } from "./session";

const TROUBLE = {
  unreadable: "Imported copies could not be read. Skydocked kept the old data and started an empty list.",
  unsaved: "Imported copies could not be saved in this window",
} satisfies Record<StorageTrouble, string>;

/** The limit for one file and for all copies together. In a browser the copies share about 5 MB with the conversations. */
export const MAX_COPIES_MB = isNative ? 50 : WEB_COPIES_MB;

const KEY = movedDocument("orbit-imports", "skydocked-imports");
const saved = params.frozen
  ? nowhere
  : openDocument({
      storage: uiStorage, key: KEY, version: 1, parse: parseCopies, onTrouble: (trouble) => toast(TROUBLE[trouble]),
    });

const imports = createStore<{ copies: readonly ImportedCopy[] }>({ copies: [] });
export const useCopies = () => useStore(imports, ({ copies }) => copies);

export const currentCopies = () => imports.get().copies;

/** The lock is shared with other tabs. A page over plain HTTP has none, so there only this tab takes turns. */
const locks: LockManager | undefined = navigator.locks;
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(change: () => T | Promise<T>): Promise<T> {
  const result = queue.then(async (): Promise<T> => (locks ? locks.request(KEY, change) : change()));
  queue = result.catch(() => {});
  return result;
}

const stored = () => saved.read() ?? [];

/** `unsure` means that the disk confirmed neither the change nor its undo, so a restart may show either. */
export type Saving = "saved" | "unsaved" | "unsure";

/** Shows the copies only once they are on the disk. A failed write puts back what was there. */
async function write(copies: readonly ImportedCopy[]): Promise<Saving> {
  const before = stored();
  if (!saved.write(copies)) return "unsaved";
  if (await savedToDisk(KEY)) {
    imports.set({ copies });
    return "saved";
  }
  return saved.write(before) && (await savedToDisk(KEY)) ? "unsaved" : "unsure";
}

const refreshCopies = () => inTurn(() => imports.set({ copies: stored() }));

/** Reads the copies now, and again when another tab changes them, until the returned function is called. */
export function followCopies(): () => void {
  const ended = new AbortController();
  /** The key is null when the other tab cleared all storage. */
  addEventListener("storage", ({ key }) => {
    if (key === KEY || key === null) void refreshCopies();
  }, { signal: ended.signal });
  void refreshCopies();
  return () => ended.abort();
}

/** A page over plain HTTP has no `crypto.randomUUID`. */
const newId = () => crypto.getRandomValues(new Uint32Array(4)).join("-");

export const addCopies = (conversations: readonly ImportedConversation[]): Promise<{ added: number } | "full" | Exclude<Saving, "saved">> =>
  inTurn(async () => {
    const copies = stored();
    const importedAt = new Date().toISOString();
    const added = previewImport(conversations, core.snapshot(), copies)
      .filter(({ state }) => state === "new")
      .map(({ conversation }): ImportedCopy => ({ ...conversation, id: newId(), importedAt }));
    const next = [...copies, ...added];
    if (added.length && new Blob([JSON.stringify(next)]).size > MAX_COPIES_MB * MB) return "full";
    const saving = added.length ? await write(next) : "saved";
    return saving === "saved" ? { added: added.length } : saving;
  });

export const removeCopy = (id: string): Promise<Saving> => inTurn(() => write(stored().filter((copy) => copy.id !== id)));
