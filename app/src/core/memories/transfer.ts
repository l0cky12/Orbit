import { fileTime } from "../export";
import { MB, planTransfer, type TransferFile } from "../transfer";
import { duplicateFinder } from "./duplicates";
import { MEMORY_CATEGORIES, type Memory, type MemoryCategory, type NewMemory } from "./types";

const MEMORIES_FORMAT = "skydocked-memories";
const MEMORIES_FORMATS: readonly unknown[] = [MEMORIES_FORMAT, "orbit-memories"];
const MEMORIES_VERSION = 1;
const MAX_MEMORY_FILE_MB = 1;
const MAX_FACTS = 1000;
const MAX_TEXT = 500;
const MAX_SUBJECT = 80;

export function exportMemories(memories: readonly Memory[], now: Date): TransferFile {
  return planTransfer(memories, (part) => {
    const file = {
      format: MEMORIES_FORMAT,
      version: MEMORIES_VERSION,
      exportedAt: now.toISOString(),
      memories: part.map(({ text, category, subject, createdAt, updatedAt }) => ({ text, category, subject, createdAt, updatedAt })),
    };
    return { name: `skydocked-memories-${fileTime(now)}.json`, type: "application/json", text: `${JSON.stringify(file, null, 2)}\n` };
  }, { maxMb: MAX_MEMORY_FILE_MB, count: MAX_FACTS, noun: "facts" });
}

export type ImportEntry =
  | { readonly state: "new"; readonly fact: NewMemory }
  | { readonly state: "duplicate"; readonly fact: NewMemory; readonly like: string }
  | { readonly state: "invalid"; readonly position: number; readonly reason: string };

export type MemoryImport = { readonly ok: true; readonly entries: readonly ImportEntry[] } | { readonly ok: false; readonly reason: string };

const refused = (reason: string): MemoryImport => ({ ok: false, reason });

const isRecord = (input: unknown): input is Record<string, unknown> => typeof input === "object" && input !== null && !Array.isArray(input);

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

const isCategory = (input: unknown): input is MemoryCategory => MEMORY_CATEGORIES.some((category) => category === input);

function factOf(input: unknown): NewMemory | string {
  if (!isRecord(input)) return "is not a fact";
  const text = typeof input.text === "string" ? oneLine(input.text) : "";
  if (!text) return "has no text";
  if (text.length > MAX_TEXT) return `has text longer than ${MAX_TEXT} characters`;
  if (!isCategory(input.category)) return `has a category that is not one of ${MEMORY_CATEGORIES.join(", ")}`;
  if (input.subject !== undefined && input.subject !== null && typeof input.subject !== "string") return "has a subject that is not text";
  const subject = typeof input.subject === "string" ? oneLine(input.subject) : "";
  if (subject.length > MAX_SUBJECT) return `has a subject longer than ${MAX_SUBJECT} characters`;
  return { text, category: input.category, ...(subject && { subject }) };
}

/** A fact that is a near-duplicate of a saved fact, or of an earlier fact in the file, is not imported. */
export function previewImport(content: string, saved: readonly Memory[]): MemoryImport {
  let input: unknown;
  try {
    input = JSON.parse(content);
  } catch {
    return refused("This file is not complete JSON. It may be damaged or cut off.");
  }
  if (!isRecord(input) || !MEMORIES_FORMATS.includes(input.format)) return refused("This file is not a memory export from Skydocked. Choose a JSON file that Skydocked exported from Memory.");
  if (input.version !== MEMORIES_VERSION) {
    const version = typeof input.version === "number" ? `version ${input.version}` : "an unknown version";
    return refused(`This file has ${version}. This Skydocked reads only version ${MEMORIES_VERSION}.`);
  }
  if (!Array.isArray(input.memories)) return refused("This file has no list of facts.");
  if (!input.memories.length) return refused("This file has no facts.");
  if (input.memories.length > MAX_FACTS) return refused(`This file has more than ${MAX_FACTS} facts.`);
  const known = duplicateFinder(saved);
  const entries = input.memories.map((entry: unknown, index): ImportEntry => {
    const fact = factOf(entry);
    if (typeof fact === "string") return { state: "invalid", position: index + 1, reason: fact };
    const like = known.find(fact);
    if (like !== undefined) return { state: "duplicate", fact, like };
    known.add(fact);
    return { state: "new", fact };
  });
  return { ok: true, entries };
}

export async function readMemoryFile(file: Pick<Blob, "size" | "arrayBuffer">, saved: readonly Memory[]): Promise<MemoryImport> {
  if (file.size > MAX_MEMORY_FILE_MB * MB) return refused(`This file is larger than ${MAX_MEMORY_FILE_MB} MB.`);
  let content: string;
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    return refused("This file could not be read as text.");
  }
  return previewImport(content, saved);
}

export const countEntries = (entries: readonly ImportEntry[]): Readonly<Record<ImportEntry["state"], number>> => ({
  new: entries.filter(({ state }) => state === "new").length,
  duplicate: entries.filter(({ state }) => state === "duplicate").length,
  invalid: entries.filter(({ state }) => state === "invalid").length,
});
