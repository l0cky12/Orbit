import type { ExportFile } from "./export";

export const WEB_COPIES_MB = 2;
export const MB = 1024 * 1024;
export const MAX_IMPORT_CONVERSATIONS = 1000;

export interface TransferFile extends ExportFile {
  readonly warning?: string;
  readonly parts?: readonly TransferFile[];
}

interface Limits<T> {
  readonly maxMb: number;
  readonly count: number;
  readonly noun: string;
  readonly splitOne?: (row: T) => readonly [T, T] | null;
  readonly copies?: (rows: readonly T[]) => readonly unknown[];
}

const bytes = (text: string) => new Blob([text]).size;

/** Count the encoded file and the copies with their new metadata independently. */
export function planTransfer<T>(
  rows: readonly T[], render: (rows: readonly T[]) => ExportFile, limits: Limits<T>,
): TransferFile {
  const { count, noun, maxMb, copies } = limits;
  const maxBytes = maxMb * MB;
  const capacity = `The copies may exceed the shared ${maxMb} MiB limit even on an empty profile. You may need to remove copies between imports.`;
  const parts: TransferFile[] = [];
  let total = 1;
  const visit = (group: readonly T[]): TransferFile => {
    const file = render(group);
    const stored = copies?.(group);
    const copyBytes = stored?.length ? bytes(JSON.stringify(stored)) : 0;
    const problems: string[] = [];
    if (group.length > count) problems.push(`Import accepts up to ${count} ${noun} per file.`);
    if (bytes(file.text) > maxBytes) problems.push(`Import accepts files up to ${maxMb} MiB.`);
    if (copyBytes > maxBytes) problems.push(capacity);

    if (problems.length) {
      const at = Math.ceil(group.length / 2);
      // Keep whole conversations together unless one alone is too large.
      const halves = group.length > 1
        ? [group.slice(0, at), group.slice(at)]
        : group[0] && limits.splitOne?.(group[0])?.map((row) => [row]);
      if (halves) {
        for (const half of halves) visit(half);
        if (group === rows && copies) {
          problems.push("Parts of one conversation appear as separate read-only copies.");
          if (total > maxBytes && copyBytes <= maxBytes) problems.push(capacity);
        }
        return { ...file, warning: problems.join(" ") };
      }
    }
    // Joining two JSON arrays replaces the closing and opening brackets with one comma.
    if (copyBytes) total += copyBytes - 1;
    const part = problems.length ? { ...file, warning: problems.join(" ") } : file;
    if (group !== rows) parts.push({ ...part, name: file.name.replace(/\.json$/, `-part-${parts.length + 1}.json`) });
    return part;
  };
  const full = visit(rows);
  return parts.length ? { ...full, parts } : full;
}
