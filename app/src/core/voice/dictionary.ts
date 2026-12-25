export const MAX_WORDS = 500;
const MAX_CHARS = 60;

/** agentd compares words in the same way, so "Type Script" and "TypeScript" are one entry on both sides. */
const keyOf = (word: string) => word.normalize("NFKC").toLowerCase().replace(/(?!#)[\s\p{P}]/gu, "");

/** Splits what was typed at commas and new lines. Throws when a word is too long to be one. */
export function readWords(input: string): readonly string[] {
  const words = input.normalize("NFC").split(/[,\n]/).map((word) => word.trim().replace(/\s+/g, " ")).filter(keyOf);
  const long = words.find((word) => word.length > MAX_CHARS);
  if (long) throw new Error(`"${long.slice(0, 20)}..." is longer than ${MAX_CHARS} characters.`);
  return words;
}

/** The words that come first win, so a personal spelling goes before a shared one. */
export function mergeWords(...lists: readonly (readonly string[])[]): readonly string[] {
  const merged = new Map<string, string>();
  for (const word of lists.flat()) if (!merged.has(keyOf(word))) merged.set(keyOf(word), word);
  return [...merged.values()];
}

/** A word that is added again takes its new spelling. */
export function withWords(words: readonly string[], added: readonly string[]): readonly string[] {
  const next = mergeWords([...added].reverse(), words);
  if (next.length > MAX_WORDS) throw new Error(`A dictionary holds up to ${MAX_WORDS} words.`);
  return next;
}

const PIECES = /\p{Lu}+(?!\p{Ll})|\p{Lu}?[\p{Ll}\p{M}]+|\p{N}+|[\p{Lo}\p{Lm}\p{M}]+|#|[^\s\p{P}]/gu;
const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

/** Speech models split names where the name itself has a seam: "type script" for "TypeScript", "wi fi" for "Wi-Fi". */
function patternOf(word: string): string {
  const pieces = [...word.matchAll(PIECES)];
  let end = 0;
  const parts = pieces.map((piece, at) => {
    const between = escaped(word.slice(end, piece.index));
    end = piece.index + piece[0].length;
    return (at === 0 ? between : `(?:${between && `${between}|`}[\\s.\\-])?`) + escaped(piece[0]);
  });
  const tail = escaped(word.slice(end));
  const isCased = (character: string | undefined) => character !== undefined && /[\p{Lu}\p{Ll}\p{N}]/u.test(character);
  return `${isCased(word[0]) ? "(?<![\\p{L}\\p{N}])" : ""}${parts.join("")}${tail}${isCased(word.at(-1)) ? "(?![\\p{L}\\p{N}])" : ""}`;
}

/** Writes each dictionary word the way it is spelled there. Words that only sound alike are left to the cleanup model. */
export function correctWith(words: readonly string[], transcript: string): string {
  if (words.length === 0) return transcript;
  const spelled = new Map(words.map((word) => [keyOf(word), word]));
  const longestFirst = [...words].sort((a, b) => b.length - a.length);
  return transcript.normalize("NFC").replace(new RegExp(longestFirst.map(patternOf).join("|"), "giu"), (heard) => spelled.get(keyOf(heard)) ?? heard);
}
