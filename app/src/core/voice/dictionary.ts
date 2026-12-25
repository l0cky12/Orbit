export const MAX_WORDS = 500;
const MAX_CHARS = 60;

const keyOf = (word: string) => word.normalize("NFKC").toLowerCase().replace(/(?!#)[\s\p{P}]/gu, "");

export function readWords(input: string): readonly string[] {
  const words = input.normalize("NFC").split(/[,\n]/).map((word) => word.trim().replace(/\s+/g, " ")).filter(keyOf);
  const long = words.find((word) => word.length > MAX_CHARS);
  if (long) throw new Error(`"${long.slice(0, 20)}..." is longer than ${MAX_CHARS} characters.`);
  return words;
}

export function mergeWords(...lists: readonly (readonly string[])[]): readonly string[] {
  const merged = new Map<string, string>();
  for (const word of lists.flat()) if (!merged.has(keyOf(word))) merged.set(keyOf(word), word);
  return [...merged.values()];
}

export function withWords(words: readonly string[], added: readonly string[]): readonly string[] {
  const next = mergeWords([...added].reverse(), words);
  if (next.length > MAX_WORDS) throw new Error(`A dictionary holds up to ${MAX_WORDS} words.`);
  return next;
}

const PIECES = /\p{Lu}+(?!\p{Ll})|\p{Lu}?[\p{Ll}\p{M}]+|\p{N}+|[\p{Lo}\p{Lm}\p{M}]+|#|[^\s\p{P}]/gu;
const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

/** Each separator has only one way to match. With two, a near match of a long name takes exponential time. */
const seamOf = (between: string) => (between.length > 1 ? `(?:${escaped(between)}|[\\s.\\-])?` : `[${escaped(between)}\\s.\\-]?`);

/** Speech models split names where the name itself has a seam: "type script" for "TypeScript", "wi fi" for "Wi-Fi". */
function patternOf(word: string): string {
  const pieces = [...word.matchAll(PIECES)];
  let end = 0;
  const parts = pieces.map((piece, at) => {
    const between = word.slice(end, piece.index);
    end = piece.index + piece[0].length;
    return (at === 0 ? escaped(between) : seamOf(between)) + escaped(piece[0]);
  });
  const tail = escaped(word.slice(end));
  const isCased = (character: string | undefined) => character !== undefined && /[\p{Lu}\p{Ll}\p{N}]/u.test(character);
  return `${isCased(word[0]) ? "(?<![\\p{L}\\p{N}])" : ""}${parts.join("")}${tail}${isCased(word.at(-1)) ? "(?![\\p{L}\\p{N}])" : ""}`;
}

const anyOf = (words: readonly string[]) => new RegExp([...words].sort((a, b) => b.length - a.length).map(patternOf).join("|"), "giu");

export const wordsIn = (words: readonly string[], text: string): readonly string[] =>
  words.length === 0 ? [] : [...new Set(text.match(anyOf(words)))];

/** The first spelling of a word wins, but every spelling is recognized. */
export function correctWith(words: readonly string[], transcript: string): string {
  if (words.length === 0) return transcript;
  const spelled = new Map(mergeWords(words).map((word) => [keyOf(word), word]));
  return transcript.normalize("NFC").replace(anyOf(words), (heard) => spelled.get(keyOf(heard)) ?? heard);
}
