import { daysAgo } from "../text";
import type { Color, LibraryItem } from "../types";
import type { LibraryFile, WorkspaceItem } from "./types";

const TONES: Readonly<Record<string, Color>> = {
  csv: "green",
  docx: "blue",
  htm: "orange",
  html: "orange",
  md: "blue",
  pdf: "red",
  pptx: "orange",
  txt: "blue",
  xlsx: "green",
};

export const nameIn = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export function sizeText(bytes: number) {
  if (bytes < 1000) return bytes === 1 ? "1 byte" : `${bytes} bytes`;
  if (bytes < 999_500) return `${Math.round(bytes / 1000)} KB`;
  if (bytes < 999_950_000) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

function ageGroup(modifiedAt: string, now: number) {
  const days = daysAgo(Date.parse(modifiedAt), now);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return days < 7 ? "Last 7 days" : "Older";
}

function kindOf(type: string, extension: string): Pick<LibraryItem, "type" | "filter"> {
  if (type.startsWith("image/")) return { type: "Image", filter: "media" };
  if (type.startsWith("video/")) return { type: "Video", filter: "media" };
  if (type.startsWith("audio/")) return { type: "Audio", filter: "media" };
  if (type === "text/markdown" || type === "text/plain") return { type: "Page", filter: "pages" };
  return { type: extension.toUpperCase() || "File", filter: "files" };
}

function itemOf({ path, type, size, modifiedAt }: LibraryFile, now: number): WorkspaceItem {
  const name = nameIn(path);
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  return {
    path,
    modifiedAt,
    name,
    ...kindOf(type, extension),
    size: sizeText(size),
    group: ageGroup(modifiedAt, now),
    tone: TONES[extension] ?? "grey",
  };
}

/** Newest first, which is the order the Library shows for "Date". */
export const itemsOf = (files: readonly LibraryFile[], now = Date.now()): readonly WorkspaceItem[] =>
  files.toSorted((a, b) => Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt)).map((file) => itemOf(file, now));
