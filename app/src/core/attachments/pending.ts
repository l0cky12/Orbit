import { createStore } from "../../lib/store";
import type { CheckedFile } from "./files";
import type { Office } from "./office";

export interface OfficeFile {
  readonly path: string;
  readonly file: Office["source"];
  readonly office: Office;
}

export type PendingFile = SavedFile | OfficeFile;

export interface SavedFile {
  readonly path: string;
  readonly file: CheckedFile;
}

export const pending = createStore<{ readonly files: Readonly<Record<string, readonly PendingFile[]>>; readonly resets: number }>({ files: {}, resets: 0 });

/** The work that still adds files, for each Bot. */
export const adding = new Map<string, Promise<void>>();

export function dropPending(botId?: string) {
  if (botId !== undefined) {
    adding.delete(botId);
    const { [botId]: _dropped, ...files } = pending.get().files;
    pending.set({ files });
    return;
  }
  adding.clear();
  pending.set({ files: {}, resets: pending.get().resets + 1 });
}
