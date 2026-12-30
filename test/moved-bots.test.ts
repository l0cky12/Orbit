import { once } from 'node:events';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { it, onTestFinished } from 'vitest';
import { FakeProvider } from '../src/fake.js';
import { enlist } from './cast.js';
import { FakeClouds, FLY_TOKEN } from './fake-clouds.js';
import { call, makeHome, runEverything, scripted, Session, startInProcess, until, type Home } from './helpers.js';

const { createRelay } = (await import(new URL('../apps/mobile/relay/orbit-relay.mjs', import.meta.url).href)) as { createRelay(options: { home: string }): Server };

const MODEL_KEY = 'sk-or-canary-model-key-0123456789';
const MOVE = { bot: 'bot-pip', cloud: 'fly', computer: 'dev', provider: 'openrouter', model: 'claude-test' };
const filesWith = (home: Home, text: string) =>
  readdirSync(home.path, { recursive: true, encoding: 'utf8' }).filter((name) => statSync(join(home.path, name)).isFile() && readFileSync(join(home.path, name), 'latin1').includes(text));
const write = (path: string, content = path) => call('write_file', { path, content });
const run = (sh: string) => call('run_command', scripted({ sh, js: '' }));

type Chat = { messages: { role: string; content?: string | null }[]; tools?: { function: { name: string } }[] };
/** The model of the box, over HTTP, so that a test sees the exact bytes. It makes the calls that the last message names, like FakeProvider. */
async function modelThere() {
  const requests: string[] = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += String(chunk);
    if (request.method === 'GET') return void response.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[]}');
    requests.push(body);
    const { messages, tools } = JSON.parse(body) as Chat;
    const last = messages.findLastIndex(({ role }) => role === 'user');
    const text = String(messages[last]?.content ?? '');
    const asked = tools?.length ? [...text.matchAll(/^call (\S+) (.+)$/gm)][messages.slice(last).filter(({ role }) => role === 'tool').length] : undefined;
    const delta = asked ? { tool_calls: [{ index: 0, id: `call_${requests.length}`, function: { name: asked[1], arguments: asked[2] } }] } : { content: tools?.length ? 'Done there' : '{"match":"none","risk":"risky","reason":"unknown"}' };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const part = (choice: object) => `data: ${JSON.stringify({ model: 'served', choices: [{ index: 0, ...choice }] })}\n\n`;
    response.end(`${part({ delta, finish_reason: null })}${part({ delta: {}, finish_reason: asked ? 'tool_calls' : 'stop' })}data: [DONE]\n\n`);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() => void server.close());
  return { requests, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
}

/** The laptop is one agentd. The box is another one behind the relay that a real box uses. Only the cloud is a stand-in. */
async function open({ moved = true, mode = 'run' as 'run' | 'auto' } = {}) {
  const clouds = new FakeClouds();
  const laptop = { home: makeHome(), provider: new FakeProvider() };
  const model = await modelThere();
  const box = { home: makeHome({ provider: { kind: 'openrouter', model: 'unused', baseURL: model.url } }), provider: model };
  let relay: Server | undefined;
  let port = 0;
  const connect = async () => {
    const next = createRelay({ home: box.home.path }).listen(port, '127.0.0.1');
    await once(next, 'listening');
    ({ port } = next.address() as AddressInfo);
    relay = next;
  };
  const cut = async () => {
    relay?.closeAllConnections();
    await new Promise((resolve) => (relay ? relay.close(resolve) : resolve(null)));
  };
  onTestFinished(cut);
  const start = async () => startInProcess(laptop.home, laptop.provider, { cloudFetch: clouds.fetch, movedBots: { addressOf: () => `http://127.0.0.1:${port}`, retryMs: 50, giveUpAfterMs: 1_500 } });
  const first = await start();
  const { api } = first;
  if (mode === 'run') await runEverything(api);
  await api.call('PUT', '/v1/byo-boxes/fly/token', { value: FLY_TOKEN });
  await api.call('POST', '/v1/byo-boxes/fly/boxes', { name: 'dev', region: 'iad', size: '2x-2gb' });
  writeFileSync(join(box.home.path, 'token'), String(clouds.apps[0]!.secrets.ORBIT_BOX_TOKEN), { mode: 0o600 });
  const there = await startInProcess(box.home, null);
  await connect();
  const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
  const pip = Pip!;
  if (moved) {
    await pip.send(call('use_cloud_computer', MOVE));
    await answer(first.api, pip, { key: MODEL_KEY });
    await pip.settled();
  }
  return { clouds, laptop, box, api, daemon: first.daemon, boxApi: there.api, port: () => port, start, connect, cut, pip, quill: Quill! };
}
async function answer(api: Awaited<ReturnType<typeof startInProcess>>['api'], chat: Session, values: Record<string, string>) {
  const [card] = (await chat.settled()).approvals;
  return api.call('POST', `/v1/sessions/${chat.id}/vault-forms/${card?.callId}`, { values });
}
async function thisTurn(chat: Session) {
  const events = await chat.events();
  return events.slice(events.findLastIndex(({ kind }) => kind === 'turn_started'));
}
const services = (clouds: FakeClouds) => (clouds.apps[0]!.machines[0]!.config.services as { autostop: string; min_machines_running: number }[]).map(({ autostop, min_machines_running: least }) => [autostop, least]);

it('moves a Bot after a private form, and then the box does the work', async ({ expect }) => {
  const { clouds, laptop, box, api, pip } = await open({ moved: false });
  expect(services(clouds)).toEqual([['stop', 0]]);
  const { approvals } = await pip.send(call('use_cloud_computer', MOVE));
  expect(approvals).toMatchObject([{ reason: 'moves Pip to dev on Fly.io, where it uses claude-test from OpenRouter', form: { title: 'Move Pip to dev', button: 'Move' } }]);
  await expect(answer(api, pip, {})).rejects.toThrow(/dev has no key for this model yet/);
  expect(await answer(api, pip, { key: MODEL_KEY })).toEqual({ result: 'saved' });
  await pip.settled();
  expect(services(clouds)).toEqual([['off', 1]]);

  const before = laptop.provider.requests.length;
  await pip.send(`${write('there.txt')}\nHello box`);
  expect(laptop.provider.requests).toHaveLength(before);
  expect([box.home.read('there.txt'), laptop.home.read('there.txt')]).toEqual(['there.txt', null]);
  expect((await pip.results()).at(-1)).toMatchObject({ status: 'ok' });
  expect(await pip.view()).toMatchObject({ status: 'idle', lastTurn: { status: 'completed' } });
  expect(JSON.stringify(box.provider.requests)).toContain('cloud computer dev');

  expect(filesWith(laptop.home, MODEL_KEY)).toEqual([]);
  for (const seen of [laptop.provider.requests, box.provider.requests, await pip.events()]) expect(JSON.stringify(seen)).not.toContain(MODEL_KEY);
});

it('goes on while this computer is off, and shows the whole answer once afterwards', async ({ expect }) => {
  const { box, daemon, pip, start } = await open();
  await pip.post(`${run('sleep 2; echo one > one.txt')}\n${write('two.txt')}`);
  await until('the first command there', async () => (await thisTurn(pip)).some(({ kind }) => kind === 'tool_started'));
  await daemon.stop();
  expect(box.home.read('one.txt')).toBeNull();
  await until('both steps there', () => box.home.read('two.txt'));
  const { api } = await start();
  const again = new Session(api, pip.id);
  expect(await again.settled()).toMatchObject({ status: 'idle', lastTurn: { status: 'completed' } });
  const events = await thisTurn(again);
  const calls = events.flatMap((event) => ('callId' in event ? [`${event.kind} ${event.callId}`] : []));
  expect(new Set(calls).size).toBe(calls.length);
  expect(events.filter(({ kind }) => kind === 'tool_result')).toHaveLength(2);
  expect(events.filter(({ kind }) => kind === 'turn_ended')).toHaveLength(1);
});

it('takes up a turn again after the connection broke, and runs nothing twice', async ({ expect }) => {
  const { box, pip, cut, connect } = await open();
  await pip.post(`${run('sleep 1; echo x >> count.txt')}\n${write('end.txt')}`);
  await until('the command there', async () => (await thisTurn(pip)).some(({ kind }) => kind === 'tool_started'));
  await cut();
  await until('the end there', () => box.home.read('end.txt'));
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  expect((await pip.view()).status).toBe('running');
  await connect();
  expect(await pip.settled()).toMatchObject({ lastTurn: { status: 'completed' } });
  expect(box.home.read('count.txt')).toBe('x\n');
});

it('gives up a message that never arrived, and then takes the next one', async ({ expect }) => {
  const { box, pip, cut, connect } = await open();
  await cut();
  expect(await pip.send(write('lost.txt'))).toMatchObject({ lastTurn: { status: 'failed', reason: expect.stringMatching(/^The message did not arrive\. dev on Fly\.io/) } });
  await connect();
  await pip.send(write('next.txt'));
  expect([box.home.read('lost.txt'), box.home.read('next.txt')]).toEqual([null, 'next.txt']);
});

it('passes on the answer to a card, and a stop', async ({ expect }) => {
  const { box, boxApi, pip } = await open({ mode: 'auto' });
  const { approvals } = await pip.send(`${write('yes.txt')}\n${write('no.txt')}`);
  expect(approvals).toHaveLength(1);
  expect(box.home.read('yes.txt')).toBeNull();
  await pip.decideNext('approve');
  await pip.decideNext('deny');
  await pip.settled();
  expect([box.home.read('yes.txt'), box.home.read('no.txt')]).toEqual(['yes.txt', null]);

  await pip.post(run('sleep 30; echo late > late.txt'));
  const [asked] = (await pip.settled()).approvals;
  await pip.decide(asked!.callId, 'approve');
  const running = async () => (await boxApi.call<{ sessions: { status: string }[] }>('GET', '/v1/sessions')).sessions.some(({ status }) => status !== 'idle');
  await until('the work there', running);
  await pip.stop();
  await until('the end of the work there', async () => !(await running()));
  expect((await pip.view()).lastTurn).toMatchObject({ status: 'cancelled' });
  await pip.send('Still there?');
  expect((await pip.view()).lastTurn).toMatchObject({ status: 'completed' });
});

it('takes the rules of this computer along before anything runs there', async ({ expect }) => {
  const { api, box, boxApi, pip } = await open();
  await api.call('PUT', '/v1/tools/write_file/rule', { rule: 'deny' });
  await pip.send(write('blocked.txt'));
  expect(box.home.read('blocked.txt')).toBeNull();
  await api.call('DELETE', '/v1/tools/write_file/rule');
  await api.call('PUT', '/v1/permissions', { ...(await api.call<object>('GET', '/v1/permissions')), mode: 'auto', neverAllow: ['Never delete files'] });
  await pip.send('Hello');
  expect(await boxApi.call('GET', '/v1/permissions')).toMatchObject({ mode: 'auto', neverAllow: ['Never delete files'] });
  expect((await pip.send(write('asks.txt'))).approvals).toHaveLength(1);
});

it('keeps a secret that the Bot asks for there on the box', async ({ expect }) => {
  const SECRET = 'canary-there-only-5521';
  const { api, laptop, box, boxApi, pip } = await open();
  await pip.send(call('request_secret_form', { name: 'THERE_KEY', title: 'A key', fields: [{ name: 'value', label: 'Key' }] }));
  expect(await answer(api, pip, { value: SECRET })).toEqual({ result: 'saved' });
  await pip.settled();
  expect((await api.call<{ entries: unknown[] }>('GET', '/v1/vault')).entries).toEqual([]);
  expect((await boxApi.call<{ entries: unknown[] }>('GET', '/v1/vault')).entries).toHaveLength(1);
  for (const seen of [laptop.provider.requests, box.provider.requests, await pip.events()]) expect(JSON.stringify(seen)).not.toContain(SECRET);
  expect(filesWith(laptop.home, SECRET)).toEqual([]);
});

it('changes no setting from the box, and says what does not reach it', async ({ expect }) => {
  const { api, pip } = await open();
  await pip.send(call('change_setting', { change: { setting: 'theme', value: 'dark' } }));
  expect((await pip.results()).at(-1)).toMatchObject({ status: 'denied' });
  await expect(pip.post('Attached file: attachments/0123abcd/a.txt (text/plain, 1 KB)')).rejects.toThrow(/files do not reach a cloud computer yet/);
  expect(await api.call('GET', '/v1/rooms')).not.toHaveProperty('pendingSettings');
});

it('does not move to a box that cannot take the rules along', async ({ expect }) => {
  const { api, pip, cut, port } = await open({ moved: false });
  await cut();
  const old = createServer((_, response) => void response.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"there is no such endpoint"}')).listen(port(), '127.0.0.1');
  await once(old, 'listening');
  onTestFinished(() => void old.close());
  await pip.send(call('use_cloud_computer', MOVE));
  await expect(answer(api, pip, { key: MODEL_KEY })).rejects.toThrow(/older Skydocked that cannot take the rules/);
  expect((await pip.view()).approvals).toHaveLength(1);
});

it('comes back to this computer, and lets the box sleep again', async ({ expect }) => {
  const { clouds, api, laptop, box, pip } = await open();
  await pip.post(run('sleep 1'));
  await expect(api.call('DELETE', '/v1/desktop/bots/bot-pip/computer')).rejects.toThrow(/still working/);
  await pip.settled();
  expect(await api.call('DELETE', '/v1/desktop/bots/bot-pip/computer')).toEqual({ computers: {} });
  expect(services(clouds)).toEqual([['stop', 0]]);
  await pip.send(write('home.txt'));
  expect([laptop.home.read('home.txt'), box.home.read('home.txt')]).toEqual(['home.txt', null]);
});
