const FENCE = /```/g;
const PAUSE = /[.!?…。！？]+["'”’)\]]*\s+(?=\S)|\n+(?=\S)/g;
/** A period after one of these, after one letter, or after the number of a list item does not end a sentence. */
const NOT_AN_END = /(?:^|\s)(?:Dr|Mr|Mrs|Ms|Prof|St|vs|etc|approx|e\.g|i\.e|No|\p{L}|\d+)\.\s+$/iu;

const isInCode = (text: string) => (text.match(FENCE)?.length ?? 0) % 2 === 1;

/** Cuts a reply into sentences while the model still writes it. A sentence is given only when more text follows it, so its end is certain. */
export class Sentences {
  readonly #redact: (text: string) => string;
  #text = '';
  #given = 0;

  constructor(redact: (text: string) => string) {
    this.#redact = redact;
  }

  add(delta: string): string[] {
    this.#text += delta;
    // A secret can still be incomplete. Once one is visible, the rest waits for the committed reply, which is redacted.
    if (this.#redact(this.#text) !== this.#text) return [];
    const found: string[] = [];
    for (const { 0: { length }, index } of this.#text.slice(this.#given).matchAll(PAUSE)) {
      const start = this.#given + found.reduce((sum, part) => sum + part.length, 0);
      const end = this.#given + index + length;
      const part = this.#text.slice(start, end);
      if (NOT_AN_END.test(part) || isInCode(this.#text.slice(0, end))) continue;
      found.push(part);
    }
    this.#given += found.reduce((sum, part) => sum + part.length, 0);
    return found;
  }

  /** The part of the committed reply that `add` has not given, and a clean start for the next reply. */
  finish(committed: string): string {
    const given = this.#text.slice(0, this.#given);
    let same = 0;
    while (same < given.length && given[same] === committed[same]) same++;
    this.#text = '';
    this.#given = 0;
    return committed.slice(same);
  }
}
