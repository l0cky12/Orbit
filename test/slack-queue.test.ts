import { describe, it } from 'vitest';
import { openSlackDatabase } from '../src/connectors/slack/database.js';
import type { Routines } from '../src/routines/routines.js';
import { Secrets } from '../src/secrets.js';
import type { SlackSignal, SlackTriggerEvent } from '../src/triggers/slack-source.js';
import { MAX_WAITING, SlackTriggers } from '../src/triggers/slack-triggers.js';
import { closeLater, makeHome } from './helpers.js';

const ROUTINE = '00000000-0000-4000-8000-000000000001';
const signal = (index: number): SlackSignal => ({ team: 'T0ACME', type: 'message', dedupeKey: `key-${index}`, channel: 'C0GENERAL', sender: 'U0ANA', isBot: false, text: `event ${index}`, ts: '1.1', thread: null });
const describeSignal = async ({ type, dedupeKey, text, ts, thread }: SlackSignal, receivedAt: string): Promise<SlackTriggerEvent> => ({
  source: 'slack',
  type,
  dedupeKey,
  receivedAt,
  payload: { workspace: { id: 'T0ACME', name: 'Acme' }, channel: { id: 'C0GENERAL', name: 'general', kind: 'channel' }, sender: { id: 'U0ANA', handle: 'ana', isBot: false }, text, ts, thread },
});

function queueWith(runNow: () => unknown) {
  const db = closeLater(openSlackDatabase(makeHome().path));
  const triggers = new SlackTriggers({ db, routines: { runNow } as unknown as Routines, secrets: new Secrets({}) });
  triggers.create({ name: 'Triage', workspace: 'T0ACME', routine: ROUTINE, filter: { events: ['message'], where: 'anywhere', channels: [], senders: [], keywords: [], bots: false } });
  const count = (state: string) => db.prepare<[string], { count: number }>('SELECT COUNT(*) AS count FROM matches WHERE state = ?').get(state)?.count;
  return { triggers, count };
}

describe('the queue of a Slack trigger', () => {
  it('keeps an event whose routine could not start', async ({ expect }) => {
    let isLocked = true;
    const { triggers, count } = queueWith(() => {
      if (isLocked) throw new Error('database is locked');
      return {};
    });
    triggers.receive(signal(1));
    await expect(triggers.settle(describeSignal)).rejects.toThrow('database is locked');
    expect([count('waiting'), count('started')]).toEqual([1, 0]);
    isLocked = false;
    triggers.tick();
    expect([count('waiting'), count('started')]).toEqual([0, 1]);
  });

  it('keeps a limited number of the events that found the queue full', async ({ expect }) => {
    const { triggers, count } = queueWith(() => 'active');
    for (let index = 0; index < MAX_WAITING + 150; index++) triggers.receive(signal(index));
    await triggers.settle(describeSignal);
    expect([count('waiting'), count('dropped')]).toEqual([MAX_WAITING, 100]);
  });
});
