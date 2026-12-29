import type { VoiceCall } from '../voice/call-mode.js';

const FENCE = /```/g;
const PAUSE = /[.!?…。！？]+["'”’)\]]*\s+(?=\S)|\n+(?=\S)|([,;，；])[ \t]+(?=\S)/g;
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

  add(delta: string, mode?: VoiceCall): string[] {
    this.#text += delta;
    const found: string[] = [];
    const offset = this.#given;
    let safe: string | undefined;
    for (const { 0: { length }, 1: clause, index } of this.#text.slice(offset).matchAll(PAUSE)) {
      const end = offset + index + length;
      const part = this.#text.slice(this.#given, end);
      // Only split the opening phrase. Extra cuts can leave long pauses during local synthesis.
      if (clause && (mode !== 'offline' || this.#given > 0 || part.trim().split(/\s+/).length < 4 || /[[`]/.test(part))) continue;
      if (NOT_AN_END.test(part) || isInCode(this.#text.slice(0, end))) continue;
      // A possible secret in the next sentence need not hold up a safe sentence.
      safe ??= this.#redact(this.#text);
      if (!safe.startsWith(part, this.#given)) break;
      found.push(part);
      this.#given = end;
    }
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
