import { z } from 'zod';
import type { Db } from '../db.js';
import { oneLine, secretIn } from '../facts.js';
import type { Secrets } from '../secrets.js';

export const MAX_WORDS = 500;

/** Spellings that differ only in case, spaces and punctuation are one word. # is kept, so that C# and C stay apart. */
const keyOf = (word: string) => word.normalize('NFKC').toLowerCase().replace(/(?!#)[\s\p{P}]/gu, '');

export const Word = z
  .string()
  .transform((text) => oneLine(text.normalize('NFC')))
  .pipe(z.string().min(1).max(60).refine((word) => !word.includes(','), 'must not contain a comma').refine((word) => keyOf(word) !== '', 'must contain a letter, a number or a symbol'));
export const Words = z.array(Word).min(1).max(MAX_WORDS);

export class WordRefused extends Error {}

/** The words and names every voice transcript in this workspace is corrected with. */
export class Dictionary {
  readonly #db: Db;
  readonly #secrets: Secrets;

  constructor(db: Db, secrets: Secrets) {
    this.#db = db;
    this.#secrets = secrets;
  }

  list(): string[] {
    return this.#db.prepare<[], string>('SELECT word FROM dictionary_words ORDER BY word_key').pluck().all();
  }

  add(words: string[]): string[] {
    for (const word of words) {
      const found = secretIn(word) ?? (this.#secrets.redact(word) === word ? null : 'a saved secret');
      if (found) throw new WordRefused(`this looks like it contains ${found}. The dictionary never stores secrets or card numbers.`);
    }
    this.#db.transaction(() => {
      const save = this.#db.prepare('INSERT INTO dictionary_words (word_key, word) VALUES (?, ?) ON CONFLICT (word_key) DO UPDATE SET word = excluded.word');
      for (const word of words) save.run(keyOf(word), word);
      if (this.list().length > MAX_WORDS) throw new WordRefused(`the dictionary holds at most ${MAX_WORDS} words. Remove some first.`);
    }).immediate();
    return this.list();
  }

  remove(word: string): boolean {
    return this.#db.prepare('DELETE FROM dictionary_words WHERE word_key = ?').run(keyOf(word)).changes > 0;
  }
}
