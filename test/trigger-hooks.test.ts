import { createHmac } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { json } from 'node:stream/consumers';
import { join } from 'node:path';
import { describe, it, vi } from 'vitest';
import type { ApiClient } from '../src/client.js';
import type { SessionView } from '../src/engine.js';
import type { Routine, RoutineRun } from '../src/routines/routines.js';
import { EncryptedFileKeychain, type Keychain } from '../src/keychain.js';
import { EventSchedule } from '../src/triggers/event.js';
import { Hooks } from '../src/triggers/hooks.js';
import { Triggers, type LoggedEvent } from '../src/triggers/triggers.js';
import { makeClockRig } from './clock-rig.js';
import { FakeProvider } from '../src/fake.js';
import { runEverything, call, everythingServer, makeHome, Session, startInProcess, touch, until } from './helpers.js';

type Answer = { status: number; body: unknown };
type Overview = { events: LoggedEvent[]; hook: { url: string; isPublic: boolean; hasSecret: boolean } };

const now = () => Math.floor(Date.now() / 1000);

function standard(secret: string, body: string, { id = 'msg_1', sentAt = now() } = {}): Record<string, string> {
  const signature = createHmac('sha256', Buffer.from(secret.replace('whsec_', ''), 'base64')).update(`${id}.${sentAt}.${body}`).digest('base64');
  return { 'webhook-id': id, 'webhook-timestamp': String(sentAt), 'webhook-signature': `v1,${signature}` };
}
const github = (secret: string, body: string, event = 'push') => ({ 'x-github-event': event, 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` });

/** Sends the Host header that Tailscale Funnel passes on, which `fetch` does not allow. */
function deliver(url: string, body: string | Buffer, headers: Record<string, string> = {}, host = 'box.tailnet.ts.net'): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const sent = request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers, host } }, (response) => {
      const status = response.statusCode ?? 0;
      void json(response.setEncoding('utf8')).then(
        (body) => resolve({ status, body }),
        (cause: unknown) => reject(new Error(`Cannot read webhook response (HTTP ${status})`, { cause })),
      );
    });
    sent.on('error', reject);
    sent.end(body);
  });
}

it('reads a split UTF-8 webhook response and rejects empty, malformed or interrupted replies', async ({ expect }) => {
  const server = createServer((request, response) => {
    request.resume();
    response.statusCode = 202;
    if (request.url === '/empty') return response.end();
    if (request.url === '/invalid') return response.end('{');
    if (request.url === '/truncated') {
      response.writeHead(202, { 'content-length': 100 });
      return response.write('{}', () => response.destroy());
    }
    const payload = Buffer.from('{"message":"café"}');
    const split = payload.indexOf('é') + 1;
    response.write(payload.subarray(0, split), () => response.end(payload.subarray(split)));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const path of ['empty', 'invalid', 'truncated']) await expect(deliver(`${url}/${path}`, '{}')).rejects.toThrow('HTTP 202');
    expect(await deliver(url, '{}')).toEqual({ status: 202, body: { message: 'café' } });
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

async function start({ signing = 'standard', prompt = 'say hello', config = {} }: { signing?: string; prompt?: string; config?: Record<string, unknown> } = {}) {
  const home = makeHome(config);
  const { api, daemon } = await startInProcess(home);
  const create = (more: Record<string, unknown> = {}) => api.call<Routine>('POST', '/v1/routines', { title: 'Hook', prompt, schedule: { kind: 'event', source: { kind: 'webhook', signing }, ...more } });
  const { id } = await create();
  const { secret } = await api.call<{ secret: string }>('POST', `/v1/routines/${id}/hook-secret`, {});
  const overview = () => api.call<Overview>('GET', `/v1/routines/${id}/events`);
  const runs = async () => (await api.call<{ runs: RoutineRun[] }>('GET', `/v1/routines/${id}/runs`)).runs;
  return { home, api, daemon, create, id, secret, overview, runs, url: `${daemon.url}/hooks/${id}` };
}
const REFUSED = { status: 401, body: { error: 'there is no webhook here with this signature' } };
const ACCEPTED = { status: 202, body: { accepted: true } };

describe('a signed webhook', () => {
  it('refuses delivery while Vault redaction is unavailable and accepts the retry', async ({ expect }) => {
    const { home, url, secret, overview } = await start();
    writeFileSync(join(home.path, 'vault-in-use'), '');
    const locked = vi.spyOn(EncryptedFileKeychain.prototype, 'list').mockRejectedValueOnce(new Error('locked'));
    try {
      const headers = standard(secret, '{}');
      expect((await deliver(url, '{}', headers)).status).toBe(503);
      expect((await overview()).events).toEqual([]);
      expect(await deliver(url, '{}', headers)).toEqual(ACCEPTED);
    } finally {
      locked.mockRestore();
    }
  });

  it('reviews skipped matches without changing the hourly limit or starting more work', async ({ expect }) => {
    const { api, id, url, secret, daemon, home } = await start();
    const path = `/v1/routines/${id}`;
    await api.call('PATCH', path, { schedule: { kind: 'event', source: { kind: 'webhook' }, maxRunsPerHour: 1 } });
    for (const key of ['one', 'two']) expect(await deliver(url, '{}', standard(secret, '{}', { id: key }))).toEqual(ACCEPTED);
    expect((await api.call<Routine>('GET', path)).health?.skipped).toBe(1);
    await daemon.stop();
    const again = await startInProcess(home);
    expect((await again.api.call<Routine>('GET', path)).health?.skipped).toBe(1);
    const review = (through: number) => again.api.call('POST', path + '/review-skipped', { through });
    await expect(review(0)).rejects.toThrow();
    await expect(review(2)).rejects.toThrow();
    await review(1);
    expect((await again.api.call<Routine>('GET', path)).health).toBeUndefined();
    expect((await again.api.call<{ runs: RoutineRun[] }>('GET', path + '/runs')).runs).toHaveLength(1);
  });

  it('starts a run for a Standard Webhooks signature, once for each message', async ({ expect }) => {
    const { url, secret, overview, runs } = await start();
    const body = JSON.stringify({ type: 'deploy.failed', status: 'failure' });
    expect(await deliver(url, body, standard(secret, body))).toEqual(ACCEPTED);
    expect(await deliver(url, body, standard(secret, body))).toEqual(ACCEPTED);
    expect((await overview()).events).toMatchObject([{ type: 'deploy.failed', outcome: 'matched', payload: { status: 'failure' } }]);
    expect(await runs()).toMatchObject([{ trigger: 'event' }]);
  });

  it('starts a run for a GitHub signature, and not again when only the delivery id changes', async ({ expect }) => {
    const { url, secret, overview } = await start({ signing: 'github' });
    const body = JSON.stringify({ ref: 'refs/heads/main' });
    expect(await deliver(url, '{"zen":"x"}', github(secret, '{"zen":"x"}', 'ping'))).toEqual(ACCEPTED);
    expect(await deliver(url, body, { ...github(secret, body), 'x-github-delivery': '1' })).toEqual(ACCEPTED);
    expect(await deliver(url, body, { ...github(secret, body), 'x-github-delivery': '2' })).toEqual(ACCEPTED);
    expect((await overview()).events.map(({ type }) => type)).toEqual(['push']);
  });

  it('starts a run for each failed attempt of a GitHub workflow with the conditions from the reference', async ({ expect }) => {
    const { api, id, url, secret, overview, runs } = await start({ signing: 'github' });
    const filter = [{ path: 'type', op: 'is', value: 'workflow_run' }, { path: '$.action', op: 'is', value: 'completed' }, { path: 'status', op: 'is', value: 'failure' }];
    await api.call('PATCH', `/v1/routines/${id}`, { schedule: { kind: 'event', source: { kind: 'webhook', signing: 'github' }, filter } });
    const send = async (action: string, attempt: number, conclusion: string | null, event = 'workflow_run') => {
      const body = JSON.stringify({ action, [event]: { id: 9, run_attempt: attempt, conclusion } });
      expect(await deliver(url, body, github(secret, body, event))).toEqual(ACCEPTED);
    };
    await send('requested', 1, null);
    await send('completed', 1, 'failure', 'check_suite');
    await send('completed', 1, 'failure');
    await send('completed', 2, 'failure');
    await send('completed', 3, 'success');
    expect((await overview()).events.reverse().map(({ outcome }) => outcome)).toEqual(['filtered', 'filtered', 'matched', 'matched', 'filtered']);
    expect(await runs()).toHaveLength(2);
  });

  it('answers a wrong signature, an old one, the wrong kind and an unknown address the same way', async ({ expect }) => {
    const { url, secret, overview, daemon, create } = await start();
    const { id: withoutSecret } = await create();
    const body = '{"a":1}';
    const refused: [string, string, Record<string, string>][] = [
      [url, body, {}],
      [url, '{"a":2}', standard(secret, body)],
      [url, body, standard(`whsec_${Buffer.from('another secret').toString('base64')}`, body)],
      [url, body, { ...standard(secret, body), 'webhook-id': 'msg_2' }],
      [url, body, standard(secret, body, { sentAt: now() - 301 })],
      [url, body, standard(secret, body, { sentAt: now() + 301 })],
      [url, body, github(secret, body)],
      [`${daemon.url}/hooks/${withoutSecret}`, body, standard(secret, body)],
      [`${daemon.url}/hooks/nothing`, body, standard(secret, body)],
    ];
    for (const [address, sent, headers] of refused) expect(await deliver(address, sent, headers), JSON.stringify(headers)).toEqual(REFUSED);
    expect((await overview()).events).toEqual([]);
  });

  it('refuses a body that is too large or not JSON', async ({ expect }) => {
    const { url, secret } = await start();
    expect((await deliver(url, 'x'.repeat(262_145), standard(secret, ''))).status).toBe(413);
    expect((await deliver(url, 'hello', standard(secret, 'hello'))).status).toBe(400);
    const deep = `${'['.repeat(50_000)}${']'.repeat(50_000)}`;
    expect((await deliver(url, deep, standard(secret, deep))).status).toBe(400);
  });

  it('answers a request without a signature before its body arrives, and drops a signed one that stalls', async ({ expect }) => {
    const { url } = await start();
    const stall = (headers: Record<string, string>) =>
      new Promise<number | 'dropped'>((resolve) => {
        const sent = request(url, { method: 'POST', headers: { ...headers, 'content-length': '1000' } }, (response) => resolve(response.statusCode ?? 0));
        sent.on('error', () => resolve('dropped'));
        sent.write('{');
      });
    expect(await stall({})).toBe(401);
    expect(await stall({ 'webhook-signature': 'v1,none' })).toBe('dropped');
  });

  it('opens nothing else to the outside', async ({ expect }) => {
    const { daemon } = await start();
    const authorization = `Bearer ${daemon.token}`;
    for (const path of ['/v1/routines', '/v1/sessions', '/hooks', '/hooks/a/b']) expect((await deliver(`${daemon.url}${path}`, '{}', { authorization })).status, path).toBe(401);
  });

  it('stops taking the old secret after a rotation, and shows the new one only once', async ({ expect }) => {
    const { url, secret, api, id, overview, home } = await start({ config: { publicUrl: 'https://box.tailnet.ts.net/' } });
    const { secret: next } = await api.call<{ secret: string }>('POST', `/v1/routines/${id}/hook-secret`, {});
    expect(await deliver(url, '{}', standard(secret, '{}'))).toEqual(REFUSED);
    expect(await deliver(url, '{}', standard(next, '{}'))).toEqual(ACCEPTED);
    const view = await overview();
    expect(view.hook).toEqual({ url: `https://box.tailnet.ts.net/hooks/${id}`, isPublic: true, hasSecret: true });
    expect(JSON.stringify([view, await api.call('GET', '/v1/routines')])).not.toContain(next);
    const files = readdirSync(home.path, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
    expect(files.length).toBeGreaterThan(3);
    for (const file of files) expect(readFileSync(join(file.parentPath, file.name)).includes(next.replace('whsec_', '')), file.name).toBe(false);
  });

  it('loses its secret when the routine stops being a webhook', async ({ expect }) => {
    const { url, secret, api, id, overview } = await start();
    const change = (schedule: unknown) => api.call('PATCH', `/v1/routines/${id}`, { schedule });
    await change({ kind: 'interval', everySeconds: 3_600 });
    await change({ kind: 'event', source: { kind: 'webhook' } });
    expect((await overview()).hook.hasSecret).toBe(false);
    expect(await deliver(url, '{}', standard(secret, '{}'))).toEqual(REFUSED);
  });

  it('keeps its secret over a restart, and loses it when the routine is deleted', async ({ expect }) => {
    const { daemon, home, id, secret } = await start();
    await daemon.stop();
    const again = await startInProcess(home);
    expect(await deliver(`${again.daemon.url}/hooks/${id}`, '{}', standard(secret, '{}'))).toEqual(ACCEPTED);
    await again.api.call('DELETE', `/v1/routines/${id}`);
    expect(await deliver(`${again.daemon.url}/hooks/${id}`, '{}', standard(secret, '{}', { id: 'msg_2' }))).toEqual(REFUSED);
  });
});

const waiting = (api: ApiClient, sessionId: string) =>
  until('the call to wait', async () => {
    const view = await api.call<SessionView>('GET', `/v1/sessions/${sessionId}`);
    return view.status !== 'running' && view;
  });

describe('a webhook when the keychain is slow or locked', () => {
  const makeHooks = (openVault: () => Promise<Keychain>) => {
    const { db, routines, secrets } = makeClockRig();
    const { id } = routines.create({ title: 'Hook', prompt: 'say hello', schedule: EventSchedule.parse({ kind: 'event', source: { kind: 'webhook' } }) });
    const triggers = new Triggers({ db, routines, secrets });
    return { id, routines, hooks: new Hooks({ routines, triggers, secrets, openVault, logger: { info: () => {}, error: () => {} } }) };
  };

  it('answers as if the address did not exist, and works once the keychain opens', async ({ expect }) => {
    const secret = `whsec_${Buffer.alloc(32, 7).toString('base64')}`;
    let isLocked = true;
    const { id, hooks } = makeHooks(async () => {
      if (isLocked) throw new Error('locked');
      return { get: async () => secret } as unknown as Keychain;
    });
    const send = () => hooks.receive(id, standard(secret, '{}'), Buffer.from('{}'));
    expect(await send()).toBe('refused');
    isLocked = false;
    expect(await send()).toBe('accepted');
  });

  it('says that it cannot tell whether there is a secret', async ({ expect }) => {
    const { id, hooks } = makeHooks(() => Promise.reject(new Error('the keychain is locked')));
    expect(await hooks.hasSecret(id)).toBeNull();
  });

  it('keeps no secret that a slow read brings after the routine stopped being a webhook', async ({ expect }) => {
    let answer: (secret: string) => void = () => {};
    const slow = new Promise<string>((resolve) => (answer = resolve));
    const { id, hooks, routines } = makeHooks(async () => ({ get: () => slow, delete: async () => {} }) as unknown as Keychain);
    const reading = hooks.hasSecret(id);
    const [before, after] = [routines.get(id), routines.update(id, { schedule: { kind: 'interval', everySeconds: 3_600 } })];
    if (before) await hooks.settle(before, after);
    answer('whsec_b2xk');
    await reading;
    expect(await hooks.hasSecret(id)).toBe(false);
  });

  it('reads the keychain once for requests at the same time', async ({ expect }) => {
    let reads = 0;
    const { id, hooks } = makeHooks(async () => ({ get: async () => (reads++, null) }) as unknown as Keychain);
    await Promise.all(Array.from({ length: 20 }, () => hooks.receive(id, {}, Buffer.from('{}'))));
    expect(reads).toBe(1);
  });
});

describe('a run that an event started', () => {
  const COMMAND = call('run_command', touch('made.txt'));

  it('asks before passing an outside event to a worker with ordinary tool rules', async ({ expect }) => {
    const { api, url, secret, runs } = await start({ prompt: call('spawn_subagent', { title: 'Check report', task: 'Read the report' }) });
    await deliver(url, '{}', standard(secret, '{}'));
    const view = await waiting(api, (await runs())[0]?.sessionId ?? '');
    expect(view.approvals).toMatchObject([{ tool: 'spawn_subagent', reason: 'an outside event started this run' }]);
  });

  it('asks before an outside event writes a Page', async ({ expect }) => {
    const { api, url, secret, runs } = await start({ prompt: call('write_page', { title: 'Report', content: 'Details' }) });
    await deliver(url, '{}', standard(secret, '{}'));
    const view = await waiting(api, (await runs())[0]?.sessionId ?? '');
    expect(view.approvals).toMatchObject([{ tool: 'write_page' }]);
  });

  it('asks for commands started by outside events under Auto-review', async ({ expect }) => {
    const { api, url, secret, runs, home } = await start({ prompt: COMMAND });
    await deliver(url, '{}', standard(secret, '{}'));
    const [run] = await runs();
    const view = await waiting(api, run?.sessionId ?? '');
    expect(view).toMatchObject({ status: 'waiting_approval', approvals: [{ tool: 'run_command', reason: 'runs a program; an outside event started this run' }] });
    expect(home.read('made.txt')).toBeNull();
    await api.call('POST', `/v1/sessions/${view.id}/approvals/${view.approvals[0]?.callId}`, { decision: 'approve' });
    expect((await waiting(api, view.id)).lastTurn?.status).toBe('completed');
    expect(home.read('made.txt')).toBe('');
  });

  it('runs commands started by outside events under Run everything', async ({ expect }) => {
    const { api, url, secret, runs, home } = await start({ prompt: COMMAND });
    await runEverything(api);
    await deliver(url, '{}', standard(secret, '{}'));
    const view = await waiting(api, (await runs())[0]?.sessionId ?? '');
    expect(view.approvals).toEqual([]);
    expect(home.read('made.txt')).toBe('');
    expect((await new Session(api, view.id).events()).some(e => e.kind === 'tool_started')).toBe(true);
  });

  it('asks before a connector tool, although the user listed it as safe', async ({ expect }) => {
    const { api, url, secret, runs } = await start({
      prompt: call('mcp__everything__echo', { message: 'hi' }),
      config: { mcpServers: { everything: { command: process.execPath, args: [everythingServer], safeTools: ['echo'] } } },
    });
    expect((await (await Session.create(api)).send(call('mcp__everything__echo', { message: 'hi' }))).approvals).toMatchObject([{ tool: 'mcp__everything__echo' }]);
    await deliver(url, '{}', standard(secret, '{}'));
    const view = await waiting(api, (await runs())[0]?.sessionId ?? '');
    expect(view.approvals).toMatchObject([{ tool: 'mcp__everything__echo' }]);
    await api.call('POST', `/v1/sessions/${view.id}/approvals/${view.approvals[0]?.callId}`, { decision: 'approve' });
    expect((await waiting(api, view.id)).lastTurn?.status).toBe('completed');
  });

  it('still marks what came from the event after the conversation is summarized', async ({ expect }) => {
    const provider = new FakeProvider();
    const home = makeHome({ compactAtTokens: 1_500 });
    const { api, daemon } = await startInProcess(home, provider);
    const { id } = await api.call<Routine>('POST', '/v1/routines', { title: 'Hook', prompt: 'say hello', schedule: { kind: 'event', source: { kind: 'webhook' } } });
    const { secret } = await api.call<{ secret: string }>('POST', `/v1/routines/${id}/hook-secret`, {});
    const body = JSON.stringify({ note: 'x'.repeat(8_000) });
    await deliver(`${daemon.url}/hooks/${id}`, body, standard(secret, body));
    const [run] = (await api.call<{ runs: RoutineRun[] }>('GET', `/v1/routines/${id}/runs`)).runs;
    const sessionId = run?.sessionId ?? '';
    await waiting(api, sessionId);
    await api.call('POST', `/v1/sessions/${sessionId}/messages`, { text: 'and now?' });
    await until('the answer', async () => (await waiting(api, sessionId)).lastTurn?.turnId !== run?.id);
    const sent = JSON.stringify(provider.requests.at(-1)?.messages);
    expect(sent).toContain('Summary of the conversation so far: It retells an outside event that other people wrote.');
    expect(JSON.stringify(provider.requests.find(({ allowTools }) => !allowTools)?.messages)).toContain('Say which parts come from the outside event');
  });
});
