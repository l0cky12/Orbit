import type { Memory } from "./types";

interface Fact {
  readonly text: string;
  readonly subject?: string | null;
}

const SIMILAR_WORDS = 0.8;

export const DUPLICATE_RULE = `Two facts about the same subject are near-duplicates when they match after ignoring capitals, punctuation and spacing, or when every word of one is in the other and they share at least ${SIMILAR_WORDS * 100}% of their words.`;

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

/** Requiring every word of one fact in the other keeps a swapped word ("short" for "long") from matching. */
function alike(one: Folded, other: Folded): boolean {
  if (one.subject !== other.subject) return false;
  if (one.wording === other.wording) return true;
  const shared = [...one.words].filter((word) => other.words.has(word)).length;
  const contained = shared === Math.min(one.words.size, other.words.size);
  return contained && (2 * shared) / (one.words.size + other.words.size) >= SIMILAR_WORDS;
}

/** Folds each known fact once, so a long file checked against many saved facts stays fast. */
export function duplicateFinder(among: readonly Fact[]) {
  const known = among.map((fact) => ({ text: fact.text, folded: fold(fact) }));
  return {
    find(fact: Fact): string | undefined {
      const folded = fold(fact);
      return known.find((each) => alike(each.folded, folded))?.text;
    },
    add(fact: Fact) {
      known.push({ text: fact.text, folded: fold(fact) });
    },
  };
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
