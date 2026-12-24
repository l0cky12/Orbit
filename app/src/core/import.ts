import { list, object, text, type Parse } from "../lib/parse";
import { CONVERSATION_FORMAT, EXPORT_VERSION, loadedItems, WORKSPACE_FORMAT } from "./export";
import { item } from "./saved";
import type { Bot, Item, World } from "./types";

const MAX_IMPORT_MB = 50;
export const MAX_IMPORT_BYTES = MAX_IMPORT_MB * 1024 * 1024;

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
  if (Number.isNaN(Date.parse(value))) throw new Error(`${path} is not a date`);
  return value;
};
const conversation = {
  bot: object<ImportedConversation["bot"]>({ id: text, name: text }, {}),
  items: list(item),
};
const conversationFile = object<ImportedConversation>({ ...conversation, exportedAt: date }, {});
const workspaceFile = object<{ exportedAt: string; conversations: readonly Omit<ImportedConversation, "exportedAt">[] }>(
  { exportedAt: date, conversations: list(object({ ...conversation }, {})) }, {},
);
export const parseCopies: Parse<readonly ImportedCopy[]> = list(
  object<ImportedCopy>({ ...conversation, id: text, exportedAt: date, importedAt: date }, {}),
);

const FORMATS = new Map<unknown, Parse<readonly ImportedConversation[]>>([
  [CONVERSATION_FORMAT, (input, path) => [conversationFile(input, path)]],
  [WORKSPACE_FORMAT, (input, path) => {
    const { exportedAt, conversations } = workspaceFile(input, path);
    return conversations.map((entry) => ({ ...entry, exportedAt }));
  }],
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
  if (!parse) return refused("This file is not an Orbit conversation or backup. Choose a JSON file that Orbit exported.");
  if (input?.version !== EXPORT_VERSION) {
    const version = typeof input?.version === "number" ? `version ${input.version}` : "an unknown version";
    return refused(`This file has ${version}. This Orbit reads only version ${EXPORT_VERSION}.`);
  }
  try {
    const conversations = parse(input, "file");
    return conversations.length ? { ok: true, conversations } : refused("This backup has no conversations.");
  } catch (error) {
    return refused(`This file is damaged: ${error instanceof Error ? error.message : String(error)}.`);
  }
}

export async function readImport(file: Pick<Blob, "size" | "arrayBuffer">): Promise<ImportResult> {
  if (file.size > MAX_IMPORT_BYTES) return refused(`This file is larger than ${MAX_IMPORT_MB} MB.`);
  try {
    return parseImport(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()));
  } catch {
    return refused("This file could not be read as text.");
  }
}

const isMessage = ({ kind }: Item) => kind !== "time" && kind !== "note" && kind !== "event";
export const countMessages = (items: readonly Item[]): number => items.filter(isMessage).length;

const VIEW_ONLY = new Set(["expanded", "reaction"]);
const fingerprint = (message: Item): string =>
  JSON.stringify(message, (key, value: unknown) => {
    if (VIEW_ONLY.has(key)) return undefined;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
  });
const fingerprints = (items: readonly Item[]) => items.filter(isMessage).map(fingerprint);

export type ImportState = "new" | "current" | "imported" | "repeated" | "empty";

export interface ImportEntry {
  readonly conversation: ImportedConversation;
  readonly messages: number;
  readonly state: ImportState;
}

/** A conversation is a duplicate when one kept conversation of the same Bot already holds all of its messages. */
export function previewImport(
  conversations: readonly ImportedConversation[], world: World, copies: readonly ImportedConversation[],
): readonly ImportEntry[] {
  const known: { state: ImportState; botId: string; messages: ReadonlySet<string> }[] = [
    ...world.bots.map(({ id }) => ({ state: "current" as const, botId: id, messages: new Set(fingerprints(loadedItems(world, id) ?? [])) })),
    ...copies.map(({ bot, items }) => ({ state: "imported" as const, botId: bot.id, messages: new Set(fingerprints(items)) })),
  ];
  return conversations.map((entry) => {
    const messages = fingerprints(entry.items);
    const holder = known.find(({ botId, messages: held }) => botId === entry.bot.id && messages.every((message) => held.has(message)));
    const state = messages.length ? holder?.state ?? "new" : "empty";
    if (state === "new") known.push({ state: "repeated", botId: entry.bot.id, messages: new Set(messages) });
    return { conversation: entry, messages: messages.length, state };
  });
}
