import type { ImportedConversation } from './import';
import type { Item } from './items';

const ASIDES = new Set<Item['kind']>(['time', 'note', 'event']);
export const countMessages = (items: readonly Item[]): number => items.filter(({ kind }) => !ASIDES.has(kind)).length;

const VIEW_ONLY = new Set(['expanded', 'reaction']);

/** Equal for the same item from two exports. The label of a dated time item depends on the time zone of the device that wrote it. */
function fingerprint(item: Item): string {
  const comparable = item.kind === 'time' && item.at !== undefined ? { ...item, label: '' } : item;
  return JSON.stringify(comparable, (key, value: unknown) => {
    if (VIEW_ONLY.has(key)) return undefined;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
  });
}

function holdsInOrder(held: readonly number[], wanted: readonly number[]): boolean {
  let found = 0;
  for (const entry of held) if (entry === wanted[found]) found++;
  return found === wanted.length;
}

export type ImportState = 'new' | 'imported' | 'repeated' | 'empty';
export type ImportEntry = { conversation: ImportedConversation; messages: number; state: ImportState };

/** Says which conversations are new on this phone. One is not new if a copy, or an earlier one in the same file, has all its items. */
export function previewImport(conversations: readonly ImportedConversation[], copies: readonly ImportedConversation[]): ImportEntry[] {
  const numbers = new Map<string, number>();
  const numbered = (items: readonly Item[]) =>
    items.map((item) => {
      const made = fingerprint(item);
      const number = numbers.get(made) ?? numbers.size;
      numbers.set(made, number);
      return number;
    });

  const wantedBots = new Set(conversations.map(({ bot }) => bot.id));
  const known = new Map<string, { state: ImportState; held: number[] }[]>();
  const keep = (state: ImportState, botId: string, held: number[]) => void known.set(botId, [...(known.get(botId) ?? []), { state, held }]);
  for (const { bot, items } of copies) if (wantedBots.has(bot.id)) keep('imported', bot.id, numbered(items));

  return conversations.map((conversation) => {
    const { bot, items } = conversation;
    const messages = countMessages(items);
    if (!items.length) return { conversation, messages, state: 'empty' };
    const wanted = numbered(items);
    const holder = known.get(bot.id)?.find(({ held }) => holdsInOrder(held, wanted));
    if (!holder) keep('repeated', bot.id, wanted);
    return { conversation, messages, state: holder?.state ?? 'new' };
  });
}
