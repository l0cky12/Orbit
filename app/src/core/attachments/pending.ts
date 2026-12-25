import { createStore } from "../../lib/store";
import type { CheckedFile } from "./files";

/** A file is saved when it is attached, so that Send has nothing to wait for. */
export interface SavedFile {
  readonly path: string;
  readonly file: CheckedFile;
}

export const pending = createStore<{ readonly files: Readonly<Record<string, readonly SavedFile[]>>; readonly resets: number }>({ files: {}, resets: 0 });

export const dropPending = () => pending.set({ files: {}, resets: pending.get().resets + 1 });
