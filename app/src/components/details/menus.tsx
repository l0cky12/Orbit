import type { WorkspaceItem } from "../../core/library/types";
import type { LibraryItem } from "../../core/types";
import { copyText } from "../../ui/actions";
import { openMenu, toast, type Anchor } from "../../ui/overlay-state";
import { core, view } from "../../ui/session";
import { SORT, type Sort } from "../../ui/state";
import { openFile } from "../dialogs/file";
import { askDelete, openWorkspaceFile, saveToDownloads } from "../dialogs/workspace-file";
import { FILTERS } from "./filters";

export function openSortMenu(anchor: Anchor) {
  const { sort, filter } = view.get();
  const choice = (label: string, checked: boolean, patch: Partial<Sort>) => ({
    label,
    checked,
    run: () => view.set({ sort: { ...sort, ...patch } }),
  });
  openMenu(
    anchor,
    [
      { label: "Sort by", value: sort.by, sub: SORT.by.map((by) => choice(by, by === sort.by, { by })) },
      { label: "Order", value: sort.order, sub: SORT.order.map((order) => choice(order, order === sort.order, { order })) },
      { label: "Group by", value: sort.group, sub: SORT.group.map((group) => choice(group, group === sort.group, { group })) },
      {
        label: "Filter",
        sub: FILTERS.map(({ id, label }) => ({ label, checked: id === filter, run: () => view.set({ filter: id }) })),
      },
    ],
    { side: "end", width: 200 },
  );
}

export function openLibraryItemMenu(anchor: Anchor, botId: string, item: LibraryItem) {
  openMenu(
    anchor,
    [
      { label: "Open", icon: "expand", run: () => openFile(item) },
      { label: "Download", icon: "download", run: () => toast("Fictional file, so there is nothing to download") },
      { label: "Copy name", icon: "copy", run: () => copyText(item.name, "Copied name") },
      "-",
      { label: "Remove", icon: "trash", danger: true, run: () => core.removeLibraryItem({ botId, name: item.name }) },
    ],
    { side: "end", width: 170 },
  );
}

export function openWorkspaceItemMenu(anchor: Anchor, item: WorkspaceItem) {
  openMenu(
    anchor,
    [
      { label: "Open", icon: "expand", run: () => openWorkspaceFile(item) },
      { label: "Save to Downloads", icon: "download", run: () => void saveToDownloads(item) },
      { label: "Copy path", icon: "copy", run: () => copyText(item.path, "Copied path") },
      "-",
      { label: "Delete", icon: "trash", danger: true, run: () => askDelete(item) },
    ],
    { side: "end", width: 200 },
  );
}
