import type { Memory } from "./types";

interface Fact {
  readonly text: string;
  readonly subject?: string | null | undefined;
}

/** Share of distinct words two facts about the same subject must have in common (Dice coefficient) to count as near-duplicates. */
export const SIMILAR_WORDS = 0.8;

interface Folded {
  readonly subject: string;
  readonly wording: string;
  readonly words: ReadonlySet<string>;
}

const wordsOf = (text: string) => text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

function fold({ text, subject }: Fact): Folded {
  const words = wordsOf(text);
  return { subject: wordsOf(subject ?? "").join(" "), wording: words.join(" "), words: new Set(words) };
}

function alike(one: Folded, other: Folded): boolean {
  if (one.subject !== other.subject) return false;
  if (one.wording === other.wording) return true;
  const shared = [...one.words].filter((word) => other.words.has(word)).length;
  return (2 * shared) / (one.words.size + other.words.size) >= SIMILAR_WORDS;
}

export function duplicateOf<T extends Fact>(fact: Fact, among: readonly T[]): T | undefined {
  const folded = fold(fact);
  return among.find((each) => alike(fold(each), folded));
}

const newestFirst = (one: Memory, other: Memory) => other.updatedAt.localeCompare(one.updatedAt) || other.id - one.id;

/** A fact joins every group it is alike with, so a group can hold facts that are alike only through a third one. */
export function duplicateGroups(memories: readonly Memory[]): Memory[][] {
  let groups: { memory: Memory; folded: Folded }[][] = [];
  for (const memory of memories) {
    const entry = { memory, folded: fold(memory) };
    const joined = groups.filter((group) => group.some(({ folded }) => alike(folded, entry.folded)));
    groups = [...groups.filter((group) => !joined.includes(group)), [...joined.flat(), entry]];
  }
  return groups.filter((group) => group.length > 1).map((group) => group.map(({ memory }) => memory).sort(newestFirst));
}
