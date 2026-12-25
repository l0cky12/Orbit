import type { LibraryFile } from '../api/schema';

export type FileKind = 'image' | 'video' | 'audio' | 'page' | 'file';
export type FileRow = { path: string; name: string; folder: string; kind: FileKind; size: string; modifiedAt: number };
export type FileGroup = { title: string; rows: FileRow[] };

const DAY_MS = 86_400_000;

export const nameIn = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

export function sizeText(bytes: number): string {
  if (bytes < 1_000) return bytes === 1 ? '1 byte' : `${bytes} bytes`;
  if (bytes < 999_500) return `${Math.round(bytes / 1_000)} KB`;
  if (bytes < 999_950_000) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

export function kindOf(type: string): FileKind {
  const [family] = type.split('/');
  if (family === 'image' || family === 'video' || family === 'audio') return family;
  return type === 'text/markdown' || type === 'text/plain' ? 'page' : 'file';
}

const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);

function ageGroup(at: number, now: number): string {
  const days = Math.round((midnight(now) - midnight(at)) / DAY_MS);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return days < 7 ? 'Last 7 days' : 'Older';
}

const rowOf = ({ path, type, size, modifiedAt }: LibraryFile): FileRow => {
  const name = nameIn(path);
  return { path, name, folder: path.slice(0, -name.length - 1), kind: kindOf(type), size: sizeText(size), modifiedAt: Date.parse(modifiedAt) };
};

/** The files whose path has every word of `query`, newest first. */
export function findFiles(files: readonly LibraryFile[], query: string): FileRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return files
    .filter(({ path }) => words.every((word) => path.toLowerCase().includes(word)))
    .map(rowOf)
    .sort((a, b) => b.modifiedAt - a.modifiedAt || (a.path < b.path ? -1 : 1));
}

/** Puts rows that are sorted by time under the day they last changed. */
export function groupRows(rows: readonly FileRow[], now = Date.now()): FileGroup[] {
  const groups = new Map<string, FileRow[]>();
  for (const row of rows) {
    const title = ageGroup(row.modifiedAt, now);
    const group = groups.get(title);
    if (group) group.push(row);
    else groups.set(title, [row]);
  }
  return [...groups].map(([title, group]) => ({ title, rows: group }));
}
