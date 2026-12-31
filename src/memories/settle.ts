import { normalized, type MemoryCategory } from '../facts.js';
import type { SourceKind } from './tables.js';

export type Claim = { text: string; subject: string | null; category: MemoryCategory };
export type Standing = { category: MemoryCategory; kind: SourceKind | null; official: boolean; saidAt: string };

/** `both` keeps the two facts as they are. `mark` keeps them and notes that they disagree. */
export type Outcome = 'replace' | 'keep_saved' | 'mark' | 'both';

export const RANK: Record<SourceKind, number> = { said: 3, file: 2, web: 2, message: 2, guess: 1 };
const isOutside = (kind: SourceKind | null) => kind !== null && RANK[kind] === 2;
const isAboutTheWorld = ({ category }: Standing) => category === 'world' || category === 'workstream';

/** Settles two facts that cannot both be true. A fact with an unknown source never replaces another, and only the words of the user replace it. */
export function settle(next: Standing, saved: Standing): Outcome {
  if (next.kind === null) return saved.kind === 'guess' ? 'replace' : 'both';
  if (saved.kind === null && next.kind === 'guess') return 'both';
  const savedKind = saved.kind ?? 'said';
  const isUserAgainstOutside = (next.kind === 'said' && isOutside(savedKind)) || (savedKind === 'said' && isOutside(next.kind));
  if (isUserAgainstOutside && isAboutTheWorld(next) && isAboutTheWorld(saved)) return 'mark';
  const lead = RANK[next.kind] - RANK[savedKind] || (isOutside(next.kind) ? Number(next.official) - Number(saved.official) : 0);
  if (lead !== 0) return lead > 0 ? 'replace' : 'keep_saved';
  return next.saidAt >= saved.saidAt ? 'replace' : 'keep_saved';
}

const COMMON = new Set('a an and are as at be by for from has have in is it its my of on or the their they this to until user was were will with now not no'.split(' '));
const wordsOf = ({ text, subject }: Pick<Claim, 'text' | 'subject'>) =>
  new Set((normalized(`${subject ?? ''} ${text}`).match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).filter((word) => !COMMON.has(word)).map((word) => word.replace(/(?:ing|ed|es|s)$/, '')));

/** The few saved facts that could disagree with a new one: those that share a word with it or are about the same thing. */
export function similar<Fact extends Claim & { id: number }>(next: Claim, saved: readonly Fact[], limit: number): Fact[] {
  const words = wordsOf(next);
  const about = normalized(next.subject ?? '');
  return saved
    .map((fact) => ({ fact, shared: [...wordsOf(fact)].filter((word) => words.has(word)).length, isAboutSame: normalized(fact.subject ?? '') === about && (about !== '' || fact.category === next.category) }))
    .filter(({ shared, isAboutSame }) => shared > 0 || isAboutSame)
    .sort((one, other) => other.shared - one.shared || Number(other.isAboutSame) - Number(one.isAboutSame) || other.fact.id - one.fact.id)
    .slice(0, limit)
    .map(({ fact }) => fact);
}
