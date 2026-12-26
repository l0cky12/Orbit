import { describe, it, vi } from 'vitest';
import { openSlackDatabase } from '../src/connectors/slack/database.js';
import type { Routines } from '../src/routines/routines.js';
import { Secrets } from '../src/secrets.js';
import type { SlackSignal, SlackTriggerEvent } from '../src/triggers/slack-source.js';
import { MAX_INBOX, MAX_WAITING, SlackTriggers } from '../src/triggers/slack-triggers.js';
import { closeLater, makeHome } from './helpers.js';

const ROUTINE = '00000000-0000-4000-8000-000000000001';
const HOUR_MS = 60 * 60_000;
const DRAFT = { name: 'Triage', workspace: 'T0ACME', routine: ROUTINE, filter: { events: ['message' as const], where: 'anywhere' as const, channels: [], senders: [], keywords: [], bots: false } };
const signal = (index: number, team = 'T0ACME'): SlackSignal => ({ team, type: 'message', dedupeKey: `${team}-${index}`, channel: 'C0GENERAL', sender: 'U0ANA', isBot: false, text: `event ${index}`, ts: '1.1', thread: null });
const describeSignal = async ({ team, type, dedupeKey, text, ts, thread }: SlackSignal, receivedAt: string): Promise<SlackTriggerEvent> => ({
  source: 'slack',
  type,
  dedupeKey,
  receivedAt,
  payload: { workspace: { id: team, name: team }, channel: { id: 'C0GENERAL', name: 'general', kind: 'channel' }, sender: { id: 'U0ANA', handle: 'ana', isBot: false }, text, ts, thread },
});

type RunNow = (routine: string, now: Date, event: { runId: string; text: string }) => unknown;
function queueWith(runNow: RunNow) {
  const db = closeLater(openSlackDatabase(makeHome().path));
  const triggers = new SlackTriggers({ db, routines: { runNow } as unknown as Routines, secrets: new Secrets({}) });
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
    expect(await triggers.settle('T0BETA', describeSignal)).toEqual({ taken: 1, expired: 0 });
  });

  it('keeps the order of events over a failed lookup, and drops one that is an hour old without a lookup', async ({ expect }) => {
    const { triggers } = queueWith(() => 'active');
    triggers.receive(signal(0), new Date(Date.now() - HOUR_MS - 1_000));
    triggers.receive(signal(1));
    triggers.receive(signal(2));
    const lookup = vi.fn(describeSignal);
    lookup.mockRejectedValueOnce(new Error('Slack is down'));
    await expect(triggers.settle('T0ACME', lookup)).rejects.toThrow('Slack is down');
    expect(await triggers.settle('T0ACME', lookup)).toEqual({ taken: 2, expired: 0 });
    expect(lookup.mock.calls.map(([{ text }]) => text)).toEqual(['event 1', 'event 1', 'event 2']);
    triggers.receive(signal(3), new Date(Date.now() - HOUR_MS - 1_000));
    expect(await triggers.settle('T0ACME', lookup)).toEqual({ taken: 0, expired: 1 });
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
