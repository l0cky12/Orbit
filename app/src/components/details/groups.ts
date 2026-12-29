import type { WorkspaceItem } from "../../core/library/types";
import type { LibraryItem } from "../../core/types";
import type { Filter, Sort } from "../../ui/state";

/** A sample item has no path, and its name is unique for its Bot. */
export type Row = LibraryItem & Partial<Pick<WorkspaceItem, "path">>;

export interface Choice {
  readonly query: string;
  readonly filter: Filter;
  readonly sort: Sort;
}

export const idOf = ({ path, name }: Row) => path ?? name;

function groupKey(item: Row, group: Sort["group"]) {
  switch (group) {
    case "Time":
      return item.group;
    case "Type":
      return item.type;
    case "None":
      return "";
    default:
      return group satisfies never;
  }
}

/** The rows to show under each heading. `items` arrive newest first. */
export function groupsOf<T extends Row>(items: readonly T[], { query, filter, sort }: Choice): ReadonlyMap<string, readonly T[]> {
  const needle = query.trim().toLowerCase();
  const found = items.filter((item) => (filter === "all" || item.filter === filter) && idOf(item).toLowerCase().includes(needle));
  if (sort.by === "Name") {
    const direction = sort.order === "Ascending" ? 1 : -1;
    found.sort((a, b) => direction * a.name.localeCompare(b.name));
  } else if (sort.order === "Ascending") found.reverse();
  return Map.groupBy(found, (item) => groupKey(item, sort.group));
}
