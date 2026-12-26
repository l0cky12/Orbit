export type Named = { id: string; name: string };

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The Bots that a message names with `@Name` or `@id`. The longest name wins, so `@Pip Two` is not also `@Pip`. */
export function mentioned<T extends Named>(text: string, bots: readonly T[]): T[] {
  const words = [...new Set(bots.flatMap(({ id, name }) => [id, name.trim()]))].filter(Boolean).sort((one, other) => other.length - one.length);
  if (words.length === 0) return [];
  const pattern = new RegExp(String.raw`(?<![\p{L}\p{N}_.@])@(${words.map(escaped).join('|')})(?![\p{L}\p{N}_])`, 'giu');
  const found = new Set([...text.matchAll(pattern)].map((match) => (match[1] ?? '').toLowerCase()));
  return bots.filter(({ id, name }) => found.has(id.toLowerCase()) || found.has(name.trim().toLowerCase()));
}
