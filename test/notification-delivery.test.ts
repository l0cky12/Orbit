import { generateKeyPairSync } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, it, vi } from 'vitest';
import { openDatabase } from '../src/db.js';
import { EventLog } from '../src/events.js';
import { Apns } from '../src/notifications/apns.js';
import { Devices } from '../src/notifications/devices.js';
import { Notifications } from '../src/notifications/notifications.js';
import { Registration, type QuietHours } from '../src/notifications/registration.js';
import { sendToWebhook } from '../src/notifications/webhook.js';
import { Secrets } from '../src/secrets.js';
import { gate } from './cast.js';
import { closeLater, makeHome } from './helpers.js';

vi.mock('../src/notifications/webhook.js', () => ({ sendToWebhook: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

function setup(quietHours: QuietHours | null = null) {
  const home = makeHome().path;
  const db = closeLater(openDatabase(join(home, 'agentd.sqlite')));
  const secrets = new Secrets({});
  const log = new EventLog(db, secrets);
  const apns = new Apns({ key: generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey, keyId: 'test', teamId: 'test', environment: 'development', bundleId: 'test' });
  const send = vi.spyOn(apns, 'send').mockResolvedValue(undefined);
  const notifications = new Notifications({ home, db, log, secrets, apns, logger: { info() {}, error() {} } });
  notifications.register('phone', Registration.parse({ apnsToken: 'ab'.repeat(32), webhook: 'https://ntfy.sh/skydocked-0123456789abcdef', quietHours }));
  const waiting = () => new Devices(home, secrets).get('phone')?.waiting;
  return { notifications, send, log, waiting };
}

it.for([
  ['2026-01-10T21:59:50Z', 'UTC', '22:00', '07:00', '2026-01-10T22:00:00Z'],
  ['2026-03-08T06:30:00Z', 'America/New_York', '03:30', '07:00', '2026-03-08T07:30:00Z'],
  ['2026-03-08T06:30:00Z', 'America/New_York', '02:30', '07:00', '2026-03-08T07:00:00Z'],
  ['2026-03-08T06:30:00Z', 'America/New_York', '02:30', '02:45', '2026-03-09T06:30:00Z'],
  ['2026-11-01T05:45:00Z', 'America/New_York', '01:15', '01:30', '2026-11-01T06:15:00Z'],
] as const)('expires an APNs push at quiet hours from %s in %s for %s to %s', async ([at, timezone, start, end, expected], { expect }) => {
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date(at));
  const { notifications, send } = setup({ start, end, timezone });
  expect(await notifications.test('phone')).toBe('apns');
  expect(send.mock.calls[0]?.[2]).toEqual(new Date(expected));
});

it.for(['queued', 'retry'])('drops a settled approval before a %s delivery', async (phase, { expect }) => {
  const { notifications, send, log, waiting } = setup();
  const started = gate();
  const release = gate();
  send.mockImplementationOnce(async () => {
    started.open();
    await release.opened;
    if (phase === 'retry') throw new Error('APNs unavailable');
  });
  const first = phase === 'queued' ? notifications.test('phone') : null;
  log.append('chat', [
    { kind: 'session_created', title: 'Test', origin: { kind: 'chat' } },
    { kind: 'turn_started', turnId: 't', text: 'hi', context: '' },
    { kind: 'tool_call', turnId: 't', callId: 'c', tool: 'write_file', input: {}, access: 'needs_approval' },
    { kind: 'waiting_approval', turnId: 't', callId: 'c', reason: 'writes a file' },
  ]);
  await started.opened;
  expect(waiting()).toContainEqual(expect.objectContaining({ alert: expect.objectContaining({ kind: 'approval' }) }));
  log.append('chat', [phase === 'queued'
    ? { kind: 'approval_decided', turnId: 't', callId: 'c', decision: 'deny', note: '' }
    : { kind: 'tool_result', turnId: 't', callId: 'c', status: 'ok', output: 'done' }]);
  release.open();
  await first;
  // A final test push waits for every preceding delivery on this device.
  await notifications.test('phone');
  expect(send.mock.calls.map(([, message]) => message.kind)).toEqual([phase === 'queued' ? 'test' : 'approval', 'test']);
  expect(sendToWebhook).not.toHaveBeenCalled();
  expect(waiting()).toEqual([]);
  expect(notifications.collect('phone')).toEqual([]);
});

it('holds the results of calls during quiet hours, and counts a failed one as unfinished', async ({ expect }) => {
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date('2026-01-10T23:00:00Z'));
  const { notifications, send, log, waiting } = setup({ start: '22:00', end: '07:00', timezone: 'UTC' });
  for (const [chat, title, ended] of [['garden', 'Garden', { status: 'completed', reason: '', text: 'Three lighthouses compared.' }], ['mail', 'Mail', { status: 'failed', reason: 'The model is unavailable.', text: '' }]] as const) {
    log.append(chat, [
      { kind: 'session_created', title, origin: { kind: 'chat' } },
      { kind: 'call_result', callId: 'spoken', turnId: 'asked', ...ended },
    ]);
  }
  await vi.waitFor(() => expect(waiting()).toHaveLength(2));
  notifications.tick();
  expect(send).not.toHaveBeenCalled();
  vi.setSystemTime(new Date('2026-01-11T07:01:00Z'));
  notifications.tick();
  await notifications.test('phone');
  expect(send.mock.calls.map(([, message]) => message.body)).toEqual(['During quiet hours: 1 could not finish, 1 replied.', expect.any(String)]);
});
