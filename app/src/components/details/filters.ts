import type { Filter } from "../../ui/state";

export const FILTERS = [
  { id: "all", label: "All" },
  { id: "pages", label: "Pages" },
  { id: "media", label: "Media" },
  { id: "files", label: "Files" },
] as const satisfies readonly { id: Filter; label: string }[];
