import type { Secrets } from '../secrets.js';

/** What the recorder hears. `start` and `end` are milliseconds since the recording began. */
export type Caption = { id: number; speaker: 'You' | 'Others'; text: string; start: number; end: number };
/** `isShared` is false for words that were said while the call stayed on this computer. No model may ever see them. */
export type Line = Caption & { isShared: boolean };
/** The only lines that code which asks a model accepts. `sharedOf` is the one way to get them. */
export type SharedLine = Line & { isShared: true };
export const sharedOf = (lines: readonly Line[]) => lines.filter((line): line is SharedLine => line.isShared);

/** An eight-hour call has about half of this. */
const MAX_TEXT = 1_000_000;
const MAX_LINES = 20_000;

export const clock = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  const two = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  return `${hours ? `${hours}:${two(Math.floor(seconds / 60) % 60)}` : Math.floor(seconds / 60)}:${two(seconds % 60)}`;
};

/** The words of one call in the order in which they were said. A line with a known id replaces the earlier one. */
export class Transcript {
  readonly #lines: Map<number, Line>;
  readonly #secrets: Pick<Secrets, 'redact'>;
  #size = 0;
  isFull = false;

  constructor(secrets: Pick<Secrets, 'redact'>, lines: readonly Line[] = []) {
    this.#secrets = secrets;
    this.#lines = new Map(lines.map((line) => [line.id, line]));
    for (const { text } of lines) this.#size += text.length;
  }

  get count() {
    return this.#lines.size;
  }

  add(caption: Caption, isShared: boolean): void {
    const text = this.#secrets.redact(caption.text).trim();
    if (!text) return;
    const previous = this.#lines.get(caption.id);
    const size = this.#size + text.length - (previous?.text.length ?? 0);
    if (size > MAX_TEXT || (!previous && this.count >= MAX_LINES)) {
      this.isFull = true;
      return;
    }
    this.#size = size;
    // A sentence that began in private stays private when its second half arrives later.
    this.#lines.set(caption.id, { ...caption, text, isShared: isShared && previous?.isShared !== false });
  }

  /** Nothing that was said up to now may reach a model any more. */
  withhold(): void {
    for (const [id, line] of this.#lines) this.#lines.set(id, { ...line, isShared: false });
  }

  lines(): Line[] {
    return [...this.#lines.values()].sort((a, b) => a.start - b.start || a.id - b.id);
  }

  recent(count = 3): Line[] {
    return this.lines().slice(-count);
  }
}
