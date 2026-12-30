export type Named = { id: string; name: string };

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The Bots that a message names with `@Name` or `@id`. The longest name wins, so `@Pip Two` is not also `@Pip`. */
export function mentioned<T extends Named>(text: string, bots: readonly T[], ambiguous?: (word: string) => void): T[] {
  const words = [...new Set(bots.flatMap(({ id, name }) => [id, name.trim()]))].filter(Boolean).sort((one, other) => other.length - one.length);
  if (words.length === 0) return [];
  const pattern = new RegExp(String.raw`(?<![\p{L}\p{N}_.@])@(${words.map(escaped).join('|')})(?![\p{L}\p{N}_])`, 'giu');
  const found = new Set([...text.matchAll(pattern)].map((match) => (match[1] ?? '').toLowerCase()));
  const selected = new Set<T>();
  for (const word of found) {
    const ids = bots.filter(({ id }) => id.toLowerCase() === word);
    const matches = ids.length ? ids : bots.filter(({ name }) => name.trim().toLowerCase() === word);
    if (matches.length > 1) ambiguous?.(word);
    else if (matches[0]) selected.add(matches[0]);
  }
  return bots.filter((bot) => selected.has(bot));
}
