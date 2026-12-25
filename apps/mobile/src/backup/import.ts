import { z } from 'zod';
import { CONVERSATION_FORMAT, EXPORT_VERSION, WORKSPACE_FORMAT } from './export';
import { Conversation, type Item } from './items';

export const MAX_IMPORT_CONVERSATIONS = 1000;
export const MAX_IMPORT_MB = 50;
export const MB = 1024 * 1024;

const isDate = (value: string) => {
  const at = Date.parse(value);
  return !Number.isNaN(at) && new Date(at).toISOString() === value;
};
const IsoDate = z.string().refine(isDate, 'a date');

const ImportedConversation = Conversation.extend({ exportedAt: IsoDate });
export type ImportedConversation = z.infer<typeof ImportedConversation>;
export const ImportedCopy = ImportedConversation.extend({ id: z.string(), importedAt: IsoDate });
export type ImportedCopy = z.infer<typeof ImportedCopy>;

const Header = z.object({ format: z.unknown(), version: z.unknown() });
const Workspace = z.object({ exportedAt: IsoDate, conversations: z.array(Conversation) });
const FORMATS = new Map<unknown, z.ZodType<ImportedConversation[]>>([
  [CONVERSATION_FORMAT, ImportedConversation.transform((conversation) => [conversation])],
  [WORKSPACE_FORMAT, Workspace.transform(({ exportedAt, conversations }) => conversations.map((entry) => ({ ...entry, exportedAt })))],
]);

export type ImportResult = { ok: true; conversations: ImportedConversation[] } | { ok: false; reason: string };

const refused = (reason: string): ImportResult => ({ ok: false, reason });

const EXPECTED: Record<string, string> = { string: 'text', number: 'a number', boolean: 'true or false', array: 'a list', object: 'a record' };

function expectedIn(issue: z.core.$ZodIssue): string {
  switch (issue.code) {
    case 'invalid_type':
      return EXPECTED[issue.expected] ?? issue.expected;
    case 'invalid_value':
      return `one of ${issue.values.join(', ')}`;
    case 'invalid_union':
      return 'a known kind';
    default:
      return issue.message;
  }
}

function damage({ issues: [issue] }: z.ZodError): string {
  if (!issue) return 'This file is damaged.';
  const place = issue.path.map((key) => (typeof key === 'number' ? `[${key}]` : `.${String(key)}`)).join('');
  return `This file is damaged: file${place} is not ${expectedIn(issue)}.`;
}

function parseImport(content: string): ImportResult {
  let input: unknown;
  try {
    input = JSON.parse(content.replace(/^\uFEFF/, ''));
  } catch {
    return refused('This file is not complete JSON. It may be damaged or cut off.');
  }
  const header = Header.safeParse(input).data;
  const format = FORMATS.get(header?.format);
  if (!format) return refused('This file is not an Orbit conversation or backup. Choose a JSON file that Orbit exported.');
  if (header?.version !== EXPORT_VERSION) {
    const version = typeof header?.version === 'number' ? `version ${header.version}` : 'an unknown version';
    return refused(`This file has ${version}. This Orbit reads only version ${EXPORT_VERSION}.`);
  }
  const { data: conversations, error } = format.safeParse(input);
  if (!conversations) return refused(damage(error));
  if (!conversations.length) return refused('This backup has no conversations.');
  if (conversations.length > MAX_IMPORT_CONVERSATIONS) return refused(`This backup has more than ${MAX_IMPORT_CONVERSATIONS} conversations.`);
  return { ok: true, conversations };
}

/** Checks the size before it reads the file, so that a file of any size is safe to choose. */
export async function readImport(file: { size: number; text: () => Promise<string> }): Promise<ImportResult> {
  if (file.size > MAX_IMPORT_MB * MB) return refused(`This file is larger than ${MAX_IMPORT_MB} MB.`);
  let content: string;
  try {
    content = await file.text();
  } catch {
    return refused('This file could not be read as text.');
  }
  return parseImport(content);
}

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
