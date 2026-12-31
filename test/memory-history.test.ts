import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, it } from 'vitest';
import { openDatabase } from '../src/db.js';
import { hasTracedFacts } from '../src/home/snapshot.js';
import { findConflicts } from '../src/memories/checks.js';
import { saveSettled } from '../src/memories/sharing.js';
import { settle, similar } from '../src/memories/settle.js';
import { MemoryChanged, MemoryStore, type Evidence, type Fact, type Memory } from '../src/memory.js';
import { Secrets } from '../src/secrets.js';
import { closeLater, makeHome } from './helpers.js';

const PIP = 'bot-pip';
const FERN = 'bot-fern';
const texts = (memories: Memory[]) => memories.map(({ text }) => text);
const said = (saidAt: string): Evidence => ({ kind: 'said', saidAt });

function rig({ at = '2026-06-01', shared = [] as string[], budget = 8_000 } = {}) {
  const path = join(makeHome().path, 'agentd.sqlite');
  const db = closeLater(openDatabase(path));
  const clock = { now: new Date(`${at}T12:00:00`) };
  const others = new Set(shared);
  const store = new MemoryStore(db, new Secrets({}), budget, { isShared: (bot) => others.has(bot), now: () => clock.now });
  let calls = 0;
  /** Saves as a Bot. `conflicts` stands for what the model check found. */
  const save = (bot: string | null, fact: Fact | string, { share = true, evidence, conflicts = [] }: { share?: boolean; evidence?: Evidence; conflicts?: number[] } = {}) => {
    const callId = `call-${++calls}`;
    const given = typeof fact === 'string' ? { text: fact, category: 'user_profile' as const } : fact;
    const reader = bot;
    const saved = store.save(given, { sessionId: `chat-${bot}`, callId, scope: share ? null : bot, savedBy: bot, evidence: evidence ?? said(clock.now.toISOString()) }, { conflicts, version: store.version(reader) });
    return { ...saved, callId, sessionId: `chat-${bot}` };
  };
  return { path, db, store, save, others, on: (day: string) => void (clock.now = new Date(`${day}T12:00:00`)) };
}

describe('where a fact comes from', () => {
  it('keeps every source when a fact is saved again', ({ expect }) => {
    const { store, save } = rig();
    const { memory } = save(PIP, 'Works until 5', { evidence: { kind: 'said', seq: 4, passage: 'I work until 5', saidAt: '2026-05-01T09:00:00.000Z' } });
    expect(save(FERN, 'works until 5.').memory.id).toBe(memory.id);
    expect(store.sources()).toMatchObject([{ memoryId: memory.id, savedBy: PIP, seq: 4, passage: 'I work until 5' }, { memoryId: memory.id, savedBy: FERN }]);
  });

  it('keeps the sources of private copies when the fact is shared, and shows each only to its own Bot', ({ expect }) => {
    const { store, save } = rig();
    save(PIP, 'Likes maps', { share: false, evidence: { kind: 'said', passage: 'maps, between us' } });
    save(FERN, 'Likes maps', { share: false });
    const { memory } = save(FERN, 'Likes maps');
    expect(store.list()).toMatchObject([{ id: memory.id, scope: null }]);
    expect(store.sources()).toHaveLength(3);
    expect(store.sources('bot-other').map(({ savedBy }) => savedBy)).toEqual([FERN]);
    expect(JSON.stringify(store.sources(FERN))).not.toContain('between us');
    expect(store.history()).toEqual([]);
  });

  it('does not open the chat of a Bot that privately saves a fact everybody has', ({ expect }) => {
    const { store, save } = rig();
    save(PIP, 'Likes tea');
    save(FERN, 'Likes tea', { share: false, evidence: { kind: 'said', passage: 'just for you' } });
    expect(store.sources(PIP)).toHaveLength(1);
    expect(store.sources(FERN)).toHaveLength(2);
  });

  it('gives older facts the source that the database already names', ({ expect }) => {
    const path = join(makeHome().path, 'agentd.sqlite');
    const db = openDatabase(path);
    const event = (session: string, kind: string, body: object) => db.prepare('INSERT INTO events (session_id, kind, body, created_at) VALUES (?, ?, ?, ?)').run(session, kind, JSON.stringify({ kind, ...body }), '2026-01-01');
    event('chat', 'session_created', { title: '', origin: { kind: 'chat' } });
    event('chat', 'turn_started', { turnId: '1', text: '', persona: { id: PIP, instructions: '' } });
    // What a version 14 database looks like.
    db.exec('DROP TABLE memory_sources; DROP TABLE memory_relations; DROP INDEX memories_by_fact');
    for (const column of ['applies', 'share_refused']) db.exec(`ALTER TABLE memories DROP COLUMN ${column}`);
    db.exec(`CREATE UNIQUE INDEX one_memory_per_fact_in_scope ON memories (COALESCE(scope, ''), fact_key)`);
    const old = db.prepare("INSERT INTO memories (text, session_id, call_id, created_at, updated_at, fact_key, scope) VALUES (?, ?, ?, '2026-01-01', '2026-01-01', ?, ?)");
    old.run('likes tea', 'chat', 'a', '\nlikes tea', null);
    old.run('likes maps', 'chat', 'b', '\nlikes maps', FERN);
    old.run('typed', 'api', 'c', '\ntyped', null);
    db.pragma('user_version = 14');
    db.close();

    const upgraded = closeLater(openDatabase(path));
    const store = new MemoryStore(upgraded, new Secrets({}), 8_000);
    expect(store.list()).toMatchObject([{ text: 'likes tea', scope: null }, { text: 'likes maps', scope: FERN }, { text: 'typed', scope: null }]);
    expect(store.list().every((memory) => !('kind' in memory) && !('saidAt' in memory) && !('endsOn' in memory))).toBe(true);
    expect(store.sources()).toMatchObject([{ callId: 'a', savedBy: PIP }, { callId: 'b', savedBy: FERN }, { callId: 'c', savedBy: null }]);
  });

  it('hides a secret in a source that was saved before the secret', ({ expect }) => {
    const { db, save } = rig();
    save(PIP, 'Likes tea', { evidence: { kind: 'web', passage: 'violet-otter tea', place: 'https://x.example/violet-otter' } });
    const later = new MemoryStore(db, new Secrets({ DEMO: 'violet-otter' }), 8_000);
    expect(JSON.stringify(later.sources())).not.toContain('violet-otter');
  });
});

describe('facts that disagree', () => {
  const me = { category: 'user_profile' as const, official: false, saidAt: '2026-05-01' };
  const world = { ...me, category: 'world' as const };
  it.each([
    ['the newest words of the user', { ...me, kind: 'said', saidAt: '2026-06-01' }, { ...me, kind: 'said' }, 'replace'],
    ['an old statement saved late', { ...me, kind: 'said', saidAt: '2026-04-01' }, { ...me, kind: 'said' }, 'keep_saved'],
    ['the user over a guess', { ...me, kind: 'said', saidAt: '2026-04-01' }, { ...me, kind: 'guess' }, 'replace'],
    ['a newer guess under the user', { ...me, kind: 'guess', saidAt: '2026-06-01' }, { ...me, kind: 'said' }, 'keep_saved'],
    ['a file over a guess', { ...world, kind: 'file' }, { ...world, kind: 'guess', saidAt: '2026-06-01' }, 'replace'],
    ['a newer file about the user', { ...me, kind: 'file', saidAt: '2026-06-01' }, { ...me, kind: 'said' }, 'keep_saved'],
    ['a page against the user about the world', { ...world, kind: 'web', saidAt: '2026-06-01', official: true }, { ...world, kind: 'said' }, 'mark'],
    ['the user against a page about the world', { ...world, kind: 'said', saidAt: '2026-06-01' }, { ...world, kind: 'web' }, 'mark'],
    ['an official page over a newer other page', { ...world, kind: 'web', official: true, saidAt: '2026-04-01' }, { ...world, kind: 'web' }, 'replace'],
    ['a newer page over an older one', { ...world, kind: 'web', saidAt: '2026-06-01' }, { ...world, kind: 'web' }, 'replace'],
    ['the user over a fact with an unknown source', { ...me, kind: 'said', saidAt: '2026-06-01' }, { ...me, kind: null }, 'replace'],
    ['a fact with an unknown source', { ...me, kind: null, saidAt: '2026-06-01' }, { ...me, kind: 'said' }, 'both'],
  ] as const)('settles %s', (_, next, saved, wanted) => {
    if (settle(next, saved) !== wanted) throw new Error(`got ${settle(next, saved)}`);
  });

  it('goes from 5 to 3 and back to 5, and keeps a true history', ({ expect }) => {
    const { store, save, on } = rig({ at: '2026-03-01' });
    const five = save(PIP, 'Works until 5').memory;
    on('2026-06-01');
    const three = save(FERN, 'Works until 3', { conflicts: [five.id] });
    expect(three.replaced).toMatchObject([{ id: five.id }]);
    expect(texts(store.list(PIP))).toEqual(['Works until 3']);
    expect(store.section(PIP)).not.toContain('until 5');
    expect(store.search({ query: 'works' }, PIP)).toHaveLength(1);
    on('2026-09-01');
    const again = save(PIP, 'Works until 5', { conflicts: [three.memory.id] }).memory;
    expect(texts(store.list(FERN))).toEqual(['Works until 5']);
    expect(store.history()).toMatchObject([{ id: three.memory.id, replacedBy: again.id }, { id: five.id, replacedBy: three.memory.id }]);
  });

  it('puts an old statement that is saved late into the history', ({ expect }) => {
    const { store, save } = rig();
    const newer = save(PIP, 'Works until 3', { evidence: said('2026-05-20T09:00:00.000Z') }).memory;
    const late = save(FERN, 'Works until 5', { evidence: said('2026-03-01T09:00:00.000Z'), conflicts: [newer.id] });
    expect(late.newer).toMatchObject({ id: newer.id });
    expect(texts(store.list())).toEqual(['Works until 3']);
    expect(store.history()).toMatchObject([{ text: 'Works until 5', replacedBy: newer.id }]);
  });

  it('uses a temporary fact until its last day, then the earlier one again', ({ expect }) => {
    const { store, save, on } = rig({ at: '2026-06-01' });
    const usual = save(PIP, 'Works until 5').memory;
    save(PIP, { text: 'Works until 3', category: 'user_profile', endsOn: '2026-06-05' }, { conflicts: [usual.id] });
    on('2026-06-05');
    expect(texts(store.list(FERN))).toEqual(['Works until 3']);
    expect(store.section(FERN)).toContain('- Works until 3 [until 2026-06-05]');
    on('2026-06-06');
    expect(texts(store.list(FERN))).toEqual(['Works until 5']);
    expect(texts(store.history())).toEqual(['Works until 3']);
    // The same temporary fact a month later is a new one.
    on('2026-07-06');
    expect(save(PIP, { text: 'Works until 3', category: 'user_profile', endsOn: '2026-07-10' }, { conflicts: [usual.id] }).isNew).toBe(true);
    expect(texts(store.list())).toEqual(['Works until 3']);
    on('2026-07-11');
    expect(texts(store.list())).toEqual(['Works until 5']);
  });

  it('lets a temporary fact change without losing the usual one', ({ expect }) => {
    const { store, save, on } = rig();
    const usual = save(PIP, 'Works until 5').memory;
    const first = save(PIP, { text: 'Works until 3', category: 'user_profile', endsOn: '2026-06-05' }, { conflicts: [usual.id] }).memory;
    const second = save(PIP, { text: 'Works until 2', category: 'user_profile', endsOn: '2026-06-04' }, { conflicts: [first.id] });
    expect(texts(store.list())).toEqual(['Works until 2']);
    expect(store.undoShare(second.sessionId, second.callId)).toMatchObject({ scope: PIP });
    expect(texts(store.list(FERN))).toEqual(['Works until 3']);
    on('2026-06-08');
    expect(texts(store.list(FERN))).toEqual(['Works until 5']);
  });

  it('stops using an outside fact after its recheck day', ({ expect }) => {
    const { store, save, on } = rig();
    save(PIP, { text: 'Closes at 9', subject: 'Harbor Store', recheckOn: '2026-07-01' }, { evidence: { kind: 'web' } });
    on('2026-07-01');
    expect(texts(store.list())).toEqual(['Closes at 9']);
    on('2026-07-02');
    expect(store.section(PIP)).toBe('');
    expect(texts(store.history())).toEqual(['Closes at 9']);
  });

  it('keeps both and marks them when a page contradicts the user about the world', ({ expect }) => {
    const { store, save } = rig();
    const mine = save(PIP, { text: 'Closes at 9', subject: 'Harbor Store' }).memory;
    const theirs = save(FERN, { text: 'Closes at 8', subject: 'Harbor Store' }, { evidence: { kind: 'web' }, conflicts: [mine.id] }).memory;
    expect(theirs.disagreesWith).toBe(mine.id);
    expect(store.section(PIP)).toContain('- Harbor Store: Closes at 9\n- Harbor Store: Closes at 8 [from a web page; disagrees with another line here]');
    store.remove(mine.id);
    expect(store.list()[0]).not.toHaveProperty('disagreesWith');
  });

  it('keeps a fact for one situation next to the general one', ({ expect }) => {
    const { store, save } = rig();
    save(PIP, { text: 'Wants short answers', category: 'behavior' });
    save(PIP, { text: 'Wants short answers', category: 'behavior', applies: 'chat on the phone' });
    save(PIP, { text: 'Wants a lot of detail', category: 'behavior', applies: 'research' });
    expect(store.list()).toHaveLength(3);
    expect(store.section(FERN)).toContain('- Wants a lot of detail [only for: research]');
  });

  it('uses a private fact only in its own Bot and changes nothing for the others', ({ expect }) => {
    const { store, save } = rig();
    const shared = save(PIP, 'Works until 5').memory;
    const before = store.list(FERN);
    save(PIP, 'Works until 3', { share: false, conflicts: [shared.id] });
    expect(texts(store.list(PIP))).toEqual(['Works until 3']);
    expect(store.list(FERN)).toEqual(before);
    expect(store.history(FERN)).toEqual([]);
  });

  it('lets a shared fact replace the older private one of the same Bot, not that of another', ({ expect }) => {
    const { store, save, on } = rig();
    const mine = save(PIP, 'Works until 5', { share: false }).memory;
    save(FERN, 'Works until 4', { share: false });
    on('2026-06-02');
    save(PIP, 'Works until 3', { conflicts: [mine.id] });
    expect(texts(store.list(PIP))).toEqual(['Works until 3']);
    expect(texts(store.list(FERN))).toEqual(['Works until 4', 'Works until 3']);
  });

  it('refuses to settle against facts that changed since the check', ({ expect }) => {
    const { store, save } = rig();
    const five = save(PIP, 'Works until 5').memory;
    const version = store.version(FERN);
    save(PIP, 'Works until 4', { conflicts: [five.id] });
    expect(() => store.save({ text: 'Works until 3' }, { sessionId: 's', callId: 'x', scope: null, savedBy: FERN }, { conflicts: [five.id], version })).toThrow(MemoryChanged);
  });

  it('leaves one correct answer when two Bots save at the same moment', async ({ expect }) => {
    const { store } = rig();
    store.save({ text: 'Works until 5', category: 'user_profile' }, { sessionId: 'api', callId: 'a', scope: null, evidence: said('2026-01-01') });
    let waiting = 2;
    let open = () => {};
    const both = new Promise<void>((resolve) => (open = resolve));
    // Every fact about working hours conflicts. Both first checks finish before either Bot saves.
    const ask = async (_: string, input: unknown) => {
      const { saved } = input as { saved: { n: number }[] };
      if (--waiting === 0) open();
      await both;
      return JSON.stringify({ conflict: saved.map(({ n }) => n) });
    };
    const from = (bot: string, day: string) => ({ sessionId: bot, callId: bot, scope: null, savedBy: bot, evidence: said(day) });
    await Promise.all([
      saveSettled(store, { text: 'Works until 3', category: 'user_profile' }, from(PIP, '2026-06-02'), ask),
      saveSettled(store, { text: 'Works until 4', category: 'user_profile' }, from(FERN, '2026-06-01'), ask),
    ]);
    expect(texts(store.list())).toEqual(['Works until 3']);
    expect(texts(store.history()).sort()).toEqual(['Works until 4', 'Works until 5']);
  });

  it('keeps every fact when the check fails or names a fact that is not there', async ({ expect }) => {
    const { store, save } = rig();
    save(PIP, 'Works until 5');
    for (const [index, ask] of [async () => 'no JSON', async () => '{"conflict":[7]}', () => Promise.reject(new Error('away'))].entries()) {
      await saveSettled(store, { text: `Works until ${index + 1}`, category: 'user_profile' }, { sessionId: 's', callId: String(index), scope: null, evidence: { kind: 'said' } }, ask);
    }
    expect(store.list()).toHaveLength(4);
  });

  it('asks no model when nothing is similar', async ({ expect }) => {
    const { store, save } = rig();
    save(PIP, { text: 'Closes at 9', subject: 'Harbor Store' });
    const ask = () => Promise.reject(new Error('asked'));
    expect(similar({ text: 'Likes tea', subject: null, category: 'user_profile' }, store.list(), 8)).toEqual([]);
    expect(await findConflicts(ask, { text: 'Likes tea', subject: null, category: 'user_profile' }, store.list())).toEqual([]);
  });
});

describe('taking a share back', () => {
  it('makes the fact private again and brings back what it replaced', ({ expect }) => {
    const { store, save } = rig();
    const five = save(PIP, 'Works until 5').memory;
    const { memory, sessionId, callId } = save(FERN, 'Works until 3', { conflicts: [five.id] });
    expect(store.undoShare(sessionId, callId)).toMatchObject({ id: memory.id, scope: FERN });
    expect(texts(store.list(PIP))).toEqual(['Works until 5']);
    expect(texts(store.list(FERN))).toEqual(['Works until 3']);
    expect(store.refused(FERN)).toMatchObject([{ id: memory.id }]);
    expect(store.undoShare(sessionId, callId)).toBeNull();
    expect(store.sources(PIP).map(({ savedBy }) => savedBy)).toEqual([PIP]);
  });

  it('gives a shared copy back to the private fact it came from', ({ expect }) => {
    const { store, save } = rig();
    const mine = save(PIP, 'Likes maps', { share: false }).memory;
    save(FERN, 'Likes maps', { share: false });
    const { sessionId, callId } = save(PIP, 'Likes maps');
    expect(store.undoShare(sessionId, callId)).toMatchObject({ id: mine.id, scope: PIP });
    expect(store.list().map(({ scope }) => scope)).toEqual([PIP, FERN]);
    expect(store.sources(PIP)).toHaveLength(2);
  });

  it('keeps a fact shared that another Bot or the user shared too', ({ expect }) => {
    const { store, save } = rig();
    save(PIP, 'Likes tea');
    const second = save(FERN, 'Likes tea');
    expect(store.undoShare(second.sessionId, second.callId)).toMatchObject({ scope: null });
    expect(texts(store.list('bot-other'))).toEqual(['Likes tea']);
  });

  it('cannot give a fact that the user typed to one Bot', ({ expect }) => {
    const { store } = rig();
    const { memory } = store.save({ text: 'Likes tea' }, { sessionId: 'api', callId: '1', scope: null, evidence: { kind: 'said' } });
    expect(store.makePrivate(memory.id)).toBeNull();
    expect(store.list()).toHaveLength(1);
  });
});

describe('deleting and editing', () => {
  it('deletes a fact with its history and sources', ({ expect }) => {
    const { db, store, save } = rig();
    const five = save(PIP, 'Works until 5').memory;
    const four = save(PIP, 'Works until 4', { conflicts: [five.id] }).memory;
    const three = save(PIP, 'Works until 3', { conflicts: [four.id] }).memory;
    save(PIP, 'Likes tea');
    expect(store.remove(three.id)).toBe(true);
    expect(texts(store.list())).toEqual(['Likes tea']);
    expect(store.history()).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) FROM memory_sources').pluck().get()).toBe(1);
    expect(store.remove(three.id)).toBe(false);
  });

  it('brings the usual fact back when a temporary one is deleted', ({ expect }) => {
    const { store, save } = rig();
    const usual = save(PIP, 'Works until 5').memory;
    const temporary = save(PIP, { text: 'Works until 3', endsOn: '2026-06-05' }, { conflicts: [usual.id] }).memory;
    store.remove(temporary.id);
    expect(texts(store.list())).toEqual(['Works until 5']);
  });

  it('edits the words in place and keeps who reads the fact and where it came from', ({ expect }) => {
    const { store, save } = rig();
    const { memory } = save(PIP, 'Likes tee', { share: false });
    expect(store.edit(memory.id, { text: 'Likes tea', category: 'user_profile' }, 'edit-1')).toMatchObject({ id: memory.id, text: 'Likes tea', scope: PIP });
    expect(store.list(FERN)).toEqual([]);
    expect(store.sources()).toMatchObject([{ savedBy: PIP }, { sessionId: 'api', savedBy: null, scope: PIP }]);
    expect(store.edit(999, { text: 'x' }, 'edit-2')).toBeNull();
  });

  it('joins an edited fact with one that already says the same', ({ expect }) => {
    const { store, save } = rig();
    const kept = save(PIP, 'Likes tea').memory;
    const { memory } = save(FERN, 'Likes tee');
    expect(store.edit(memory.id, { text: 'likes tea.' }, 'edit')?.id).toBe(kept.id);
    expect(store.list()).toHaveLength(1);
    expect(store.sources().map(({ memoryId }) => memoryId)).toEqual([kept.id, kept.id, kept.id]);
  });

  it('makes room for a fact that replaces another when memory is full', ({ expect }) => {
    const { store, save } = rig({ budget: 15 });
    const old = save(PIP, 'Works until five every day').memory;
    expect(() => save(PIP, 'Likes tea and also likes maps')).toThrow(/memory is full/);
    expect(save(PIP, 'Works until three every day', { conflicts: [old.id] }).isNew).toBe(true);
    expect(store.list()).toHaveLength(1);
  });
});

describe('a Bot that another person can use', () => {
  it('shares nothing with the private Bots, and they share nothing with it, in either direction', ({ expect }) => {
    const { store, save, others } = rig();
    save(PIP, 'Takes insulin at 8');
    save(FERN, 'Lives in Portland');
    const home = save(PIP, 'Works until 5').memory;
    save(PIP, 'Works until 4', { conflicts: [home.id] });
    others.add(FERN);
    // It keeps what it saved itself, and stops reading the rest: facts, history, sources and what a new fact is compared with.
    expect(texts(store.list(FERN))).toEqual(['Lives in Portland']);
    expect(store.section(FERN)).not.toMatch(/insulin|Works/);
    expect(store.search({ query: 'works insulin' }, FERN)).toEqual([]);
    expect(store.history(FERN)).toEqual([]);
    expect(store.sources(FERN).every(({ savedBy }) => savedBy === FERN)).toBe(true);
    expect(texts(store.comparable(FERN))).toEqual(['Lives in Portland']);
    expect(() => store.find({ text: 'Works until 4' }, FERN)).toThrow(/no saved fact/);
    // What it saves from now on stays with it, also when a caller asks to share.
    expect(store.mayShare(FERN)).toBe(false);
    expect(() => save(FERN, 'Likes rowing')).toThrow(/cannot share/);
    save(FERN, 'Likes rowing', { share: false });
    expect(JSON.stringify([store.list(PIP), store.history(PIP)])).not.toContain('rowing');
    // The chat behind a fact that it shared earlier is closed too.
    expect(texts(store.list(PIP))).toContain('Lives in Portland');
    expect(store.sources(PIP).some(({ savedBy }) => savedBy === FERN)).toBe(false);
  });

  it('keeps its own fact when a private Bot replaces it for the others', ({ expect }) => {
    const { store, save, others } = rig();
    const portland = save(FERN, 'Lives in Portland').memory;
    others.add(FERN);
    save(PIP, 'Lives in Chicago', { conflicts: [portland.id] });
    expect(texts(store.list(PIP))).toEqual(['Lives in Chicago']);
    expect(texts(store.list(FERN))).toEqual(['Lives in Portland']);
  });
});

it('shows a fact once, also when another program wrote it twice', ({ expect }) => {
  const { path, store, save } = rig();
  save(PIP, 'Likes tea');
  const other = closeLater(new Database(path));
  other.exec("INSERT INTO memories (text, session_id, call_id, created_at, fact_key) SELECT text, 'x', 'y', created_at, fact_key FROM memories");
  expect(texts(store.list(PIP))).toEqual(['Likes tea']);
  expect(texts(store.list())).toEqual(['Likes tea']);
});

const until = (text: string, endsOn: string): Fact => ({ text, category: 'user_profile', endsOn });
const atGym = (text: string, more: Partial<Fact> = {}): Fact => ({ text, subject: 'Gym', category: 'world', ...more });
const fromWeb: Evidence = { kind: 'web', place: 'https://gym.example', saidAt: '2026-06-01T00:00:00.000Z' };

describe('how long a fact holds when it has several sources', () => {
  it('ends with the last statement of the user, in either order', ({ expect }) => {
    for (const first of ['usual', 'temporary']) {
      const { store, save, on } = rig();
      const facts = [['usual', 'Works from home'], ['temporary', until('Works from home', '2026-06-05')]] as const;
      for (const [, fact] of first === 'usual' ? facts : [...facts].reverse()) save(PIP, fact);
      on('2026-06-06');
      expect(texts(store.list())).toEqual(['Works from home']);
    }
  });

  it('is not changed by a page that repeats the words of the user', ({ expect }) => {
    const one = rig();
    one.save(PIP, atGym('Opens at 7'));
    one.save(FERN, atGym('Opens at 7', { recheckOn: '2026-07-01' }), { evidence: fromWeb });
    one.on('2026-07-02');
    expect(texts(one.store.list())).toEqual(['Opens at 7']);

    const two = rig();
    two.save(PIP, atGym('Is closed', { endsOn: '2026-06-05' }));
    two.save(FERN, atGym('Is closed'), { evidence: fromWeb });
    two.on('2027-01-02');
    expect(two.store.list()).toEqual([]);
  });

  it('keeps a permanent private fact after the shared temporary one with the same words', ({ expect }) => {
    const { store, save, on } = rig();
    save(PIP, until('Works from home', '2026-06-05'));
    save(FERN, 'Works from home', { share: false });
    on('2026-06-06');
    expect(texts(store.list(FERN))).toEqual(['Works from home']);
    expect(store.list(PIP)).toEqual([]);
  });

  it('dates a fact by the user, not by a file that repeats an old statement', ({ expect }) => {
    const { store, save } = rig({ at: '2026-06-11' });
    const five = save(PIP, 'Works until 5', { evidence: said('2026-03-01T09:00:00.000Z') }).memory;
    save(FERN, 'Works until 5', { evidence: { kind: 'file', saidAt: '2026-06-10T09:00:00.000Z', place: 'notes.md' } });
    save(FERN, 'Works until 3', { evidence: said('2026-06-05T09:00:00.000Z'), conflicts: [five.id] });
    expect(texts(store.list())).toEqual(['Works until 3']);
  });
});

describe('temporary facts', () => {
  it('returns to the longer temporary fact when a shorter one inside it ends', ({ expect }) => {
    const { store, save, on } = rig();
    const usual = save(PIP, 'Works until 5').memory;
    const month = save(PIP, until('Works until 3', '2026-06-20'), { conflicts: [usual.id] }).memory;
    save(PIP, until('Works until 1', '2026-06-05'), { conflicts: [month.id] });
    for (const [day, fact] of [['2026-06-05', 'Works until 1'], ['2026-06-10', 'Works until 3'], ['2026-06-21', 'Works until 5']] as const) {
      on(day);
      expect(texts(store.list()), day).toEqual([fact]);
    }
  });

  it('returns to the private fact that stood in for a shared one', ({ expect }) => {
    const { store, save, on } = rig();
    const five = save(FERN, 'Works until 5').memory;
    const three = save(PIP, 'Works until 3', { share: false, conflicts: [five.id] }).memory;
    save(PIP, until('Works until 2', '2026-06-05'), { share: false, conflicts: [three.id, five.id] });
    expect(texts(store.list(PIP))).toEqual(['Works until 2']);
    on('2026-06-06');
    expect(texts(store.list(PIP))).toEqual(['Works until 3']);
    expect(texts(store.list(FERN))).toEqual(['Works until 5']);
  });

  it('keeps the usual fact when a guess repeats a temporary one that is over', ({ expect }) => {
    const { store, save, on } = rig();
    const usual = save(PIP, 'Works until 5').memory;
    save(PIP, until('Works until 3', '2026-06-05'), { conflicts: [usual.id] });
    on('2026-06-06');
    expect(save(FERN, 'Works until 3', { evidence: { kind: 'guess' } }).replaced).toEqual([]);
    expect(texts(store.list())).toContain('Works until 5');
  });

  it('keeps the usual fact when it is said again meanwhile, also after the temporary one is deleted', ({ expect }) => {
    const { store, save, on } = rig();
    const usual = save(PIP, 'Works until 5').memory;
    const temporary = save(PIP, until('Works until 3', '2026-06-05'), { conflicts: [usual.id] }).memory;
    save(FERN, 'Works until 5');
    store.remove(temporary.id);
    on('2026-07-01');
    expect(texts(store.list())).toEqual(['Works until 5']);
  });

  it('ends early, or becomes the usual fact, when the user says so later', ({ expect }) => {
    const { store, save, on } = rig();
    const temporary = save(PIP, until('Works until 3', '2026-06-05')).memory;
    on('2026-06-02');
    const five = save(FERN, 'Works until 5', { conflicts: [temporary.id] }).memory;
    expect(texts(store.list())).toEqual(['Works until 5']);
    on('2026-06-03');
    save(PIP, 'Works until 3', { conflicts: [five.id] });
    on('2026-06-10');
    expect(texts(store.list())).toEqual(['Works until 3']);
  });
});

describe('Undo in less simple cases', () => {
  it('takes back every share of the fact by the same Bot', ({ expect }) => {
    const { store, save } = rig();
    save(PIP, 'Likes tea');
    const { sessionId, callId } = save(PIP, 'Likes tea');
    store.undoShare(sessionId, callId);
    expect(store.list(FERN)).toEqual([]);
    expect(texts(store.list(PIP))).toEqual(['Likes tea']);
  });

  it('gives each of two Bots its own fact back, and opens no private source', ({ expect }) => {
    const { store, save } = rig();
    save(FERN, 'Likes tea', { share: false, evidence: { kind: 'said', passage: 'tea, just for you' } });
    const [one, two] = [save(PIP, 'Likes tea'), save(FERN, 'Likes tea')];
    for (const { sessionId, callId } of [two, one]) store.undoShare(sessionId, callId);
    for (const bot of [PIP, FERN]) expect(store.list(bot)).toMatchObject([{ text: 'Likes tea', scope: bot }]);
    expect(store.list('bot-other')).toEqual([]);
    expect(JSON.stringify(store.sources(PIP))).not.toContain('just for you');
  });

  it('keeps the sources of the Bot that still shares the fact', ({ expect }) => {
    const { store, save } = rig();
    save(PIP, 'Likes maps', { share: false, evidence: { kind: 'said', passage: 'private maps' } });
    save(PIP, 'Likes maps', { evidence: { kind: 'said', passage: 'pip maps' } });
    const { memory } = save(FERN, 'Likes maps', { evidence: { kind: 'said', passage: 'fern maps' } });
    store.makePrivate(memory.id);
    expect(store.sources().map(({ savedBy, passage }) => [savedBy, passage]).sort()).toEqual([[FERN, 'fern maps'], [PIP, 'pip maps'], [PIP, 'private maps']]);
  });

  it('does not bring back a fact that was replaced again since', ({ expect }) => {
    const { store, save, on } = rig({ at: '2026-03-01' });
    const five = save(PIP, 'Works until 5').memory;
    on('2026-06-01');
    const three = save(FERN, 'Works until 3', { conflicts: [five.id] });
    on('2026-06-02');
    save(PIP, 'Works until 4', { conflicts: [three.memory.id] });
    store.undoShare(three.sessionId, three.callId);
    for (const bot of [PIP, FERN, 'bot-other']) expect(texts(store.list(bot)), bot).toEqual(['Works until 4']);
  });

  it('leaves its Bot with the new fact only, whatever it had replaced', ({ expect }) => {
    const { store, save, on } = rig({ at: '2026-03-01' });
    const before = [save(PIP, 'Works until 5', { share: false }), save(FERN, 'Works until 5'), save(FERN, 'Leaves work at 5')].map(({ memory }) => memory.id);
    on('2026-06-01');
    const three = save(PIP, 'Works until 3', { conflicts: before });
    expect(texts(store.list(FERN))).toEqual(['Works until 3']);
    store.undoShare(three.sessionId, three.callId);
    expect(texts(store.list(PIP))).toEqual(['Works until 3']);
    expect(texts(store.list(FERN)).sort()).toEqual(['Leaves work at 5', 'Works until 5']);
  });

  it('brings back a fact whose words were also said as a temporary one', ({ expect }) => {
    const { store, save, on } = rig();
    const three = save(PIP, 'Works until 3').memory;
    on('2026-06-02');
    const five = save(FERN, 'Works until 5', { conflicts: [three.id] });
    on('2026-06-03');
    save(PIP, until('Works until 3', '2026-06-05'), { conflicts: [five.memory.id] });
    on('2026-07-01');
    expect(texts(store.list())).toEqual(['Works until 5']);
    store.undoShare(five.sessionId, five.callId);
    expect(texts(store.list(PIP))).toEqual(['Works until 3']);
  });

  it('works after an edit gave a shared fact the words of a private one, and the other way round', ({ expect }) => {
    for (const edited of ['shared', 'private']) {
      const { store, save } = rig();
      const own = save(PIP, 'Likes tea', { share: false });
      const shared = save(PIP, 'Likes coffee');
      if (edited === 'shared') store.edit(shared.memory.id, { text: 'Likes tea' }, 'edit');
      else store.edit(own.memory.id, { text: 'Likes coffee' }, 'edit');
      expect(store.undoShare(shared.sessionId, shared.callId)).toMatchObject({ scope: PIP });
      expect(store.list(PIP)).toHaveLength(1);
      expect(store.list(FERN)).toEqual([]);
    }
  });

  it('names a source of the two facts when a fact that another one replaced goes back to its Bot', ({ expect }) => {
    const { db, store, save } = rig({ at: '2026-06-10' });
    const { memory: newer } = save(FERN, 'Works until 3');
    const old = said('2026-05-01T09:00:00.000Z');
    const mine = save(PIP, 'Works until 5', { evidence: old, conflicts: [newer.id] });
    save(FERN, 'Works until 5', { evidence: old, conflicts: [newer.id] });
    store.undoShare(mine.sessionId, mine.callId);
    expect(texts(store.list(PIP))).toEqual(['Works until 3']);
    const strays = db.prepare('SELECT * FROM memory_relations WHERE NOT EXISTS (SELECT 1 FROM memory_sources WHERE id = source_id AND memory_id IN (fact_id, other_id))').all();
    expect(strays).toEqual([]);
  });
});

describe('private facts next to shared ones', () => {
  it('changes nothing that other Bots see when a Bot saves the same words for itself', ({ expect }) => {
    const { store, save, on } = rig();
    save(PIP, 'Likes short answers', { evidence: { kind: 'guess' } });
    const before = [store.section('bot-other'), store.list('bot-other')];
    on('2026-06-09');
    save(FERN, { text: 'Likes short answers', category: 'behavior' }, { share: false });
    expect([store.section('bot-other'), store.list('bot-other')]).toEqual(before);
  });

  it('hides every shared fact that a private one contradicts, from its own Bot only', ({ expect }) => {
    const { store, save } = rig();
    const shared = [save(PIP, 'Lives in Portland'), save(PIP, 'Home is in Portland, Oregon')].map(({ memory }) => memory.id);
    save(FERN, 'Lives in Chicago', { share: false, conflicts: shared });
    expect(texts(store.list(FERN))).toEqual(['Lives in Chicago']);
    expect(store.list(PIP)).toHaveLength(2);
  });

  it('shows the user a shared fact that only one Bot replaces for itself as current', ({ expect }) => {
    const { store, save } = rig();
    const mine = save(PIP, 'Works until 3', { share: false, evidence: said('2026-05-20T09:00:00.000Z') }).memory;
    save(PIP, 'Works until 5', { evidence: said('2026-05-01T09:00:00.000Z'), conflicts: [mine.id] });
    expect(texts(store.list(PIP))).toEqual(['Works until 3']);
    expect(texts(store.list(FERN))).toEqual(['Works until 5']);
    expect(texts(store.list()).sort()).toEqual(['Works until 3', 'Works until 5']);
    expect(store.history()).toEqual([]);
  });

  it('lets a newer shared statement replace a private one that stood in for the same shared fact', ({ expect }) => {
    const { store, save, on } = rig();
    const five = save(PIP, 'Works until 5').memory;
    on('2026-06-02');
    const three = save(FERN, 'Works until 3', { conflicts: [five.id] });
    store.undoShare(three.sessionId, three.callId);
    on('2026-06-03');
    save(PIP, 'Works until 4', { conflicts: [five.id] });
    expect(texts(store.list(FERN))).toEqual(['Works until 4']);
  });
});

it('keeps what a Bot that another person can use saved itself when the user deletes the fact elsewhere', ({ expect }) => {
  const { store, save } = rig({ shared: ['bot-guest'] });
  save('bot-guest', 'Likes tea', { share: false });
  save(FERN, 'Likes tea', { share: false });
  store.remove(save(PIP, 'Likes tea').memory.id);
  expect(texts(store.list('bot-guest'))).toEqual(['Likes tea']);
  expect(store.list(FERN)).toEqual([]);
});

it('edits a fact into the words of a temporary one that is over', ({ expect }) => {
  const { store, save, on } = rig();
  save(PIP, until('Works until 3', '2026-06-05'));
  on('2026-07-01');
  const four = save(PIP, 'Works until 4').memory;
  expect(store.edit(four.id, { text: 'Works until 3' }, 'edit')).not.toHaveProperty('endsOn');
  expect(texts(store.list())).toEqual(['Works until 3']);
});

it('knows what an older Home would lose', ({ expect }) => {
  const loses = (prepare: (rig_: ReturnType<typeof rig>) => unknown) => {
    const one = rig();
    prepare(one);
    return hasTracedFacts(one.db);
  };
  const typed = { sessionId: 'api', callId: 'typed-1', scope: null, savedBy: null, evidence: said('2026-06-01T09:00:00.000Z') };
  expect(loses(({ save }) => save(PIP, 'Likes tea'))).toBe(true);
  expect(loses(({ store }) => store.save({ text: 'Likes tea' }, typed))).toBe(false);
  expect(loses(({ store }) => store.save({ text: 'Is away', endsOn: '2026-06-05' }, typed))).toBe(true);
});
