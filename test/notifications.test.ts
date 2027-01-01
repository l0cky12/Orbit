import { generateKeyPairSync, randomUUID, verify } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { once } from 'node:events';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import { createServer as createHttp2Server, type IncomingHttpHeaders } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { describe, it, vi } from 'vitest';
import type { ApiClient } from '../src/client.js';
import { openDatabase } from '../src/db.js';
import { EventLog, type EventBody } from '../src/events.js';
import { FakeProvider } from '../src/fake.js';
import { alertFor, messageOf } from '../src/notifications/alerts.js';
import { Apns } from '../src/notifications/apns.js';
import { Notifications, type BotView, type DeviceView } from '../src/notifications/notifications.js';
import { isQuiet, Registration } from '../src/notifications/registration.js';
import { Secrets } from '../src/secrets.js';
import type { Routine, RoutineRun } from '../src/routines/routines.js';
import type { ModelReply, ModelRequest } from '../src/provider.js';
import { call, closeLater, expectPrivateFile, makeHome, onFileFinished, Session, spawnDaemon, startInProcess, until } from './helpers.js';

type Published = { topic: string; title: string; message: string; click: string; priority: number };
type Collected = { waiting: { entry: string; message: { kind: string; body: string; link: string } }[] };

const TOPIC = 'skydocked-0123456789abcdef';
const APNS_TOKEN = 'ab'.repeat(32);
const usage = { contextTokens: 1, outputTokens: 1 };
const quietLogger = { info: () => {}, error: () => {} };

async function listening(handler: RequestListener): Promise<string> {
  const server = createServer(handler).listen(0, '127.0.0.1');
  await once(server, 'listening');
  onFileFinished(async () => void server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Answers nothing until the test calls the next answer. */
async function slowNtfy() {
  const answers: ((status: number) => void)[] = [];
  const url = await listening((_request, response) => void answers.push((status) => void response.writeHead(status).end()));
  return { answers, topic: `${url}/${TOPIC}` };
}

async function fakeNtfy(status = 200) {
  const published: Published[] = [];
  const url = await listening((request, response) => {
    void json(request).then((body) => {
      published.push(body as Published);
      response.writeHead(status).end('{}');
    });
  });
  return { published, url, topic: `${url}/${TOPIC}` };
}

async function fakeApns(answer: { status: number; reason?: string } = { status: 200 }, beforeAnswer = () => {}) {
  const pushed: { headers: IncomingHttpHeaders; body: { aps: { alert: { title: string; body: string } }; body: { link: string } } }[] = [];
  const server = createHttp2Server().on('stream', (stream, headers) => {
    void json(stream).then((body) => {
      pushed.push({ headers, body: body as (typeof pushed)[number]['body'] });
      beforeAnswer();
      stream.respond({ ':status': answer.status });
      stream.end(answer.reason ? JSON.stringify({ reason: answer.reason }) : '');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onFileFinished(async () => void server.close());
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const credentials = { key: privateKey, keyId: 'KEYID12345', teamId: 'TEAMID1234', bundleId: 'dev.l0cky12.orbit', environment: 'production' as const };
  return { pushed, publicKey, apns: new Apns(credentials, `http://127.0.0.1:${(server.address() as AddressInfo).port}`) };
}

function openNotifications(apns: Apns | null, logger = quietLogger) {
  const home = makeHome();
  const secrets = new Secrets({});
  const db = closeLater(openDatabase(join(home.path, 'agentd.sqlite')));
  const log = new EventLog(db, secrets);
  const notifications = new Notifications({ home: home.path, db, log, secrets, logger, apns });
  const say = (sessionId: string, text = 'hello') =>
    log.append(sessionId, [
      { kind: 'turn_started', turnId: `${sessionId}-${text}`, text: 'hi', context: '' },
      { kind: 'assistant_message', turnId: `${sessionId}-${text}`, content: [{ type: 'text', text }], stopReason: 'end_turn', usage, model: 'fake' },
      { kind: 'turn_ended', turnId: `${sessionId}-${text}`, status: 'completed', reason: '' },
    ]);
  const create = (title: string, origin: Extract<EventBody, { kind: 'session_created' }>['origin'] = { kind: 'chat' }) => {
    const id = randomUUID();
    log.append(id, [{ kind: 'session_created', title, origin }]);
    return id;
  };
  const register = (more: Partial<Registration>, id: string = randomUUID()) => notifications.register(id, Registration.parse(more));
  return { home, db, log, secrets, notifications, say, create, register };
}

const put = (api: ApiClient, id: string, body: object) => api.call<{ device: DeviceView }>('PUT', `/v1/notifications/devices/${id}`, body);
const clock = (offsetMinutes: number) => new Date(Date.now() + offsetMinutes * 60_000).toISOString().slice(11, 16);
const quietNow = () => ({ start: clock(-60), end: clock(60), timezone: 'UTC' });
const quietLater = () => ({ start: clock(120), end: clock(240), timezone: 'UTC' });

const makeCheck = (api: ApiClient, changeAlerts = true, prompt = 'Check status') => api.call<Routine>('POST', '/v1/routines', {
  title: 'Check status', prompt, schedule: { kind: 'interval', everySeconds: 3_600 }, changeAlerts,
});
const check = async (api: ApiClient, { id }: Routine) => {
  const run = await api.call<RoutineRun>('POST', `/v1/routines/${id}/run`);
  await new Session(api, run.sessionId).settled();
  return run;
};
const collectFrom = async (api: ApiClient, id: string, shown: string[] = []) => (await api.call<Collected>('POST', `/v1/notifications/devices/${id}/collect`, { shown })).waiting;

class CheckReplies extends FakeProvider {
  value = 'OK';
  override async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
    if (this.value === 'failed') throw new Error('Status unavailable');
    if (this.value === 'slow') await sleep(60_000, undefined, { signal });
    const reply = await super.complete(request, signal);
    if (reply.stopReason === 'tool_use') return reply;
    return { ...reply, content: [{ type: 'text', text: this.value }] };
  }
}

describe.concurrent('device registration', () => {
  it('survives a restart, and never gives the APNs token back', async ({ expect }) => {
    const home = makeHome();
    const id = randomUUID();
    const first = await startInProcess(home);
    const { device } = await put(first.api, id, { apnsToken: APNS_TOKEN, mutedBots: ['chief'], quietHours: { start: '22:00', end: '07:00', timezone: 'Europe/Berlin' } });
    expect(device).toMatchObject({ id, hasApnsToken: true, channel: 'local', mutedBots: ['chief'] });
    await first.daemon.stop();

    const second = await startInProcess(home);
    const overview = await second.api.call('GET', '/v1/notifications');
    expect(overview).toEqual({ devices: [device] });
    expect(JSON.stringify(overview)).not.toContain(APNS_TOKEN);
    expectPrivateFile(join(home.path, 'notifications.json'));
  });

  it('changes the same device when it registers again, and replaces another one with the same target', async ({ expect }) => {
    const { register, notifications } = openNotifications(null);
    const webhook = `https://ntfy.sh/${TOPIC}`;
    const { id } = register({ webhook });
    register({ webhook, showPreview: true }, id);
    expect(notifications.devices()).toMatchObject([{ id, showPreview: true }]);
    const reinstalled = register({ webhook });
    expect(notifications.devices().map((device) => device.id)).toEqual([reinstalled.id]);
  });

  it('forgets a device', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const id = randomUUID();
    await put(api, id, {});
    expect(await api.call('DELETE', `/v1/notifications/devices/${id}`)).toEqual({ removed: true });
    await expect(api.call('DELETE', `/v1/notifications/devices/${id}`)).rejects.toThrow('no such device');
  });

  it.for([
    ['a guessable topic', { webhook: 'https://ntfy.sh/skydocked' }],
    ['a webhook without encryption', { webhook: `http://ntfy.example/${TOPIC}` }],
    ['a webhook with a password', { webhook: `https://me:secret@ntfy.example/${TOPIC}` }],
    ['a token that is not hex', { apnsToken: 'zz'.repeat(32) }],
    ['an unknown timezone', { quietHours: { start: '22:00', end: '07:00', timezone: 'Mars/Base' } }],
    ['quiet hours of no length', { quietHours: { start: '22:00', end: '22:00', timezone: 'UTC' } }],
    ['an unknown field', { color: 'red' }],
  ] as const)('refuses %s', ([, change], { expect }) => {
    expect(Registration.safeParse(change).success).toBe(false);
  });

  it('starts and registers without APNs when apns.json cannot be used, and keeps the key out of the log', async ({ expect }) => {
    const home = makeHome();
    const key = 'not-a-real-key-but-still-private';
    writeFileSync(join(home.path, 'AuthKey.p8'), key, { mode: 0o600 });
    writeFileSync(join(home.path, 'apns.json'), JSON.stringify({ keyFile: 'AuthKey.p8', keyId: 'KEYID12345', teamId: 'TEAMID1234' }), { mode: 0o600 });
    const { api, log } = await spawnDaemon(home);
    expect((await put(api, randomUUID(), { apnsToken: APNS_TOKEN })).device.channel).toBe('local');
    expect(log.join('\n')).toContain('push over APNs is off');
    expect(log.join('\n')).not.toContain(key);
  });

  it('does not read an APNs key that other users can read', async ({ expect }) => {
    const home = makeHome();
    writeFileSync(join(home.path, 'apns.json'), '{}');
    chmodSync(join(home.path, 'apns.json'), 0o644);
    const { log } = await spawnDaemon(home);
    expect(log.join('\n')).toContain('readable by other users');
  });
});

describe.concurrent('quiet hours', () => {
  const night = { start: '22:00', end: '07:00', timezone: 'Europe/Berlin' };
  const lunch = { start: '12:00', end: '13:00', timezone: 'UTC' };
  it.for([
    [night, '2026-01-10T20:59:00Z', false],
    [night, '2026-01-10T21:00:00Z', true],
    [night, '2026-01-10T23:30:00Z', true],
    [night, '2026-01-11T05:59:00Z', true],
    [night, '2026-01-11T06:00:00Z', false],
    [night, '2026-07-10T20:00:00Z', true],
    [lunch, '2026-01-10T11:59:00Z', false],
    [lunch, '2026-01-10T12:00:00Z', true],
    [lunch, '2026-01-10T13:00:00Z', false],
  ] as const)('%o at %s is quiet: %s', ([hours, at, expected], { expect }) => {
    expect(isQuiet(hours, new Date(at))).toBe(expected);
  });

  it('delivers nothing inside them, and everything outside them', async ({ expect }) => {
    const { notifications, say, create, register } = openNotifications(null);
    const quiet = register({ quietHours: quietNow() });
    const awake = register({ quietHours: quietLater() });
    say(create('Chat'));
    await until('the message', () => notifications.collect(awake.id)?.length);
    expect(notifications.collect(quiet.id)).toEqual([]);
  });

  const approval = (log: EventLog, sessionId: string) =>
    log.append(sessionId, [
      { kind: 'turn_started', turnId: 'ask', text: '', context: '' },
      { kind: 'tool_call', turnId: 'ask', callId: 'one', tool: 'write_file', input: {}, access: 'needs_approval' },
      { kind: 'waiting_approval', turnId: 'ask', callId: 'one', reason: 'writes a file' },
    ]);

  it('holds everything back and gives it as one message when they end, also after a restart', async ({ expect }) => {
    const ntfy = await fakeNtfy();
    const { home, db, secrets, notifications, log, say, create, register } = openNotifications(null);
    const { id } = register({ webhook: ntfy.topic, showPreview: true, quietHours: quietNow() });
    const garden = create('Garden');
    approval(log, garden);
    say(create('Mail'));
    const broken = create('Backup');
    log.append(broken, [{ kind: 'turn_started', turnId: 'b', text: '', context: '' }, { kind: 'turn_ended', turnId: 'b', status: 'failed', reason: 'disk full' }]);
    await until('the held alerts', () => JSON.parse(readFileSync(join(home.path, 'notifications.json'), 'utf8')).devices[0].waiting.length === 3);
    notifications.tick();
    expect(notifications.collect(id)).toEqual([]);
    expect(ntfy.published).toEqual([]);
    notifications.close();

    const next = new Notifications({ home: home.path, db, log: new EventLog(db, secrets), secrets, logger: quietLogger, apns: null });
    next.register(id, Registration.parse({ webhook: ntfy.topic, showPreview: true }));
    next.tick();
    next.tick();
    await until('the summary', () => ntfy.published.length > 0);
    await sleep(50);
    expect(ntfy.published).toMatchObject([{ message: 'During quiet hours: 1 waiting for approval (Garden), 1 could not finish (Backup), 1 replied (Mail).', click: `orbit://card/${garden}.one` }]);
    expect(next.collect(id)).toEqual([]);
  });

  it('gives a single held alert as it is, and none for an approval that was decided or a Bot that was muted meanwhile', async ({ expect }) => {
    const { notifications, log, say, create, register } = openNotifications(null);
    const [garden, mail, loud] = [create('Garden'), create('Mail'), create('Loud')];
    const { id } = register({ quietHours: quietNow() });
    approval(log, garden);
    say(mail);
    say(loud);
    await sleep(50);
    log.append(garden, [{ kind: 'approval_decided', turnId: 'ask', callId: 'one', decision: 'approve', note: '' }]);
    register({ mutedBots: [loud] }, id);
    notifications.tick();
    const waiting = await until('the reply', () => (notifications.collect(id)?.length ? notifications.collect(id) : null));
    expect(waiting).toMatchObject([{ message: { kind: 'reply', sessionId: mail } }]);
  });
});

describe.concurrent('a scheduled run', () => {
  it.for([
    ['says nothing when it has nothing to report', 'cron', 'ok', 'Nothing to report.', 0],
    ['speaks when a step failed, whatever it says', 'cron', 'error', 'Nothing to report.', 1],
    ['speaks when it reports more', 'cron', 'ok', 'Nothing to report. But the disk is full.', 1],
    ['does not silence a chat', 'chat', 'ok', 'Nothing to report.', 1],
  ] as const)('%s', async ([, kind, status, text, alerts], { expect }) => {
    const { notifications, log, create, register } = openNotifications(null);
    const { id } = register({});
    const run = create('Routine: Inbox', kind === 'cron' ? { kind, jobId: 'inbox', scheduledFor: '' } : { kind });
    log.append(run, [
      { kind: 'turn_started', turnId: 'a', text: '', context: '' },
      { kind: 'tool_result', turnId: 'a', callId: 'one', status, output: '' },
      { kind: 'tool_result', turnId: 'a', callId: 'two', status: 'ok', output: '' },
      { kind: 'assistant_message', turnId: 'a', content: [{ type: 'text', text }], stopReason: 'end_turn', usage, model: 'fake' },
      { kind: 'turn_ended', turnId: 'a', status: 'completed', reason: '' },
    ]);
    await sleep(50);
    expect(notifications.collect(id)).toHaveLength(alerts);
  });
});

describe.concurrent('dispatch', () => {
  it('sends a reply and an approval to the webhook, but not the start of a routine, with links and without content', async ({ expect }) => {
    const ntfy = await fakeNtfy();
    const { api } = await startInProcess(makeHome());
    expect((await put(api, randomUUID(), { webhook: ntfy.topic })).device.channel).toBe('webhook');

    const chat = await Session.create(api);
    await chat.send('the wifi code is tulip');
    await until('the reply', () => ntfy.published.length === 1);
    expect(ntfy.published[0]).toEqual({ topic: TOPIC, title: 'Skydocked', message: 'A Bot replied', click: `orbit://chat/${chat.id}`, priority: 3 });

    const routine = await api.call<{ id: string }>('POST', '/v1/routines', { title: 'Water the plants', prompt: call('write_file', { path: 'a.md', content: 'a' }), schedule: { kind: 'interval', everySeconds: 3_600 } });
    const run = await api.call<{ sessionId: string }>('POST', `/v1/routines/${routine.id}/run`, {});
    await until('the approval', () => ntfy.published.length === 2);
    const card = `${run.sessionId}.${(await new Session(api, run.sessionId).settled()).approvals[0]?.callId}`;
    expect(ntfy.published.slice(1)).toEqual([
      { topic: TOPIC, title: 'Skydocked', message: 'A Bot needs your approval', click: `orbit://card/${card}`, priority: 4 },
    ]);
    expect(await api.call('GET', `/v1/notifications/cards/${card}`)).toEqual({ sessionId: run.sessionId });
  });

  it('uses the persona and redacted answer at the time of the reply, even when later events are already stored', async ({ expect }) => {
    const { notifications, log, secrets, create, register } = openNotifications(null);
    const chat = create('Notes about private-value');
    const { id } = register({ showPreview: true, mutedBots: [chat, 'later'] });
    const fullRead = vi.spyOn(log, 'read');
    log.append(chat, [
      { kind: 'turn_started', turnId: 'a', text: '', context: '', persona: { id: 'first', instructions: '' } },
      { kind: 'turn_ended', turnId: 'a', status: 'cancelled', reason: '' },
      { kind: 'turn_started', turnId: 'private-value', text: '', context: '' },
      { kind: 'assistant_message', turnId: 'private-value', content: [{ type: 'text', text: 'answer private-value' }], stopReason: 'end_turn', usage, model: 'fake' },
      { kind: 'turn_ended', turnId: 'private-value', status: 'completed', reason: '' },
      { kind: 'turn_started', turnId: 'b', text: '', context: '', persona: { id: 'later', instructions: '' } },
      { kind: 'assistant_message', turnId: 'b', content: [{ type: 'text', text: 'future' }], stopReason: 'end_turn', usage, model: 'fake' },
      { kind: 'turn_ended', turnId: 'b', status: 'failed', reason: 'muted' },
    ]);
    secrets.hide({ key: 'private-value' });
    await until('the first reply', () => notifications.collect(id)?.length);
    expect(notifications.collect(id)).toMatchObject([{ message: { title: 'Notes about [redacted:key]', body: 'answer [redacted:key]' } }]);
    expect(fullRead).not.toHaveBeenCalled();
  });

  it('never borrows a preview from another turn and keeps the failure reason', async ({ expect }) => {
    const { notifications, log, create, register } = openNotifications(null);
    const { id } = register({ showPreview: true });
    const chat = create('Chat');
    log.append(chat, [
      { kind: 'assistant_message', turnId: 'a', content: [{ type: 'text', text: 'earlier' }], stopReason: 'end_turn', usage, model: 'fake' },
      { kind: 'assistant_message', turnId: 'b', content: [{ type: 'text', text: 'other' }], stopReason: 'end_turn', usage, model: 'fake' },
      { kind: 'turn_ended', turnId: 'a', status: 'completed', reason: '' },
    ]);
    await until('the matching answer', () => notifications.collect(id)?.length);
    expect(notifications.collect(id)).toMatchObject([{ message: { body: 'earlier' } }]);
    log.append(chat, [{ kind: 'turn_ended', turnId: 'c', status: 'failed', reason: 'offline' }]);
    await until('the failure', () => notifications.collect(id)?.[0]?.message.body === 'Could not finish: offline');
  });

  it('shows the content when the user turned previews on', async ({ expect }) => {
    const { notifications, say, create, register } = openNotifications(null);
    const { id } = register({ showPreview: true });
    say(create('Garden'), `Water the roses. ${'x'.repeat(400)}`);
    const [entry] = await until('the message', () => (notifications.collect(id)?.length ? notifications.collect(id) : null));
    expect(entry?.message.title).toBe('Garden');
    expect(entry?.message.body).toMatch(/^Water the roses\. x+…$/);
    expect(entry?.message.body).toHaveLength(240);
  });

  it('is silent for a muted Bot, a muted routine and a stopped turn, and still announces the others', async ({ expect }) => {
    const ntfy = await fakeNtfy();
    const { api } = await startInProcess(makeHome());
    const sent = async (bot: string) => {
      const session = await Session.create(api);
      await api.call('POST', `/v1/sessions/${session.id}/messages`, { text: 'hi', persona: { id: bot, instructions: '' } });
      await session.settled();
      return session.id;
    };
    const routine = await api.call<{ id: string }>('POST', '/v1/routines', { title: 'Noise', prompt: 'hi', schedule: { kind: 'interval', everySeconds: 3_600 } });
    await put(api, randomUUID(), { webhook: ntfy.topic, mutedBots: ['loud', routine.id] });
    await sent('loud');
    await api.call('POST', `/v1/routines/${routine.id}/run`, {});
    const waiting = await Session.create(api);
    await api.call('POST', `/v1/sessions/${waiting.id}/messages`, { text: call('write_file', { path: 'a.md', content: 'a' }), persona: { id: 'loud', instructions: '' } });
    await waiting.settled();
    await api.call('POST', `/v1/sessions/${waiting.id}/stop`, {});
    const heard = await sent('calm');
    await until('the other Bot', () => ntfy.published.length > 0);
    expect(ntfy.published.map(({ click }) => click)).toEqual([`orbit://chat/${heard}`]);
  });

  it('prefers APNs when it is configured, and signs the request for Apple', async ({ expect }) => {
    const ntfy = await fakeNtfy();
    const { apns, pushed, publicKey } = await fakeApns();
    const { say, create, register, notifications } = openNotifications(apns);
    const phone = register({ apnsToken: APNS_TOKEN, webhook: ntfy.topic });
    const withoutToken = register({});
    expect([phone.channel, withoutToken.channel]).toEqual(['apns', 'local']);
    const chat = create('Chat');
    say(chat);
    const [push] = await until('the push', () => pushed.length > 0 && pushed);
    await until('the local message', () => notifications.collect(withoutToken.id)?.length);
    expect(push?.body).toEqual({ aps: { alert: { title: 'Skydocked', body: 'A Bot replied' }, sound: 'default' }, body: { link: `orbit://chat/${chat}`, sessionId: chat } });
    expect(push?.headers).toMatchObject({ ':path': `/3/device/${APNS_TOKEN}`, 'apns-topic': 'dev.l0cky12.orbit', 'apns-push-type': 'alert' });
    const [header = '', claims = '', signature = ''] = String(push?.headers.authorization).replace('bearer ', '').split('.');
    expect(verify('sha256', Buffer.from(`${header}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))).toBe(true);
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toMatchObject({ iss: 'TEAMID1234' });
    expect(ntfy.published).toEqual([]);
    expect(notifications.collect(phone.id)).toEqual([]);
  });

  it('falls back from APNs to the webhook, and drops a token that Apple no longer knows', async ({ expect }) => {
    const ntfy = await fakeNtfy();
    const { apns, pushed } = await fakeApns({ status: 410, reason: 'Unregistered' });
    const { say, create, register, notifications } = openNotifications(apns);
    register({ apnsToken: APNS_TOKEN, webhook: ntfy.topic });
    const chat = create('Chat');
    say(chat, 'one');
    await until('the first message', () => ntfy.published.length === 1);
    say(chat, 'two');
    await until('the second message', () => ntfy.published.length === 2);
    expect(pushed).toHaveLength(1);
    expect(notifications.devices()).toMatchObject([{ hasApnsToken: false, channel: 'webhook' }]);
  });

  it('keeps a message for the phone when the webhook refuses it, and logs no topic', async ({ expect }) => {
    const ntfy = await fakeNtfy(500);
    const home = makeHome();
    const { api, log } = await spawnDaemon(home);
    const id = randomUUID();
    await put(api, id, { webhook: ntfy.topic });
    expect(await api.call('POST', `/v1/notifications/devices/${id}/test`)).toEqual({ channel: 'local' });
    expect((await api.call<Collected>('POST', `/v1/notifications/devices/${id}/collect`, {})).waiting).toMatchObject([{ message: { kind: 'test' } }]);
    expect(log.join('\n')).toContain('status 500');
    expect(log.join('\n')).not.toContain(TOPIC);
    expect(readFileSync(join(home.path, 'notifications.json'), 'utf8')).toContain(TOPIC);
  });

  it('gives waiting messages again until the phone confirms them, and drops a card that was decided', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const id = randomUUID();
    await put(api, id, {});
    const collect = async (...shown: string[]) => (await api.call<Collected>('POST', `/v1/notifications/devices/${id}/collect`, { shown })).waiting;
    const session = await Session.create(api);
    await session.send(call('write_file', { path: 'a.md', content: 'a' }));
    const [card] = await until('the card', async () => {
      const waiting = await collect();
      return waiting.length > 0 && waiting;
    });
    expect(card?.message.kind).toBe('approval');
    expect(await collect()).toEqual([card]);
    await session.decideNext('approve');
    const [reply, ...more] = await until('the reply', async () => {
      const waiting = await collect();
      return waiting.some(({ message }) => message.kind === 'reply') && waiting;
    });
    expect(more).toEqual([]);
    expect(await collect(reply?.entry ?? '')).toEqual([]);
  });

  it('keeps one result and the pending decision from six identical routine successes', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const id = randomUUID();
    await put(api, id, { showPreview: true });
    const routine = await makeCheck(api);
    for (let index = 0; index < 6; index++) await check(api, routine);
    const decision = await makeCheck(api, true, call('write_file', { path: 'report.md', content: 'test' }));
    await check(api, decision);
    const waiting = await collectFrom(api, id);
    expect(waiting.map(({ message }) => message.kind)).toEqual(['reply', 'approval']);
    const { runs } = await api.call<{ runs: RoutineRun[] }>('GET', `/v1/routines/${routine.id}/runs`);
    expect(runs.map(({ outcome, reply }) => [outcome, reply])).toEqual(Array.from({ length: 6 }, () => ['completed', 'ok']));
    expect(await api.call<Routine>('GET', `/v1/routines/${routine.id}`)).toMatchObject({ changeAlerts: true, comparisonValue: 'ok' });
    expect(await api.call<Routine>('PATCH', `/v1/routines/${decision.id}`, { paused: true })).toMatchObject({ paused: true, nextRunAt: null });
    expect(await collectFrom(api, id, [waiting[0]?.entry ?? ''])).toMatchObject([{ message: { kind: 'approval' } }]);
  });

  it('announces changes, failures, recovery, returns and the first result from another routine', async ({ expect }) => {
    const provider = new CheckReplies();
    const { api } = await startInProcess(makeHome(), provider);
    const id = randomUUID();
    await put(api, id, { showPreview: true });
    const routine = await makeCheck(api);
    const sessions: string[] = [];
    for (const value of ['OK', 'OK', 'late', 'late', 'failed', 'late', 'OK']) {
      provider.value = value;
      sessions.push((await check(api, routine)).sessionId);
    }
    const waiting = await collectFrom(api, id);
    expect(waiting.map(({ message }) => message.link)).toEqual([0, 2, 4, 5, 6].map((index) => `orbit://chat/${sessions[index]}`));
    expect(waiting.map(({ message }) => message.body)).toEqual(['OK', 'late', 'Could not finish: model call failed: Status unavailable', 'late', 'OK']);
    const second = await makeCheck(api);
    const { sessionId } = await check(api, second);
    expect(await collectFrom(api, id, waiting.map(({ entry }) => entry))).toMatchObject([{ message: { body: 'OK', link: `orbit://chat/${sessionId}` } }]);
  });

  it('announces the same failure of a routine once, and again after it worked or failed in another way', async ({ expect }) => {
    const provider = new CheckReplies();
    const { api } = await startInProcess(makeHome(), provider);
    const id = randomUUID();
    await put(api, id, { showPreview: true });
    const routine = await makeCheck(api, false);
    const sessions: string[] = [];
    for (const value of ['failed', 'failed', 'failed', 'OK', 'failed']) {
      provider.value = value;
      sessions.push((await check(api, routine)).sessionId);
    }
    expect((await collectFrom(api, id)).map(({ message }) => message.link)).toEqual([0, 3, 4].map((index) => `orbit://chat/${sessions[index]}`));
  });

  it('persists the comparison across restart and keeps destinations and quiet hours independent', async ({ expect }) => {
    const home = makeHome();
    const provider = new CheckReplies();
    const first = await startInProcess(home, provider);
    const [id, other] = [randomUUID(), randomUUID()];
    await put(first.api, id, {});
    await put(first.api, other, { quietHours: quietNow() });
    const routine = await makeCheck(first.api);
    await check(first.api, routine);
    const waiting = await collectFrom(first.api, id);
    expect(waiting).toMatchObject([{ message: { body: 'A Bot replied' } }]);
    expect(await collectFrom(first.api, other)).toEqual([]);
    expect(await collectFrom(first.api, id, waiting.map(({ entry }) => entry))).toEqual([]);
    await first.daemon.stop();

    const { api } = await startInProcess(home, provider);
    expect(await api.call<Routine>('GET', `/v1/routines/${routine.id}`)).toMatchObject({ changeAlerts: true, comparisonValue: 'OK' });
    await put(api, other, { showPreview: true });
    await check(api, routine);
    expect(await collectFrom(api, id)).toEqual([]);
    const held = await until('the result from the quiet hours', async () => { const waiting = await collectFrom(api, other); return waiting.length > 0 && waiting; });
    expect(held).toMatchObject([{ message: { body: 'OK' } }]);
    await api.call('PATCH', `/v1/routines/${routine.id}`, { changeAlerts: false });
    await check(api, routine);
    await check(api, routine);
    expect((await collectFrom(api, id)).map(({ message }) => message.kind)).toEqual(['reply', 'reply']);
    expect(await api.call<Routine>('PATCH', `/v1/routines/${routine.id}`, { changeAlerts: true })).toMatchObject({ comparisonValue: null });
  });

  it('detects changes beyond the private or shortened notification preview', async ({ expect }) => {
    const provider = new CheckReplies();
    const { api } = await startInProcess(makeHome(), provider);
    const ids = [randomUUID(), randomUUID()];
    for (const [index, id] of ids.entries()) await put(api, id, { showPreview: index === 0 });
    const routine = await makeCheck(api);
    const paragraph = 'Same text. '.repeat(25);
    provider.value = `${paragraph}old`;
    const first = await check(api, routine);
    provider.value = `${paragraph}new`;
    const second = await check(api, routine);
    await check(api, routine);
    for (const id of ids) {
      const messages = (await collectFrom(api, id)).map(({ message }) => message);
      expect(messages.map(({ link }) => link)).toEqual([first, second].map(({ sessionId }) => `orbit://chat/${sessionId}`));
      expect(messages[0]?.body).toBe(messages[1]?.body);
    }
  });

  it('continues comparing to the last success when a run is stopped', async ({ expect }) => {
    const provider = new CheckReplies();
    const { api } = await startInProcess(makeHome(), provider);
    const id = randomUUID();
    await put(api, id, { showPreview: true });
    const routine = await makeCheck(api);
    const first = await check(api, routine);
    provider.value = 'slow';
    const stopped = await api.call<RoutineRun>('POST', `/v1/routines/${routine.id}/run`);
    await api.call('POST', `/v1/sessions/${stopped.sessionId}/stop`, { turnId: stopped.id });
    await new Session(api, stopped.sessionId).settled();
    provider.value = 'OK';
    await check(api, routine);
    expect(await collectFrom(api, id)).toMatchObject([{ message: { body: 'OK', link: `orbit://chat/${first.sessionId}` } }]);
    const { runs } = await api.call<{ runs: RoutineRun[] }>('GET', `/v1/routines/${routine.id}/runs`);
    expect(runs.map(({ outcome }) => outcome)).toEqual(['completed', 'stopped', 'completed']);
  });

  it('holds waiting messages back during quiet hours, and applies a later mute and preview setting to them', async ({ expect }) => {
    const { notifications, say, create, register } = openNotifications(null);
    const [chat, muted] = [create('Chat'), create('Loud')];
    const { id } = register({ showPreview: true });
    say(chat, 'the code is tulip');
    say(muted);
    await until('both messages', () => notifications.collect(id)?.length === 2);
    register({ quietHours: quietNow(), mutedBots: [muted] }, id);
    expect(notifications.collect(id)).toEqual([]);
    register({ mutedBots: [muted] }, id);
    expect(notifications.collect(id)).toMatchObject([{ message: { sessionId: chat, body: 'A Bot replied' } }]);
  });

  it('keeps the newest reply when an older one fails later', async ({ expect }) => {
    const { answers, topic } = await slowNtfy();
    const { notifications, say, create, register } = openNotifications(null);
    const { id } = register({ webhook: topic, showPreview: true });
    const chat = create('Chat');
    say(chat, 'older');
    await until('the first request', () => answers.length === 1);
    say(chat, 'newer');
    await sleep(50);
    expect(notifications.collect(id)).toEqual([]);
    answers[0]?.(500);
    await until('the second request', () => answers.length === 2);
    answers[1]?.(500);
    expect(await until('the message', () => (notifications.collect(id)?.length ? notifications.collect(id) : null))).toMatchObject([{ message: { body: 'newer' } }]);
  });

  it('shows a test during quiet hours, and still has the held reply after them', async ({ expect }) => {
    const { notifications, say, create, register } = openNotifications(null);
    const { id } = register({});
    say(create('Chat'));
    await until('the reply', () => notifications.collect(id)?.length);
    register({ quietHours: quietNow() }, id);
    await notifications.test(id);
    const [test] = notifications.collect(id) ?? [];
    expect(test?.message.kind).toBe('test');
    expect(notifications.collect(id, [test?.entry ?? ''])).toEqual([]);
    register({}, id);
    expect(notifications.collect(id)).toMatchObject([{ message: { kind: 'reply' } }]);
  });

  it.for([
    ['a mute', (bot: string) => ({ mutedBots: [bot] })],
    ['quiet hours', () => ({ quietHours: quietNow() })],
  ] as const)('applies %s to a push that waits behind a slow one', async ([, change], { expect }) => {
    const { answers, topic } = await slowNtfy();
    const { notifications, say, create, register } = openNotifications(null);
    const { id } = register({ webhook: topic });
    const [first, second] = [create('First'), create('Second')];
    say(first);
    await until('the first request', () => answers.length === 1);
    say(second);
    await sleep(20);
    register({ webhook: topic, ...change(second) }, id);
    answers[0]?.(200);
    await sleep(100);
    expect(answers).toHaveLength(1);
    expect(notifications.collect(id)).toEqual([]);
  });

  it('sends nothing more over the next channel once the phone turned notifications off', async ({ expect }) => {
    const ntfy = await fakeNtfy();
    let turnOff = () => {};
    const { apns, pushed } = await fakeApns({ status: 500 }, () => turnOff());
    const { notifications, say, create, register } = openNotifications(apns);
    const { id } = register({ apnsToken: APNS_TOKEN, webhook: ntfy.topic });
    turnOff = () => void notifications.remove(id);
    say(create('Chat'));
    await until('the push', () => pushed.length === 1);
    await sleep(100);
    expect(ntfy.published).toEqual([]);
  });

  it('does not let an old push remove the alert of a phone that registered again', async ({ expect }) => {
    const { answers, topic } = await slowNtfy();
    const { notifications, say, create, register } = openNotifications(null);
    const { id } = register({ webhook: topic });
    say(create('Old'));
    await until('the old request', () => answers.length === 1);
    notifications.remove(id);
    register({}, id);
    say(create('New'));
    await sleep(20);
    answers[0]?.(200);
    expect(await until('the new alert', () => notifications.collect(id)?.length)).toBe(1);
    await sleep(50);
    expect(notifications.collect(id)).toHaveLength(1);
  });

  it('does not send a second time when the first send worked but could not be saved', async ({ expect }) => {
    const ntfy = await fakeNtfy();
    let breakDisk = () => {};
    const { apns, pushed } = await fakeApns({ status: 200 }, () => breakDisk());
    const error = vi.fn();
    const { home, say, create, register } = openNotifications(apns, { ...quietLogger, error });
    register({ apnsToken: APNS_TOKEN, webhook: ntfy.topic });
    // A directory cannot be removed as a stale draft file, even by a privileged test runner.
    const draft = join(home.path, 'notifications.json.new');
    breakDisk = () => mkdirSync(draft);
    try {
      say(create('Chat'));
      await until('the post-send save error', () => error.mock.calls.length > 0);
      expect(error).toHaveBeenCalledExactlyOnceWith('a notification could not be saved', expect.objectContaining({ error: expect.stringContaining(draft) }));
      expect(pushed).toHaveLength(1);
      expect(ntfy.published).toEqual([]);
    } finally {
      rmSync(draft, { recursive: true, force: true });
    }
  });

  it('keeps a message that was on its way when the daemon stopped', async ({ expect }) => {
    let asked = 0;
    const url = await listening(() => void asked++);
    const home = makeHome();
    const id = randomUUID();
    const first = await spawnDaemon(home);
    await put(first.api, id, { webhook: `${url}/${TOPIC}` });
    await (await Session.create(first.api)).send('hello');
    await until('the request', () => asked === 1);
    await first.kill('SIGTERM');
    const { api } = await startInProcess(home);
    expect(await api.call('POST', `/v1/notifications/devices/${id}/collect`, {})).toMatchObject({ waiting: [{ message: { kind: 'reply' } }] });
  });

  it('tells two cards with the same call id apart', async ({ expect }) => {
    const { log, notifications, create, register } = openNotifications(null);
    const { id } = register({});
    const chats = [create('One'), create('Two')];
    for (const chat of chats) {
      log.append(chat, [
        { kind: 'turn_started', turnId: 't', text: 'hi', context: '' },
        { kind: 'tool_call', turnId: 't', callId: 'call:0', tool: 'write_file', input: {}, access: 'needs_approval' },
        { kind: 'waiting_approval', turnId: 't', callId: 'call:0', reason: 'writes a file' },
      ]);
    }
    const waiting = await until('both cards', () => (notifications.collect(id)?.length === 2 ? notifications.collect(id) : null));
    const cards = (waiting ?? []).map(({ message }) => notifications.card(decodeURIComponent(message.link.replace('orbit://card/', ''))));
    expect(cards).toEqual(chats.map((sessionId) => ({ sessionId })));
  });

  it('uses the earliest live-redacted tool call and the persona as of the approval', async ({ expect }) => {
    const { log, notifications, secrets, create, register } = openNotifications(null);
    const chat = create('Notes about private-title');
    const other = create('Other chat');
    const { id } = register({ showPreview: true, mutedBots: [chat, 'later'] });
    log.append(chat, [
      { kind: 'turn_started', turnId: 'first', text: '', context: '', persona: { id: 'first', instructions: '' } },
      { kind: 'tool_call', turnId: 'first', callId: 'private-first', tool: 'first-tool', input: {}, access: 'needs_approval' },
      { kind: 'turn_ended', turnId: 'first', status: 'cancelled', reason: '' },
    ]);
    log.append(other, [{ kind: 'tool_call', turnId: 'other', callId: 'private-second', tool: 'other-tool', input: {}, access: 'needs_approval' }]);
    log.append(chat, [
      { kind: 'turn_started', turnId: 'second', text: '', context: '' },
      { kind: 'tool_call', turnId: 'second', callId: 'private-second', tool: 'second-tool', input: {}, access: 'needs_approval' },
      { kind: 'waiting_approval', turnId: 'second', callId: 'private-second', reason: 'writes private-title' },
      { kind: 'turn_started', turnId: 'later', text: '', context: '', persona: { id: 'later', instructions: '' } },
    ]);
    secrets.hideAll([['call', 'private-first'], ['call', 'private-second'], ['title', 'private-title']]);
    const events = log.read(chat);
    const approval = events.find((event) => event.kind === 'waiting_approval');
    const alert = approval && alertFor(approval, () => events.filter(({ seq }) => seq <= approval.seq));
    if (!alert) throw new Error('missing reference alert');
    const [waiting] = await until('the approval', () => {
      const messages = notifications.collect(id);
      return messages?.length ? messages : null;
    });
    expect(waiting?.message).toEqual(messageOf(alert, true));
    expect(waiting?.message).toMatchObject({
      title: 'Notes about [redacted:title]',
      body: 'Needs your approval: first-tool writes [redacted:title]',
    });
    log.append(chat, [{ kind: 'approval_decided', turnId: 'second', callId: 'private-second', decision: 'deny', note: '' }]);
    expect(notifications.collect(id)).toEqual([]);
  });

  it('reads the stored event body for recovered calls and ignores a call that arrived after its approval', async ({ expect }) => {
    const { db, log, notifications, create, register } = openNotifications(null);
    const chat = create('Recovered chat');
    const { id } = register({ showPreview: true });
    // The body is authoritative on replay, even for a row with a legacy kind column.
    db.prepare('INSERT INTO events (session_id, kind, body, created_at) VALUES (?, ?, ?, ?)').run(chat, 'legacy', JSON.stringify({
      kind: 'tool_call', turnId: 't', callId: 'recovered', tool: 'recovered-tool', input: {}, access: 'needs_approval',
    }), new Date().toISOString());
    log.append(chat, [
      { kind: 'waiting_approval', turnId: 't', callId: 'recovered', reason: 'writes' },
      { kind: 'waiting_approval', turnId: 't', callId: 'late', reason: 'writes' },
      { kind: 'tool_call', turnId: 't', callId: 'late', tool: 'late-tool', input: {}, access: 'needs_approval' },
    ]);
    const waiting = await until('both approvals', () => {
      const messages = notifications.collect(id);
      return messages?.length === 2 ? messages : null;
    });
    expect(waiting.map(({ message }) => message.body)).toEqual([
      'Needs your approval: recovered-tool writes',
      'Needs your approval: A tool writes',
    ]);
  });

  it('still finds a Bot after many newer routine runs', ({ expect }) => {
    const { log, notifications, create } = openNotifications(null);
    const chat = create('Chief');
    log.append(chat, [{ kind: 'turn_started', turnId: 't', text: 'hi', context: '', persona: { id: 'chief', instructions: '' } }]);
    for (let run = 0; run < 60; run++) create('Routine: Plants', { kind: 'cron', jobId: 'plants', scheduledFor: '' });
    expect(notifications.bots().map(({ id }) => id)).toEqual(['plants', 'chief']);
    expect(notifications.bot('chief')).toEqual({ id: 'chief', name: 'Chief', sessionId: chat });
    expect(notifications.bot('nobody')).toBeNull();
  });

  it('lists each Bot once with its newest chat', async ({ expect }) => {
    const { notifications, create, say } = openNotifications(null);
    const chat = create('Chat');
    create('Routine: Plants', { kind: 'cron', jobId: 'plants', scheduledFor: '' });
    const newest = create('Routine: Plants', { kind: 'cron', jobId: 'plants', scheduledFor: '' });
    say(chat);
    expect(notifications.bots()).toEqual([
      { id: chat, name: 'Chat', sessionId: chat },
      { id: 'plants', name: 'Plants', sessionId: newest },
    ] satisfies BotView[]);
    expect(notifications.card('missing')).toBeNull();
  });

  // Keep synchronous database setup out of the daemon and approval tests' wait loops.
  describe('the Bot list between changes', { concurrent: false }, () => {
    /** Counts the times that the Bot list is read from the events, which is the cost that the reuse saves. */
    function watched() {
      const rig = openNotifications(null);
      const prepare = vi.spyOn(rig.db, 'prepare');
      const reads = () => prepare.mock.calls.filter(([sql]) => sql.includes('created.session_id AS sessionId') && !sql.includes('WHERE id = ?')).length;
      const other = closeLater(openDatabase(join(rig.home.path, 'agentd.sqlite')));
      return { ...rig, reads, other };
    }
    const ids = (bots: BotView[]) => bots.map(({ sessionId }) => sessionId);
    const insertCreated = (db: ReturnType<typeof openDatabase>, sessionId: string, title = 'Outside') =>
      db.prepare('INSERT INTO events (session_id, kind, body, created_at) VALUES (?, ?, ?, ?)').run(sessionId, 'session_created', JSON.stringify({ kind: 'session_created', title, origin: { kind: 'chat' } }), new Date().toISOString());

    it('reads the events once while nothing changes, and hands out a new list each time', ({ expect }) => {
      const { notifications, create, reads } = watched();
      const chat = create('Chat');
      const first = notifications.bots();
      first[0]!.name = 'changed by the caller';
      first.pop();
      expect(notifications.bots()).toEqual([{ id: chat, name: 'Chat', sessionId: chat }]);
      expect(notifications.bots()).toEqual(notifications.bots());
      expect(reads()).toBe(1);
    });

    it('lists a change made through this connection right away, in the same order', ({ expect }) => {
      const { log, notifications, create, say, reads } = watched();
      const [older, newer] = [create('Older'), create('Newer')];
      expect(ids(notifications.bots())).toEqual([newer, older]);
      say(older);
      expect(ids(notifications.bots())).toEqual([older, newer]);
      log.append(newer, [{ kind: 'turn_started', turnId: 'again', text: 'hi', context: '', persona: { id: 'chief', instructions: '' } }]);
      expect(notifications.bots().map(({ id, sessionId }) => [id, sessionId])).toEqual([['chief', newer], [older, older]]);
      const added = create('Added');
      expect(ids(notifications.bots())).toEqual([added, newer, older]);
      expect(reads()).toBe(4);
    });

    it('lists a change that another connection made, and one that it removed', ({ expect }) => {
      const { notifications, create, other, reads } = watched();
      const chat = create('Chat');
      expect(ids(notifications.bots())).toEqual([chat]);
      insertCreated(other, 'outside-1');
      expect(ids(notifications.bots())).toEqual(['outside-1', chat]);
      expect(reads()).toBe(2);
      other.exec('DROP TRIGGER events_no_delete');
      other.prepare('DELETE FROM events WHERE session_id = ?').run('outside-1');
      expect(ids(notifications.bots())).toEqual([chat]);
      expect(reads()).toBe(3);
    });

    it('lists a removal that this connection made through a bulk delete', ({ expect }) => {
      const { db, notifications, create } = watched();
      const [first, second] = [create('First'), create('Second')];
      expect(ids(notifications.bots())).toEqual([second, first]);
      db.exec('DROP TRIGGER events_no_delete');
      db.exec('DELETE FROM events');
      expect(notifications.bots()).toEqual([]);
    });

    it('never lists a Bot from a transaction that rolled back, and still lists a later write', ({ expect }) => {
      const { db, log, notifications, create, reads } = watched();
      const chat = create('Chat');
      expect(ids(notifications.bots())).toEqual([chat]);
      let inside: BotView[] = [];
      expect(() => log.transaction(() => {
        log.append('pending', [{ kind: 'session_created', title: 'Pending', origin: { kind: 'chat' } }]);
        inside = notifications.bots();
        expect(notifications.bots()).toEqual(inside);
        throw new Error('rolled back');
      })).toThrow('rolled back');
      expect(ids(inside)).toEqual(['pending', chat]);
      expect(db.inTransaction).toBe(false);
      expect(ids(notifications.bots())).toEqual([chat]);
      expect(ids(notifications.bots())).toEqual([chat]);
      const added = create('Added');
      expect(ids(notifications.bots())).toEqual([added, chat]);
      expect(reads()).toBeLessThanOrEqual(7);
    });

    it('lists a rolled back write that nothing read, as it was before', ({ expect }) => {
      const { log, notifications, create } = watched();
      const chat = create('Chat');
      const before = notifications.bots();
      expect(() => log.transaction(() => {
        log.append('pending', [{ kind: 'session_created', title: 'Pending', origin: { kind: 'chat' } }]);
        throw new Error('rolled back');
      })).toThrow('rolled back');
      expect(notifications.bots()).toEqual(before);
      expect(ids(before)).toEqual([chat]);
    });

    it('lists a transaction that commits several chats at once', ({ expect }) => {
      const { log, notifications, create } = watched();
      create('Chat');
      notifications.bots();
      const imported = ['a', 'b', 'c'].map((name) => `import-${name}`);
      log.transaction(() => {
        for (const id of imported) log.append(id, [{ kind: 'session_created', title: id, origin: { kind: 'chat' } }]);
      });
      expect(ids(notifications.bots()).slice(0, 3)).toEqual([...imported].reverse());
    });

    it('hides a secret that was added after the list was read', ({ expect }) => {
      const { secrets, notifications, create, reads } = watched();
      const chat = create('Deploy with hunter2-hunter2-token');
      expect(notifications.bots()).toEqual([{ id: chat, name: 'Deploy with hunter2-hunter2-token', sessionId: chat }]);
      secrets.hide({ DEPLOY_TOKEN: 'hunter2-hunter2-token' });
      expect(notifications.bots()).toEqual([{ id: chat, name: 'Deploy with [redacted:DEPLOY_TOKEN]', sessionId: chat }]);
      expect(reads()).toBe(1);
    });

    it('keeps no list of oversized titles, and still lists them in order', ({ expect }) => {
      const { notifications, create, reads } = watched();
      const huge = 'x'.repeat(100_000);
      const [a, b] = [create(huge), create('Small')];
      expect(notifications.bots().map(({ name, sessionId }) => [name.length, sessionId])).toEqual([[5, b], [100_000, a]]);
      notifications.bots();
      expect(reads()).toBe(2);
    });

    it.for([['77', 1], [77, 2]] as const)('reads the source for routine ID %j according to whether it can size the ID', ([jobId, expectedReads], { expect }) => {
      const { db, notifications, create, reads } = watched();
      const chat = create('Chat');
      db.prepare('INSERT INTO events (session_id, kind, body, created_at) VALUES (?, ?, ?, ?)')
        .run('imported', 'session_created', JSON.stringify({ kind: 'session_created', title: 'Small', origin: { kind: 'cron', jobId, scheduledFor: '' } }), new Date().toISOString());
      const first = notifications.bots();
      expect(first).toEqual([{ id: jobId, name: 'Small', sessionId: 'imported' }, { id: chat, name: 'Chat', sessionId: chat }]);
      expect(notifications.bots()).toEqual(first);
      expect(reads()).toBe(expectedReads);
    });

    it('lists the newest 200 Bots and keeps that limit on reuse', ({ expect }) => {
      const { log, notifications, create, reads } = watched();
      const chats = log.transaction(() => Array.from({ length: 205 }, (_, i) => create(`Chat ${i}`)));
      const first = notifications.bots();
      expect(ids(first)).toEqual(chats.slice(5).reverse());
      expect(notifications.bots()).toEqual(first);
      expect(reads()).toBe(1);
    });

    it('lists the same Bots after a restart on the same file', ({ expect }) => {
      const { home, secrets, notifications, create } = watched();
      const chats = [create('One'), create('Two')];
      const warm = notifications.bots();
      const reopened = closeLater(openDatabase(join(home.path, 'agentd.sqlite')));
      const restarted = new Notifications({ home: home.path, db: reopened, log: new EventLog(reopened, secrets), secrets, logger: quietLogger, apns: null });
      expect(restarted.bots()).toEqual(warm);
      const third = create('Three');
      expect(ids(restarted.bots())).toEqual([third, ...chats.reverse()]);
    });
  });

  it('treats a run that an event started as a run of its routine', async ({ expect }) => {
    const { notifications, say, create, register } = openNotifications(null);
    const [loud, muted] = [register({}), register({ mutedBots: ['plants'] })];
    const runs = ['first', 'second'].map(() => create('Routine: Plants', { kind: 'trigger', jobId: 'plants', source: 'webhook', receivedAt: '' }));
    for (const run of runs) say(run);
    expect(await until('both alerts', () => notifications.collect(loud.id)?.length)).toBe(2);
    expect(notifications.collect(muted.id)).toEqual([]);
    expect(notifications.bots()).toEqual([{ id: 'plants', name: 'Plants', sessionId: runs[1] }]);
  });

  it('goes on after a read of the events fails once', async ({ expect }) => {
    const { log, notifications, register, say, create } = openNotifications(null);
    const { id } = register({});
    const broken = vi.spyOn(log, 'readAll').mockImplementationOnce(() => {
      throw new Error('disk error');
    });
    const chat = create('Chat');
    await until('the failed read', () => broken.mock.calls.length > 0);
    say(chat);
    expect(await until('the next message', () => notifications.collect(id)?.length)).toBe(1);
  });
});
