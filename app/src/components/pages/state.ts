import { useEffect, useState } from "react";
import type { PageView } from "../../core/pages";
import { createStore, useStore } from "../../lib/store";
import { shell, troubleOf } from "../../native/bridge";
import { useItems, useTheme } from "../../ui/session";
import { closeArtifact } from "../chat/ArtifactPanel";

interface Viewer {
  readonly id: string | null;
  /** Null follows the newest version. */
  readonly version: number | null;
  readonly isFull: boolean;
  /** Grows when something other than an edit in this chat changed the Page. */
  readonly changes: number;
}

const CLOSED: Viewer = { id: null, version: null, isFull: false, changes: 0 };
const viewer = createStore<Viewer>(CLOSED);

export function openPage(id: string) {
  closeArtifact();
  viewer.set({ id, version: null });
}
export const closePage = () => viewer.set(CLOSED);
export const showVersion = (version: number | null) => viewer.set({ version });
export const toggleFull = () => viewer.set({ isFull: !viewer.get().isFull });
export const reloadPage = () => viewer.set({ changes: viewer.get().changes + 1 });
export const useViewer = () => useStore(viewer, (state) => state);

const useNewestVersion = (botId: string, id: string) =>
  useItems(botId).reduce((newest, item) => {
    const page = item.kind === "tool" ? item.pageCall?.page : undefined;
    return page?.id === id ? Math.max(newest, page.version) : newest;
  }, 0);

interface Loaded {
  readonly page: PageView | null;
  readonly trouble: string | null;
}

/** The page on show stays until the next one is ready, so a new version does not flash. */
export function usePage(botId: string, id: string, { version, changes }: Viewer): Loaded {
  const theme = useTheme();
  const newest = useNewestVersion(botId, id);
  const [loaded, setLoaded] = useState<Loaded>({ page: null, trouble: null });
  useEffect(() => {
    let isStale = false;
    shell.openPage(id, version, theme).then(
      (page) => isStale || setLoaded({ page, trouble: null }),
      (error: unknown) => isStale || setLoaded({ page: null, trouble: troubleOf(error) }),
    );
    return () => {
      isStale = true;
    };
  }, [id, version, theme, newest, changes]);
  return loaded;
}
