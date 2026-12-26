import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, it, vi } from 'vitest';
import { openSlackDatabase } from '../src/connectors/slack/database.js';
import { cutOffDelivery } from '../src/connectors/slack/delivery.js';
import type { Routines } from '../src/routines/routines.js';
import { Secrets } from '../src/secrets.js';
import { SlackFilter, type SlackSignal, SlackTriggerEvent } from '../src/triggers/slack-source.js';
import { MAX_INBOX, MAX_WAITING, SlackTriggers } from '../src/triggers/slack-triggers.js';
import { closeLater, makeHome } from './helpers.js';

const ROUTINE = '00000000-0000-4000-8000-000000000001';
const HOUR_MS = 60 * 60_000;
const MENTIONS_TOO = ['message' as const, 'app_mention' as const];
const DRAFT = { name: 'Triage', workspace: 'T0ACME', routine: ROUTINE, filter: { events: MENTIONS_TOO, where: 'anywhere' as const, channels: [], senders: [], keywords: [], bots: false } };
const signal = (index: number, team = 'T0ACME'): SlackSignal => ({ team, type: 'message', dedupeKey: `${team}-${index}`, channel: 'C0GENERAL', kind: 'channel', sender: 'U0ANA', isBot: null, text: `event ${index}`, ts: '1.1', thread: null });
const describeSignal = async ({ team, type, dedupeKey, text, ts, thread }: SlackSignal, receivedAt: string): Promise<SlackTriggerEvent> => ({
  source: 'slack',
  type,
  dedupeKey,
  receivedAt,
  payload: { workspace: { id: team, name: team }, channel: { id: 'C0GENERAL', name: 'general', kind: 'channel' }, sender: { id: 'U0ANA', handle: 'ana', isBot: false }, text, ts, thread },
});

type RunNow = (routine: string, now: Date, event: { runId: string; text: string }) => unknown;
function queueWith(runNow: RunNow, secrets = new Secrets({})) {
  const db = closeLater(openSlackDatabase(makeHome().path));
  const triggers = new SlackTriggers({ db, routines: { runNow } as unknown as Routines, secrets });
  triggers.create(DRAFT);
  const count = (state: string) => db.prepare<[string], { count: number }>('SELECT COUNT(*) AS count FROM matches WHERE state = ?').get(state)?.count;
  return { triggers, count, id: triggers.list()[0]?.id ?? '' };
}

describe('the queue of a Slack trigger', () => {
  it('tries a routine that could not start again later, as the same run', async ({ expect }) => {
    let isLocked = true;
    const runIds: string[] = [];
    const { triggers, count } = queueWith((_routine, _now, { runId }) => {
      runIds.push(runId);
      if (isLocked) throw new Error('database is locked');
      return {};
    });
    triggers.receive(signal(1));
    await triggers.settle('T0ACME', describeSignal);
    expect(() => triggers.tick()).toThrow('database is locked');
    expect([count('waiting'), count('started')]).toEqual([1, 0]);
    isLocked = false;
    triggers.tick();
    expect(runIds).toHaveLength(1);
    triggers.tick(new Date(Date.now() + 31_000));
    expect([count('waiting'), count('started')]).toEqual([0, 1]);
    expect(runIds[1]).toBe(runIds[0]);
  });

  it('starts the other routines when one cannot start', async ({ expect }) => {
    const other = '00000000-0000-4000-8000-000000000002';
    const started: string[] = [];
    const { triggers } = queueWith((routine) => {
      if (routine === ROUTINE) throw new Error('broken');
      return started.push(routine);
    });
    triggers.create({ ...DRAFT, routine: other });
    triggers.receive(signal(1));
    await triggers.settle('T0ACME', describeSignal);
    expect(() => triggers.tick()).toThrow('broken');
    expect(started).toEqual([other]);
  });

  it('keeps a limited number of dropped events, however they were dropped', async ({ expect }) => {
    const { triggers, count, id } = queueWith(() => 'active');
    for (let round = 0; round < 6; round++) {
      for (let index = 0; index < MAX_WAITING; index++) triggers.receive(signal(round * MAX_WAITING + index));
      await triggers.settle('T0ACME', describeSignal);
      triggers.update(id, { enabled: false });
      triggers.update(id, { enabled: true });
    }
    for (let index = 0; index < MAX_WAITING + 50; index++) triggers.receive(signal(1_000 + index));
    await triggers.settle('T0ACME', describeSignal);
    triggers.tick();
    expect([count('waiting'), count('dropped')]).toEqual([MAX_WAITING, 100]);
  });

  it('runs no waiting event under settings that did not match it', async ({ expect }) => {
    const { triggers, count, id } = queueWith(() => 'active');
    triggers.receive(signal(1));
    await triggers.settle('T0ACME', describeSignal);
    triggers.update(id, { ...DRAFT, name: 'Renamed' });
    expect(count('waiting')).toBe(1);
    triggers.update(id, { filter: { ...DRAFT.filter, keywords: ['deploy'] } });
    expect([count('waiting'), count('dropped')]).toEqual([0, 1]);
  });
});

describe('the inbox of Slack events', () => {
  it('refuses a new event when it is full, so Slack sends it again, and only for that workspace', async ({ expect }) => {
    const { triggers } = queueWith(() => 'active');
    triggers.create({ ...DRAFT, workspace: 'T0BETA' });
    for (let index = 0; index < MAX_INBOX; index++) triggers.receive(signal(index));
    expect(() => triggers.receive(signal(MAX_INBOX))).toThrow(/already wait/);
    expect(() => triggers.receive(signal(0))).not.toThrow();
    triggers.receive(signal(1, 'T0BETA'));
    expect(await triggers.settle('T0BETA', describeSignal)).toBe(1);
  });

  it('keeps the order of events over a failed lookup', async ({ expect }) => {
    const { triggers } = queueWith(() => 'active');
    triggers.receive(signal(1));
    triggers.receive(signal(2));
    const lookup = vi.fn(describeSignal);
    lookup.mockRejectedValueOnce(new Error('Slack is down'));
    await expect(triggers.settle('T0ACME', lookup)).rejects.toThrow('Slack is down');
    expect(await triggers.settle('T0ACME', lookup)).toBe(2);
    expect(lookup.mock.calls.map(([{ text }]) => text)).toEqual(['event 1', 'event 1', 'event 2']);
  });

  it('drops only the events of the workspace that are an hour old', ({ expect }) => {
    const { triggers } = queueWith(() => 'active');
    triggers.create({ ...DRAFT, workspace: 'T0BETA' });
    const old = new Date(Date.now() - HOUR_MS - 1_000);
    triggers.receive(signal(1), old);
    triggers.receive(signal(2));
    triggers.receive(signal(1, 'T0BETA'), old);
    expect([triggers.expire('T0ACME'), triggers.expire('T0ACME')]).toEqual([1, 0]);
    expect(triggers.unsettled().sort()).toEqual(['T0ACME', 'T0BETA']);
  });

  it.for([
    ['its routine changes', (triggers: SlackTriggers, id: string) => triggers.update(id, { routine: '00000000-0000-4000-8000-000000000002' })],
    ['it is turned off and on', (triggers: SlackTriggers, id: string) => [false, true].map((enabled) => triggers.update(id, { enabled }))],
    ['it is made again', (triggers: SlackTriggers, id: string) => [triggers.remove(id), triggers.create(DRAFT)]],
  ] as const)('gives a trigger no event from before %s, also during the lookup', async ([, change], { expect }) => {
    const { triggers, count, id } = queueWith(() => 'active');
    triggers.receive(signal(1));
    await triggers.settle('T0ACME', async (given, at) => {
      change(triggers, id);
      return describeSignal(given, at);
    });
    expect(count('waiting')).toBe(0);
    triggers.receive(signal(1));
    triggers.receive({ ...signal(1), type: 'app_mention' });
    await triggers.settle('T0ACME', describeSignal);
    expect(count('waiting')).toBe(0);
    triggers.receive(signal(2));
    await triggers.settle('T0ACME', describeSignal);
    expect(count('waiting')).toBe(1);
  });

  it('starts nothing for a second copy of an event that came while the trigger was off, until Slack stops sending it', async ({ expect }) => {
    const { triggers, count, id } = queueWith(() => 'active');
    triggers.update(id, { enabled: false });
    triggers.receive(signal(1));
    expect(triggers.unsettled()).toEqual([]);
    triggers.update(id, { enabled: true });
    triggers.tick(new Date(Date.now() + 24 * HOUR_MS));
    triggers.receive(signal(1));
    expect(await triggers.settle('T0ACME', describeSignal)).toBe(0);
    triggers.tick(new Date(Date.now() + 49 * HOUR_MS));
    triggers.receive(signal(1));
    expect(await triggers.settle('T0ACME', describeSignal)).toBe(1);
    expect(count('waiting')).toBe(1);
  });

  it('starts nothing for a second copy of an event from before its workspace was removed and connected again', async ({ expect }) => {
    const { triggers, count } = queueWith(() => 'active');
    triggers.receive(signal(1));
    await triggers.settle('T0ACME', describeSignal);
    triggers.removeWorkspace('T0ACME');
    triggers.create(DRAFT);
    triggers.receive(signal(1));
    triggers.receive(signal(2));
    expect(await triggers.settle('T0ACME', describeSignal)).toBe(1);
    expect(count('waiting')).toBe(1);
  });

  it('takes an event whose key has the value of a secret in it', async ({ expect }) => {
    const { triggers, count } = queueWith(() => 'active', new Secrets({ SAMPLE: 'thumbsup' }));
    triggers.receive({ ...signal(1), dedupeKey: 'T0ACME-1-thumbsup' });
    await triggers.settle('T0ACME', describeSignal);
    expect(count('waiting')).toBe(1);
  });

  it.for(['reaction_added', 'message'] as const)('matches a keyword that has the value of a secret in a %s', async (type, { expect }) => {
    const { triggers, count, id } = queueWith(() => 'active', new Secrets({ SAMPLE: 'thumbsup', OTHER: 'mock-other-value' }));
    triggers.update(id, { filter: SlackFilter.parse({ events: [type], keywords: ['thumbsup', 'wave'] }) });
    for (const [index, text] of ['thumbsup', 'Thumbsup', 'wave', 'mock-other-value'].entries()) triggers.receive({ ...signal(index + 1), type, text });
    await triggers.settle('T0ACME', describeSignal);
    expect(count('waiting')).toBe(3);
  });

  it('gives a trigger that only gets another name the event that is being looked up', async ({ expect }) => {
    const { triggers, count, id } = queueWith(() => 'active');
    triggers.receive(signal(1));
    await triggers.settle('T0ACME', async (given, at) => {
      triggers.update(id, { name: 'Renamed' });
      return describeSignal(given, at);
    });
    expect(count('waiting')).toBe(1);
  });

  it('starts nothing for an event that gets too old during the lookup', async ({ expect }) => {
    const { triggers, count } = queueWith(() => 'active');
    triggers.receive(signal(1));
    await triggers.settle('T0ACME', async (given, at) => {
      expect(triggers.expire('T0ACME', new Date(Date.now() + 2 * HOUR_MS))).toBe(1);
      return describeSignal(given, at);
    });
    expect(count('waiting')).toBe(0);
  });

  it('forgets an event whose workspace is removed during the lookup, also if it is connected again', async ({ expect }) => {
    const { triggers, count } = queueWith(() => 'active');
    triggers.receive(signal(1));
    await triggers.settle('T0ACME', async (given, at) => {
      triggers.removeWorkspace('T0ACME');
      triggers.create(DRAFT);
      return describeSignal(given, at);
    });
    expect(count('waiting')).toBe(0);
  });
});

describe('the database of Slack', () => {
  const columns = 'id TEXT PRIMARY KEY, name TEXT NOT NULL, workspace TEXT NOT NULL, routine TEXT NOT NULL, filter TEXT NOT NULL, enabled INTEGER NOT NULL';
  const settled = 'CREATE TABLE deliveries (turn_id TEXT PRIMARY KEY, at TEXT NOT NULL, is_settled INTEGER NOT NULL DEFAULT 0) STRICT;';
  it.for([
    ['the first build', 0, columns, 'CREATE TABLE deliveries (turn_id TEXT PRIMARY KEY, at TEXT NOT NULL) STRICT;', null],
    ['the second build', 0, columns, settled, /while it posted/],
    ['version 1', 1, `${columns}, since INTEGER NOT NULL DEFAULT 0`, settled, /while it posted/],
  ] as const)('keeps the triggers of %s and what they matched, and tells of a post that it did not finish', async ([, version, triggerColumns, deliveries, lost], { expect }) => {
    const home = makeHome().path;
    const old = new Database(join(home, 'slack.sqlite'));
    old.exec(`CREATE TABLE triggers (${triggerColumns}) STRICT;${deliveries}
      CREATE TABLE matches (trigger_id TEXT NOT NULL, dedupe_key TEXT NOT NULL, event TEXT NOT NULL, state TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (trigger_id, dedupe_key)) STRICT;
      CREATE TABLE inbox (id INTEGER PRIMARY KEY AUTOINCREMENT, dedupe_key TEXT NOT NULL, type TEXT NOT NULL, signal TEXT NOT NULL, at TEXT NOT NULL, UNIQUE (dedupe_key, type)) STRICT;
      INSERT INTO inbox (id, dedupe_key, type, signal, at) VALUES (50, 'k', 'message', '{}', '');
      INSERT INTO deliveries (turn_id, at) VALUES ('turn-1', '2026-01-01T00:00:00.000Z');`);
    old.prepare('INSERT INTO triggers (id, name, workspace, routine, filter, enabled) VALUES (?, ?, ?, ?, ?, 1)').run('kept', DRAFT.name, DRAFT.workspace, DRAFT.routine, JSON.stringify(DRAFT.filter));
    const event = JSON.stringify(await describeSignal(signal(1), ''));
    for (const [index, state] of ['started', 'waiting'].entries()) old.prepare('INSERT INTO matches (trigger_id, dedupe_key, event, state, at) VALUES (?, ?, ?, ?, ?)').run('kept', signal(index + 1).dedupeKey, event, state, new Date().toISOString());
    if (version === 1) old.exec('UPDATE triggers SET since = 50');
    old.pragma(`user_version = ${version}`);
    old.close();
    openSlackDatabase(home).close();
    const db = closeLater(openSlackDatabase(home));
    const warning = cutOffDelivery(db);
    if (lost) expect(warning).toMatch(lost);
    else expect(warning).toBeNull();
    expect(cutOffDelivery(db)).toBeNull();
    const runNow = vi.fn(() => ({}));
    const triggers = new SlackTriggers({ db, routines: { runNow } as unknown as Routines, secrets: new Secrets({}) });
    expect(triggers.list()).toEqual([{ ...DRAFT, id: 'kept', enabled: true }]);
    expect(triggers.overview()[0]?.recent.map(({ state }) => state)).toEqual(['dropped', 'started']);
    for (const index of [1, 2, 3]) triggers.receive(signal(index));
    await triggers.settle('T0ACME', describeSignal);
    triggers.tick();
    triggers.tick();
    expect(runNow).toHaveBeenCalledTimes(1);
    expect(runNow).toHaveBeenCalledWith(ROUTINE, expect.anything(), expect.objectContaining({ text: expect.stringContaining('event 3') }));
  });

  it('refuses the file of a newer agentd', ({ expect }) => {
    const home = makeHome().path;
    const newer = new Database(join(home, 'slack.sqlite'));
    newer.pragma('user_version = 99');
    newer.close();
    expect(() => openSlackDatabase(home)).toThrow(/Install a newer agentd/);
  });
});
