import { createStore } from "../../lib/store";
import { itemsOf } from "./rows";
import type { LibraryService, WorkspaceItem } from "./types";

export interface LibraryTrouble {
  readonly reason: string;
  readonly isUnreachable: boolean;
}

export interface LibraryState {
  /** Null until agentd has answered once. */
  readonly items: readonly WorkspaceItem[] | null;
  readonly truncated: boolean;
  readonly trouble: LibraryTrouble | null;
}

export function createLibrary(service: LibraryService, troubleOf: (error: unknown) => LibraryTrouble) {
  const store = createStore<LibraryState>({ items: null, truncated: false, trouble: null });
  let latest = 0;
  let automatic: Promise<void> | undefined;
  let pending = false;

  /** A slow answer must not replace the answer to a later request. */
  async function refresh() {
    pending = false;
    const request = ++latest;
    try {
      const { files, truncated } = await service.listLibraryFiles();
      if (request === latest) store.set({ items: itemsOf(files), truncated, trouble: null });
    } catch (error) {
      if (request === latest) store.set({ trouble: troubleOf(error) });
    }
  }

  function requestRefresh() {
    if (automatic) {
      pending = true;
      return;
    }
    automatic = refresh().finally(() => {
      automatic = undefined;
      if (pending) requestRefresh();
    });
  }

  return {
    ...store,
    refresh,
    requestRefresh,
    preview: (path: string) => service.previewLibraryFile(path),
    save: (path: string) => service.saveLibraryFile(path),
    async remove(path: string) {
      await service.deleteLibraryFile(path);
      await refresh();
    },
  };
}
