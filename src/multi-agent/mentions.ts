export type Named = { id: string; name: string };

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function matchingBots<T extends Named>(word: string, bots: readonly T[]): T[] {
  const ids = bots.filter(({ id }) => id.toLowerCase() === word);
  return ids.length ? ids : bots.filter(({ name }) => name.trim().toLowerCase() === word);
}

/** Include the roster when posting so an absent member cannot turn a mention into a broadcast. */
export function mentioned<T extends Named>(text: string, bots: readonly T[], invalid?: (word: string, reason: 'ambiguous' | 'absent') => void, roster: readonly Named[] = bots): T[] {
  if (!text.includes('@')) return [];
  const words = [...new Set(roster.flatMap(({ id, name }) => [id, name.trim()]))].filter(Boolean).sort((one, other) => other.length - one.length);
  if (words.length === 0) return [];
  // A retried post may still name a desktop Bot that has since left the entire roster.
  const pattern = new RegExp(String.raw`(?<![\p{L}\p{N}_.@])@(bot-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|${words.map(escaped).join('|')})(?![\p{L}\p{N}_])`, 'giu');
  const found = new Set([...text.matchAll(pattern)].map((match) => (match[1] ?? '').toLowerCase()));
  const selected = new Set<T>();
  for (const word of found) {
    const matches = roster.some((bot) => bot.id.toLowerCase() === word)
      ? bots.filter((bot) => bot.id.toLowerCase() === word)
      : matchingBots(word, bots);
    if (matches.length > 1) invalid?.(word, 'ambiguous');
    else if (matches[0]) selected.add(matches[0]);
    else invalid?.(word, 'absent');
  }
  return bots.filter((bot) => selected.has(bot));
}
