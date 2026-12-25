import type { Memory } from "./types";

interface Fact {
  readonly text: string;
  readonly subject?: string | null;
}

const SIMILAR_WORDS = 0.8;

/** Folded words that flip what a fact says. "don't" folds to "don" and "t". */
const NEGATIONS = new Set(["not", "no", "never", "t", "cannot", "without"]);

export const DUPLICATE_RULE = `Two facts about the same subject are near-duplicates when they match after ignoring capitals, punctuation and spacing, or when every word of one is in the other, they share at least ${SIMILAR_WORDS * 100}% of their words, and the extra words are not "not", "no" or "never".`;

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
  if (one.subject !== other.subject || !one.words.size || !other.words.size) return false;
  if (one.wording === other.wording) return true;
  const [fewer, more] = one.words.size <= other.words.size ? [one.words, other.words] : [other.words, one.words];
  const extra = [...more].filter((word) => !fewer.has(word));
  const contained = [...fewer].every((word) => more.has(word));
  return contained && !extra.some((word) => NEGATIONS.has(word)) && (2 * fewer.size) / (fewer.size + more.size) >= SIMILAR_WORDS;
}

const keyOf = ({ subject, wording }: Folded) => (wording ? `${subject}\n${wording}` : null);

/** Finds a known fact that is the same after folding. An import skips only these, so a reworded fact is never dropped unseen. */
export function duplicateFinder(among: readonly Fact[]) {
  const known = new Map<string, string>();
  const add = (fact: Fact) => {
    const key = keyOf(fold(fact));
    if (key !== null && !known.has(key)) known.set(key, fact.text);
  };
  among.forEach(add);
  return {
    find(fact: Fact): string | undefined {
      const key = keyOf(fold(fact));
      return key === null ? undefined : known.get(key);
    },
    add,
  };
}

/** A fact every Bot reads comes first, so keeping the first fact never takes a fact away from the other Bots. */
const keepFirst = (one: Memory, other: Memory) =>
  Number(one.scope !== null) - Number(other.scope !== null) || other.updatedAt.localeCompare(one.updatedAt) || other.id - one.id;

/** A fact joins every group it is alike with, so a group can hold facts that are alike only through a third one. */
export function duplicateGroups(memories: readonly Memory[]): Memory[][] {
  let groups: { memory: Memory; folded: Folded }[][] = [];
  for (const memory of memories) {
    const entry = { memory, folded: fold(memory) };
    const joined = groups.filter((group) => group.some(({ folded }) => alike(folded, entry.folded)));
    groups = [...groups.filter((group) => !joined.includes(group)), [...joined.flat(), entry]];
  }
  return groups.filter((group) => group.length > 1).map((group) => group.map(({ memory }) => memory).sort(keepFirst));
}
