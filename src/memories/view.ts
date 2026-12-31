import { canRead, type Reader } from './access.js';
import { RANK } from './settle.js';
import type { SourceKind } from './tables.js';
import type { MemoryCategory } from '../facts.js';
import type { Scope } from '../memory.js';

/** Rows as the database keeps them. */
export type FactRow = { id: number; text: string; category: MemoryCategory; subject: string | null; scope: Scope; createdAt: string; updatedAt: string; applies: string | null; key: string; shareRefused: number };
export type SourceRow = {
  id: number; memoryId: number; sessionId: string; callId: string; savedBy: Scope; kind: SourceKind | null; official: number; seq: number | null; passage: string | null; place: string | null;
  saidAt: string | null; endsOn: string | null; recheckOn: string | null; createdAt: string;
};
/** `other` replaced `fact`, for good or until its last day, or says something else than `fact`. */
export type RelationRow = { factId: number; otherId: number; sourceId: number; kind: 'replaced' | 'disagrees'; until: string | null; createdAt: string };
export type Tables = { facts: readonly FactRow[]; sources: readonly SourceRow[]; relations: readonly RelationRow[] };

/** A fact as one reader sees it on one day. */
export type Seen = FactRow & {
  kind: SourceKind | null; official: boolean; saidAt: string | null; endsOn: string | null; recheckOn: string | null;
  holds: boolean; replacement: RelationRow | undefined; disagreesWith: number | undefined; sources: readonly SourceRow[];
};

export const isOver = (day: string | null, today: string) => day !== null && day < today;
const latest = (days: readonly (string | null)[]) => (days.includes(null) ? null : ([...days].sort().at(-1) ?? null));
/** An unknown source counts like the user, so nothing weaker takes such a fact away. */
const standing = ({ kind }: SourceRow) => (kind === null ? RANK.said : RANK[kind]);

function groupBy<Row, Key>(rows: readonly Row[], keyOf: (row: Row) => Key): Map<Key, Row[]> {
  const groups = new Map<Key, Row[]>();
  for (const row of rows) {
    const group = groups.get(keyOf(row));
    if (group) group.push(row);
    else groups.set(keyOf(row), [row]);
  }
  return groups;
}

/**
 * What a reader sees. Null is the user, who sees every fact with the state it has for the Bots that read it: only a shared fact replaces a
 * shared one there. `isPublic` applies that to a Bot too, for comparing a new fact also with the shared ones that a private fact stands in for.
 */
export function seenBy(reader: Reader | null, { facts, sources, relations }: Tables, today: string, isPublic = reader === null): Seen[] {
  const sourcesOf = groupBy(sources, ({ memoryId }) => memoryId);
  const readable = new Map<number, FactRow>();
  const read = new Map<number, SourceRow[]>();
  for (const fact of facts) {
    const all = sourcesOf.get(fact.id) ?? [];
    // Every source has the scope of its fact. Without one, the fact is from before sources or from a test.
    const own = reader === null ? all : all.filter(({ savedBy }) => canRead(reader, { scope: fact.scope, savedBy }));
    if (reader === null || own.length > 0 || (all.length === 0 && canRead(reader, { scope: fact.scope, savedBy: null }))) {
      readable.set(fact.id, fact);
      read.set(fact.id, own);
    }
  }
  const relationsOf = groupBy(relations, ({ factId }) => factId);
  return [...readable.values()].map((fact) => {
    const own = read.get(fact.id) ?? [];
    // The strongest sources say how long a fact holds. A page that repeats the words of the user neither extends nor ends them.
    const strongest = own.filter((source) => standing(source) === Math.max(...own.map(standing)));
    const current = strongest.filter(({ endsOn, recheckOn }) => !isOver(endsOn, today) && !isOver(recheckOn, today));
    // After its time, a fact still says what it was.
    const live = current.length > 0 ? current : strongest;
    const best = [...live].sort((one, other) => Number(one.kind === null) - Number(other.kind === null) || other.official - one.official || (other.saidAt ?? '').localeCompare(one.saidAt ?? ''))[0];
    const counted = (relationsOf.get(fact.id) ?? []).filter(({ otherId, until }) => {
      const other = readable.get(otherId);
      return other !== undefined && !isOver(until, today) && (!isPublic || other.scope === null || other.scope === fact.scope);
    });
    // Words that came back later end a fact too, but another fact says more about why.
    const isSame = ({ otherId }: RelationRow) => Number(readable.get(otherId)?.key === fact.key);
    const replacement = counted.filter(({ kind }) => kind === 'replaced').sort((one, other) => isSame(one) - isSame(other) || Number(one.until !== null) - Number(other.until !== null) || one.createdAt.localeCompare(other.createdAt) || one.otherId - other.otherId)[0];
    return {
      ...fact, kind: best?.kind ?? null, official: best?.official === 1, saidAt: best?.saidAt ?? null, endsOn: latest(live.map(({ endsOn }) => endsOn)), recheckOn: latest(live.map(({ recheckOn }) => recheckOn)),
      holds: own.length === 0 || current.length > 0, replacement, disagreesWith: counted.find(({ kind }) => kind === 'disagrees')?.otherId, sources: own,
    };
  });
}

export const isCurrent = ({ holds, replacement }: Seen): boolean => holds && replacement === undefined;

/** Whether `one` holds at least as long as `other`. */
const holdsAsLong = (one: Seen, other: Seen) => one.endsOn === null || (other.endsOn !== null && one.endsOn >= other.endsOn);

/**
 * A Bot that reads a private and a shared copy of a fact sees one, the shared one unless its own holds longer. The user sees a private copy
 * only when no shared one covers it, and the copies of two Bots apart. `standsFor` leads from a hidden copy to the shown one.
 */
export function withoutCopies(current: readonly Seen[], isUser: boolean): { kept: Seen[]; standsFor: Map<number, number> } {
  const standsFor = new Map<number, number>();
  for (const copies of groupBy(current, ({ key }) => key).values()) {
    const [shared, ...sharedCopies] = copies.filter(({ scope }) => scope === null).sort((one, other) => (holdsAsLong(one, other) ? (holdsAsLong(other, one) ? one.id - other.id : -1) : 1));
    if (!shared) continue;
    for (const copy of sharedCopies) standsFor.set(copy.id, shared.id);
    for (const copy of copies.filter(({ scope }) => scope !== null)) {
      if (holdsAsLong(shared, copy)) standsFor.set(copy.id, shared.id);
      else if (!isUser) standsFor.set(shared.id, copy.id);
    }
  }
  return { kept: current.filter(({ id }) => !standsFor.has(id)), standsFor };
}
