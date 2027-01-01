import { list, object, text, type Parse } from "../lib/parse";
import { CONVERSATION_FORMAT, EXPORT_VERSION, loadedItems, WORKSPACE_FORMAT } from "./export";
import { MAX_IMPORT_CONVERSATIONS, MB } from "./transfer";
import { item } from "./saved";
import type { Bot, Item, World } from "./types";

export interface ImportedConversation {
  readonly bot: Pick<Bot, "id" | "name">;
  readonly exportedAt: string;
  readonly items: readonly Item[];
}

export interface ImportedCopy extends ImportedConversation {
  readonly id: string;
  readonly importedAt: string;
}

const date: Parse<string> = (input, path = "value") => {
  const value = text(input, path);
  const at = Date.parse(value);
  if (Number.isNaN(at) || new Date(at).toISOString() !== value) throw new Error(`${path} is not a date`);
  return value;
};
const importedItem: Parse<Item> = (input, path) => {
  const parsed = item(input, path);
  if (parsed.kind === "question" && parsed.answer?.some((at) => parsed.options[at] === undefined)) {
    throw new Error(`${path}.answer is not a list of options`);
  }
  return parsed;
};
const conversation = {
  bot: object<ImportedConversation["bot"]>({ id: text, name: text }, {}),
  items: list(importedItem),
};
const conversationFile = object<ImportedConversation>({ ...conversation, exportedAt: date }, {});
const workspaceFile = object<{ exportedAt: string; conversations: readonly Omit<ImportedConversation, "exportedAt">[] }>(
  { exportedAt: date, conversations: list(object({ ...conversation }, {})) }, {},
);
export const parseCopies: Parse<readonly ImportedCopy[]> = list(
  object<ImportedCopy>({ ...conversation, id: text, exportedAt: date, importedAt: date }, {}),
);

const oneConversation: Parse<readonly ImportedConversation[]> = (input, path) => [conversationFile(input, path)];
const allConversations: Parse<readonly ImportedConversation[]> = (input, path) => {
  const { exportedAt, conversations } = workspaceFile(input, path);
  return conversations.map((entry) => ({ ...entry, exportedAt }));
};
const FORMATS = new Map<unknown, Parse<readonly ImportedConversation[]>>([
  [CONVERSATION_FORMAT, oneConversation],
  [WORKSPACE_FORMAT, allConversations],
  ["orbit-conversation", oneConversation],
  ["orbit-workspace", allConversations],
]);

export type ImportResult =
  | { readonly ok: true; readonly conversations: readonly ImportedConversation[] }
  | { readonly ok: false; readonly reason: string };

const refused = (reason: string): ImportResult => ({ ok: false, reason });

function parseImport(content: string): ImportResult {
  let input: { format?: unknown; version?: unknown } | null;
  try {
    input = JSON.parse(content);
  } catch {
    return refused("This file is not complete JSON. It may be damaged or cut off.");
  }
  const parse = FORMATS.get(input?.format);
  if (!parse) return refused("This file is not a Skydocked conversation or backup. Choose a JSON file that Skydocked exported.");
  if (input?.version !== EXPORT_VERSION) {
    const version = typeof input?.version === "number" ? `version ${input.version}` : "an unknown version";
    return refused(`This file has ${version}. This Skydocked reads only version ${EXPORT_VERSION}.`);
  }
  try {
    const conversations = parse(input, "file");
    if (!conversations.length) return refused("This backup has no conversations.");
    if (conversations.length > MAX_IMPORT_CONVERSATIONS) return refused(`This backup has more than ${MAX_IMPORT_CONVERSATIONS} conversations.`);
    return { ok: true, conversations };
  } catch (error) {
    return refused(`This file is damaged: ${error instanceof Error ? error.message : String(error)}.`);
  }
}

export async function readImport(file: Pick<Blob, "size" | "arrayBuffer">, maxMb: number): Promise<ImportResult> {
  if (file.size > maxMb * MB) return refused(`This file is larger than ${maxMb} MB.`);
  let content: string;
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    return refused("This file could not be read as text.");
  }
  return parseImport(content);
}

const isMessage = ({ kind }: Item) => kind !== "time" && kind !== "note" && kind !== "event";
export const countMessages = (items: readonly Item[]): number => items.filter(isMessage).length;

const VIEW_ONLY = new Set(["expanded", "reaction"]);
/** The label of a dated time item is in the time zone of the computer that wrote it. */
const comparable = (entry: Item): Item => (entry.kind === "time" && entry.at !== undefined ? { ...entry, label: "" } : entry);
const fingerprints = new WeakMap<Item, string>();
function fingerprint(entry: Item): string {
  const known = fingerprints.get(entry);
  if (known !== undefined) return known;
  const made = JSON.stringify(comparable(item(entry)), (key, value: unknown) => {
    if (VIEW_ONLY.has(key)) return undefined;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
  });
  fingerprints.set(entry, made);
  return made;
}

function holdsInOrder(held: readonly number[], wanted: readonly number[]): boolean {
  if (wanted.length > held.length) return false;
  if (wanted.length === held.length && held.at(-1) !== wanted.at(-1)) return false;
  let found = 0;
  for (const entry of held) if (entry === wanted[found]) found++;
  return found === wanted.length;
}

export type ImportState = "new" | "current" | "imported" | "repeated" | "empty" | "unloaded";

export interface ImportEntry {
  readonly conversation: ImportedConversation;
  readonly messages: number;
  readonly state: ImportState;
}

export function previewImport(
  conversations: readonly ImportedConversation[], world: World, copies: readonly ImportedConversation[],
): readonly ImportEntry[] {
  const known = new Map<string, { state: ImportState; held: readonly number[] }[]>();
  for (const { bot } of conversations) known.set(bot.id, []);
  /** Equal items share one number. Comparing long fingerprints for every pair of conversations is slow. */
  const numbers = new Map<string, number>();
  const numbered = (items: readonly Item[]) => items.map((entry) => {
    const made = fingerprint(entry);
    const number = numbers.get(made) ?? numbers.size;
    numbers.set(made, number);
    return number;
  });
  const keep = (state: ImportState, botId: string, items: readonly Item[]) =>
    known.get(botId)?.push({ state, held: numbered(items) });
  const unloaded = new Set<string>();
  for (const { id } of world.bots) {
    const items = loadedItems(world, id);
    if (items) keep("current", id, items);
    else unloaded.add(id);
  }
  for (const { bot, items } of copies) keep("imported", bot.id, items);

  return conversations.map((conversation) => {
    const { bot, items } = conversation;
    const wanted = numbered(items);
    const holder = known.get(bot.id)?.find(({ held }) => holdsInOrder(held, wanted));
    const state = !items.length ? "empty" : holder?.state ?? (unloaded.has(bot.id) ? "unloaded" : "new");
    if (state === "new") known.get(bot.id)?.push({ state: "repeated", held: wanted });
    return { conversation, messages: countMessages(items), state };
  });
}
