import { z } from 'zod';
import { CONVERSATION_FORMAT, EXPORT_VERSION, WORKSPACE_FORMAT } from './export';
import { Conversation } from './items';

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

const Header = z.object({ format: z.unknown().optional(), version: z.unknown().optional() });
const Workspace = z.object({ exportedAt: IsoDate, conversations: z.array(Conversation) });
const oneConversation = ImportedConversation.transform((conversation) => [conversation]);
const allConversations = Workspace.transform(({ exportedAt, conversations }) => conversations.map((entry) => ({ ...entry, exportedAt })));
const FORMATS = new Map<unknown, z.ZodType<ImportedConversation[]>>([
  [CONVERSATION_FORMAT, oneConversation],
  [WORKSPACE_FORMAT, allConversations],
  ['orbit-conversation', oneConversation],
  ['orbit-workspace', allConversations],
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
  if (!format) return refused('This file is not a Skydocked conversation or backup. Choose a JSON file that Skydocked exported.');
  if (header?.version !== EXPORT_VERSION) {
    const version = typeof header?.version === 'number' ? `version ${header.version}` : 'an unknown version';
    return refused(`This file has ${version}. This Skydocked reads only version ${EXPORT_VERSION}.`);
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
