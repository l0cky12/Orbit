import { defaults, type Permissions } from '../src/permissions.js';
import { join } from 'node:path';
import { it, vi } from 'vitest';
import { openDatabase } from '../src/db.js';
import { Secrets } from '../src/secrets.js';
import { Reminders } from '../src/reminders/reminders.js';
import { Sources } from '../src/reminders/sources.js';
import { dueTime, Plan, type State } from '../src/reminders/plan.js';
import { closeLater, makeHome, Session, startInProcess } from './helpers.js';

const now = Date.parse('2030-02-01T12:00:00Z');
const hour = 3600000;
const plan = { source: { message: 1 }, owner: 'Me', label: 'Bring permission slip', at: now + hour, timezone: 'UTC', kind: 'remind' };
const signal = new AbortController().signal;
type Item = State & { id: string; version: number };
const action = ({ id, version }: Item, kind: string) => ({ id, version, kind });
const link = { service: 'tasks', container: '@default', email: 'a@example.com', binding: 'a'.repeat(64), id: 'task1' };

function setup() {
  const path = join(makeHome().path, 'reminders.db');
  const db = openDatabase(path);
  for (let i = 0; i < 10; i++) db.prepare("INSERT INTO events(session_id,kind,body,created_at) VALUES('chat','assistant_message','{}','')").run();
  const sources = {
    check: async () => ({ ended: false, date: '2030-02-02' as string | null }),
    binding: () => ({ id: 'a', key: link.binding }),
    choices: async () => ({ binding: link.binding, items: [] }),
  };
  db.exec('CREATE TABLE meet_notes(id TEXT, bot TEXT, notes TEXT)');
  const make = (database: typeof db, owner = 'local') => {
    const service = new Reminders({ db: database, owner, secrets: new Secrets({}), sources, meetings: {
        read(bot, id) {
          const notes = database.prepare<[string,string],string>('SELECT notes FROM meet_notes WHERE bot=? AND id=?').pluck().get(bot, id);
          if (!notes) throw new Error('Removed');
          return { notes, captions: '' };
        },
      },
      owns: (bot, session) => bot === 'pip' && session === 'chat', active: () => true, failed: () => { throw new Error('tick failed'); } });
    const act = async (input: unknown, time = now) =>
      (await service.act('pip', 'chat', input, signal, time) as { items: Item[] }).items;
    const save = (overrides = {}) => act({ kind: 'save', plan: { ...plan, ...overrides } });
    const step = async (at: number) => {
      service.tick(at);
      await service.settled();
      return act({ kind: 'list' }, at);
    };
    return { act, save, service, step };
  };
  return { ...make(closeLater(db)), db, sources, reopen: (owner?: string) => make(closeLater(openDatabase(path)), owner) };
}

it('binds the desktop route to an actual message and the current Bot', async ({ expect }) => {
  const { api } = await startInProcess(makeHome());
  const chat = await Session.create(api);
  const bot = 'my-bot';
  await api.call('PUT', '/v1/agents', { agents: [{ id: bot, sessionId: chat.id, name: 'Pip', instructions: '', selection: null }] });
  await chat.send('Hello');
  const message = (await chat.events()).find((event) => event.kind === 'turn_started')!.seq;
  const path = '/v1/sessions/' + chat.id + '/reminders';
  const request = { bot, action: { kind: 'save', plan: { ...plan, at: Date.now() + hour, source: { message } } } };
  expect(await api.call('POST', path, request)).toMatchObject({ items: [{ plan: { source: { message } } }] });
  await expect(api.call('POST', path, { ...request, bot: 'different' })).rejects.toThrow(/409/);
  await expect(api.call('POST', path, request)).rejects.toThrow(/Already saved/);
  await api.call('PUT', '/v1/agents', { agents: [] });
  await expect(api.call('POST', path, request)).rejects.toThrow(/409/);
});

it('persists one late wake across reopen, isolates profiles and requires current revisions for undo and delete', async ({ expect }) => {
  const { save, reopen } = setup();
  const [initial] = await save();
  const other = reopen('different');
  expect(await other.step(now + hour)).toEqual([]);
  const { step, service, act } = reopen();
  const [late] = await step(now + 2 * hour);
  expect(late?.notice).toBe('due');
  expect(service.claim(now + 2 * hour)).toEqual({ bots: ['pip'] });
  expect(reopen().service.claim(now + 2 * hour)).toEqual({ bots: [] });
  await expect(act(action(initial!, 'stop'))).rejects.toThrow(/changed/);
  const [stopped] = await act(action(late!, 'stop'));
  expect(stopped?.closed).toBe('stopped');
  const [restored] = await act(action(stopped!, 'undo'));
  expect(restored?.notice).toBe('due');
  expect(await act(action(restored!, 'delete'))).toEqual([]);
});

it('keeps quiet hours and snooze local to an item and requires explicit confirmation for a manual goal', async ({ expect }) => {
  const { save, act, step, service } = setup();
  await save({ quiet: { start: '12:30', end: '14:00', timezone: 'UTC' } });
  await save({ kind: 'goal', label: 'Cash received' });
  const [quiet, goal] = await step(now + hour);
  expect(quiet?.notice).toBeUndefined();
  expect(goal?.notice).toBe('due');
  await act({ ...action(goal!, 'later'), until: now + 3 * hour }, now + hour);
  expect(service.claim(now + hour)).toEqual({ bots: [], delay: hour + 1000 });
  const [due, waiting] = await step(now + 2 * hour);
  expect(due?.notice).toBe('due');
  expect(waiting?.notice).toBeUndefined();
  await act(action(waiting!, 'done'), now + 2 * hour);
  expect(await step(now + 4 * hour)).toHaveLength(1);
});

it('compares task dates, catches the local day, then closes on exact completion once', async ({ expect }) => {
  const { save, sources, step, act } = setup();
  await save({ kind: 'task', link, date: '2030-02-02' });
  expect((await step(now + 6 * hour))[0]?.notice).toBeUndefined();
  sources.check = async () => ({ ended: false, date: '2030-02-03' });
  const [moved] = await step(now + 12 * hour);
  expect(moved).toMatchObject({ previousDate: '2030-02-02', notice: 'changed', plan: { date: '2030-02-03' } });
  await act(action(moved!, 'ack'), now + 12 * hour);
  expect((await step(now + 49 * hour))[0]?.notice).toBe('due');
  sources.check = async () => ({ ended: true, date: null });
  const [finished] = await step(now + 56 * hour);
  expect(finished).toMatchObject({ closed: 'done', proof: 'task1', next: null });
  expect(await step(now + 72 * hour)).toEqual([finished]);
});

it.for([0, 1, 30 * 60_000])('waits a full retry interval after a failed task check lasting %i ms', async (elapsed, { expect }) => {
  const { save, service, sources, reopen } = setup();
  await save({ kind: 'task', link, date: '2030-02-02' });
  const due = now + 25 * hour;
  const retry = due + elapsed + 30 * 60_000;
  vi.useFakeTimers({ toFake: ['Date'], now: due });
  try {
    sources.check = async () => {
      vi.setSystemTime(due + elapsed);
      throw new Error('offline');
    };
    service.tick();
    await service.settled();
    const { step, service: restarted } = reopen();
    const check = vi.fn(async () => ({ ended: false, date: '2030-02-02' }));
    sources.check = check;
    expect(await step(retry - 1)).toMatchObject([{ notice: 'unavailable' }]);
    expect(check).not.toHaveBeenCalled();
    expect(await step(retry)).toMatchObject([{ notice: 'due' }]);
    expect(check).toHaveBeenCalledTimes(1);
    expect(restarted.claim(retry).bots).toEqual(['pip']);
    expect(restarted.claim(retry).bots).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it('does not infer availability or completion from a failed read or race a stop', async ({ expect }) => {
  const { save, act, sources, service, step } = setup();
  await save({ kind: 'task', link, date: '2030-02-02', onlyChanges: true });
  sources.check = async () => { throw new Error('offline'); };
  const [unknown] = await step(now + 25 * hour);
  expect(unknown?.notice).toBe('unavailable');
  let resolve!: (result: { ended: boolean; date: string }) => void;
  const delayed = new Promise<{ ended: boolean; date: string }>((done) => { resolve = done; });
  sources.check = () => delayed;
  service.tick(now + 26 * hour);
  await act(action(unknown!, 'stop'), now + 26 * hour);
  resolve({ ended: false, date: '2030-02-04' });
  await service.settled();
  expect(await step(now + 27 * hour)).toEqual([]);
});

it('prepares the exact occurrence and suppresses moved, cancelled or expired briefs', async ({ expect }) => {
  const { save, step, sources, act } = setup();
  const date = new Date(now + 2 * hour).toISOString();
  sources.check = async () => ({ ended: false, date });
  await save({ kind: 'prepare', lead: 60, link: { ...link, service: 'calendar', container: 'primary' }, date });
  sources.check = async () => ({ ended: false, date: new Date(now + 4 * hour).toISOString() });
  const [changed] = await step(now + hour);
  expect(changed).toMatchObject({ notice: 'changed', due: now + 3 * hour });
  await act(action(changed!, 'ack'), now + hour);
  expect((await step(now + 3 * hour))[0]?.notice).toBe('due');
  sources.check = async () => ({ ended: true, date: null });
  expect((await act(action((await step(now + 3 * hour))[0]!, 'check'), now + 3 * hour))[0]?.notice).toBeUndefined();
  await save({ kind: 'prepare', at: now + hour, lead: 5 });
  expect(await step(now + 5 * hour)).toEqual([]);
});

it('offers repeated local reminders only with consent and clears metadata on opt-out', async ({ expect }) => {
  const { db, save, act } = setup();
  await save();
  expect(db.prepare("SELECT * FROM routine_suggestion_reads").all()).toEqual([]);
  db.prepare("INSERT INTO routine_suggestion_settings VALUES(1,'ok')").run();
  for (const n of [2, 3, 4]) await save({ source: { message: n }, at: plan.at + n * 24 * hour });
  expect((await act({ kind: 'list' })).at(-1)?.suggestedDays).toHaveLength(3);
  db.prepare('DELETE FROM routine_suggestion_settings').run();
  expect((await act({ kind: 'list' })).at(-1)?.suggestedDays).toBeUndefined();
});

it('repeats on chosen days only after completion and handles both DST transitions', async ({ expect }) => {
  const { save, act } = setup();
  const [item] = await save({ repeat: [0, 2] });
  const [next] = await act(action(item!, 'done'), plan.at);
  expect(next?.due).toBe(Date.parse('2030-02-03T13:00:00Z'));
  const task = (date: string) => Plan.parse({ ...plan, kind: 'task', link, date, timezone: 'America/New_York', at: Date.parse('2030-01-01T14:00:00Z') });
  expect(dueTime(task('2030-03-10'))).toBe(Date.parse('2030-03-10T13:00:00Z'));
  expect(dueTime(task('2030-11-03'))).toBe(Date.parse('2030-11-03T14:00:00Z'));
});

it('reads all selection pages, rejects loops, mismatched IDs and a replaced connection', async ({ expect }) => {
  let generation = 'first';
  let loop = false;
  const permissions: Permissions = { ...defaults, groups: {} };
  const sources = new Sources({
    connection: () => ({ id: 'a', generation, preferred: 'a' }),
    watchedRequestsFor: () => ({ current: () => true, google: async ({ path, query }) => {
      if (path.endsWith('tasks')) return {
        items: [{ id: query?.pageToken ? 'two' : 'one', status: 'needsAction' }],
        ...(loop || !query?.pageToken ? { nextPageToken: 'second' } : {}),
      };
      return { id: 'two', status: 'completed' };
    } }),
  }, { ruleFor: () => 'ask', permissions });
  const source = { service: 'tasks' as const, email: link.email, container: link.container };
  const result = await sources.choices(source, signal, now);
  expect(result.items.map(i => i.id)).toEqual(['one', 'two']);
  const selected = { ...source, id: 'two', binding: result.binding };
  expect(await sources.check(selected, signal)).toMatchObject({ ended: true });
  await expect(sources.check({ ...selected, id: 'one' }, signal)).rejects.toThrow(/verify/);
  loop = true;
  await expect(sources.choices(source, signal, now)).rejects.toThrow(/verify/);
  permissions.groups['mcp__orbit-tasks:reads'] = 'deny';
  await expect(sources.check(selected, signal)).rejects.toThrow(/blocked/);
  delete permissions.groups['mcp__orbit-tasks:reads'];
  generation = 'new';
  await expect(sources.check(selected, signal)).rejects.toThrow(/connection/);
});

it('keeps an unedited brief by reference and drops it after a correction or deletion', async ({ expect }) => {
  const { db, save, step, act, service } = setup();
  const meeting = 'e6cedbae-15ae-490a-a107-d9b3e80cae90';
  const quote = 'Ask about financial aid.';
  db.prepare('INSERT INTO meet_notes VALUES(?,?,?)').run(meeting, 'pip', quote);
  const brief = { kind: 'prepare', lead: 30, source: { meeting, quote }, label: '' };
  const [item] = await save(brief);
  expect(item?.plan.label).toBe(quote);
  expect(db.prepare('SELECT data FROM reminders').pluck().get()).not.toContain(quote);
  db.prepare('UPDATE meet_notes SET notes=?').run('Different question');
  expect(await step(now + hour / 2)).toEqual([]);
  expect(service.claim(now + hour / 2).bots).toEqual([]);
  expect(db.prepare('SELECT next FROM reminders').pluck().get()).toBeNull();
  db.prepare('DELETE FROM meet_notes').run();
  expect(await act({ kind: 'list' })).toEqual([]);
  expect(db.prepare('SELECT COUNT(*) FROM reminders').pluck().get()).toBe(0);
  await expect(save(brief)).rejects.toThrow(/changed/);
});

it('rechecks a stale notification after sleep and suppresses a completed snoozed task', async ({ expect }) => {
  const { save, step, service, act, sources } = setup();
  await save({ kind: 'task', link, date: '2030-02-02' });
  const due = now + 25 * hour;
  await step(due);
  expect(service.claim(due + hour).bots).toEqual([]);
  expect(await act({ kind: 'list' }, due + hour)).toEqual([]);
  const [verified] = await step(due + hour);
  expect(service.claim(due + hour).bots).toEqual(['pip']);
  await act({ ...action(verified!, 'later'), until: due + 2 * hour }, due + hour);
  sources.check = async () => ({ ended: true, date: null });
  expect((await step(due + 2 * hour))[0]?.closed).toBe('done');
  expect(service.claim(due + 2 * hour).bots).toEqual([]);
});

it('honors only changes, quiet hours and undo without duplicate alerts or minute-by-minute reads', async ({ expect }) => {
  const { save, step, act, service, sources, db } = setup();
  await save({ kind: 'task', link, date: '2030-02-02', onlyChanges: true, quiet: { start: '12:00', end: '14:00', timezone: 'UTC' } });
  const due = now + 25 * hour;
  expect((await step(due))[0]?.notice).toBeUndefined();
  sources.check = async () => ({ ended: false, date: '2030-02-07' });
  const [quiet] = await act(action((await act({ kind: 'list' }, due))[0]!, 'check'), due);
  expect(quiet?.next).toBe(due + hour);
  const [changed] = await step(due + hour);
  expect(changed?.notice).toBe('changed');
  expect(service.claim(due + hour).bots).toEqual(['pip']);
  const [stopped] = await act(action(changed!, 'stop'), due + hour);
  await act(action(stopped!, 'undo'), due + hour);
  const [restored] = await step(due + hour);
  expect(restored?.notice).toBe('changed');
  expect(service.claim(due + hour).bots).toEqual([]);
  await act(action(restored!, 'stop'), due + hour);
  await step(due + 2 * hour);
  expect(db.prepare('SELECT COUNT(*) FROM reminders').pluck().get()).toBe(0);
});

it('does not suggest an existing repeat schedule twice', async ({ expect }) => {
  const { db, save } = setup();
  db.prepare("INSERT INTO routine_suggestion_settings VALUES(1,'ok')").run();
  await save({ repeat: [1, 2, 3] });
  for (const n of [2, 3, 4]) {
    const items = await save({ source: { message: n }, at: plan.at + n * 24 * hour });
    expect(items.at(-1)?.suggestedDays).toBeUndefined();
  }
});

it('delivers local alerts while bounded source checks are pending and dates results at completion', async ({ expect }) => {
  const { save, act, service, sources } = setup();
  for (let i = 0; i < 34; i++) await save({ kind: 'task', link: { ...link, id: 'task' + i }, date: '2030-02-02' });
  const pending: (() => void)[] = [];
  sources.check = () => new Promise(resolve => pending.push(() => resolve({ ended: false, date: '2030-02-02' })));
  vi.useFakeTimers({ toFake: ['Date'], now: now + 6 * hour });
  try {
    service.tick();
    await act({ kind: 'save', plan: { ...plan, at: now + 7 * hour } }, Date.now());
    vi.setSystemTime(now + 7 * hour);
    service.tick();
    const local = service.claim();
    const count = pending.length;
    // Let any queued checks finish even if a regression runs the whole batch serially.
    sources.check = async () => ({ ended: false, date: '2030-02-02' });
    for (const finish of pending) finish();
    await service.settled();
    expect(local.bots).toEqual(['pip']);
    expect(count).toBeGreaterThan(1);
    expect(count).toBeLessThanOrEqual(4);
    const items = await act({ kind: 'list' }, Date.now());
    expect(items.filter(item => item.checked === Date.now())).toHaveLength(count);
    expect(service.claim().bots).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps the original undo deadline after checking a snoozed task and verifies before restoring', async ({ expect }) => {
  const { save, step, act, sources } = setup();
  await save({ kind: 'task', link, date: '2030-02-02' });
  const due = now + 25 * hour;
  const [item] = await step(due);
  const [later] = await act({ ...action(item!, 'later'), until: due + hour }, due);
  const [checked] = await act(action(later!, 'check'), due + 10_000);
  expect(checked).toMatchObject({ undoUntil: due + 60_000, snooze: due + hour });
  const [restored] = await act(action(checked!, 'undo'), due + 20_000);
  expect(restored).toMatchObject({ notice: 'due', checked: due + 20_000, undoUntil: 0 });
  expect(restored?.snooze).toBeUndefined();
  const [again] = await act({ ...action(restored!, 'later'), until: due + hour }, due + 25_000);
  sources.check = async () => ({ ended: true, date: null });
  await expect(act(action(again!, 'undo'), due + 30_000)).rejects.toThrow(/changed/);
  const [done] = await act(action(again!, 'check'), due + 40_000);
  expect(done).toMatchObject({ closed: 'done', undoUntil: 0 });
});

it('preserves undo through scheduled verification and drops it when the task moves', async ({ expect }) => {
  const { save, step, act, sources } = setup();
  await save({ kind: 'task', link, date: '2030-02-02' });
  const due = now + 25 * hour;
  const [item] = await step(due);
  await act({ ...action(item!, 'later'), until: due + 10_000 }, due);
  const [checked] = await step(due + 10_000);
  expect(checked).toMatchObject({ notice: 'due', undoUntil: due + 60_000 });
  sources.check = async () => ({ ended: false, date: '2030-02-04' });
  const [changed] = await act(action(checked!, 'check'), due + 20_000);
  expect(changed).toMatchObject({ notice: 'changed', undoUntil: 0 });
});

it('uses the first valid task minute in a spring gap and the first occurrence in a repeated hour', ({ expect }) => {
  const task = (date: string, time: string) => dueTime(Plan.parse({
    ...plan, kind: 'task', link, date, timezone: 'America/Chicago', at: Date.parse('2026-01-01T' + time + ':00-06:00'),
  }));
  for (const time of ['02:01', '02:30', '02:59']) expect(task('2026-03-08', time)).toBe(Date.parse('2026-03-08T08:00Z'));
  expect(task('2026-11-01', '01:30')).toBe(Date.parse('2026-11-01T06:30Z'));
  expect(task('2026-03-09', '02:30')).toBe(Date.parse('2026-03-09T07:30Z'));
});

it('retains 02:30 independently of the day a dated or undated task is saved', async ({ expect }) => {
  const { act, sources } = setup();
  const spring = Date.parse('2026-03-08T12:00Z');
  const task = { ...plan, kind: 'task', timezone: 'America/Chicago', taskMinute: 150, at: spring, link };
  sources.check = async () => ({ ended: false, date: '2026-03-09' });
  const [tomorrow] = await act({ kind: 'save', plan: { ...task, date: '2026-03-09' } }, spring);
  expect(tomorrow?.due).toBe(Date.parse('2026-03-09T07:30Z'));
  sources.check = async () => ({ ended: false, date: null });
  const [, undated] = await act({ kind: 'save', plan: { ...task, date: null, link: { ...link, id: 'other' } } }, spring);
  expect(undated).toMatchObject({ due: null, plan: { taskMinute: 150 } });
  sources.check = async () => ({ ended: false, date: '2026-03-09' });
  const [, dated] = await act(action(undated!, 'check'), spring + hour);
  expect(dated?.due).toBe(tomorrow?.due);
});

it('keeps one undo deadline through any mix of failed and successful snooze checks', async ({ expect }) => {
  for (let mask = 0; mask < 8; mask++) {
    const { save, step, act, sources, reopen } = setup();
    const online = sources.check;
    await save({ kind: 'task', link, date: '2030-02-02' });
    const due = now + 25 * hour;
    const [item] = await step(due);
    const [later] = await act({ ...action(item!, 'later'), until: due + hour }, due);
    let current = later!;
    for (const [i, elapsed] of [1, 30_000, 59_998].entries()) {
      sources.check = mask & (1 << i) ? online : async () => { throw new Error('offline'); };
      current = (await act(action(current, 'check'), due + elapsed))[0]!;
      expect(current, 'mask ' + mask + ' step ' + i).toMatchObject({ undoUntil: due + 60_000, snooze: due + hour });
    }
    sources.check = online;
    const restored = await reopen().act(action(current, 'undo'), due + 59_999);
    expect(restored).toMatchObject([{ notice: 'due', undoUntil: 0 }]);
    expect(restored[0]?.snooze).toBeUndefined();
  }
});
