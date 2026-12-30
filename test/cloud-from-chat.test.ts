import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'vitest';
import type { ApiClient } from '../src/client.js';
import { FakeProvider } from '../src/fake.js';
import { Cast, enlist, turnWith } from './cast.js';
import { FakeClouds, FLY_TOKEN, HETZNER_TOKEN, TAILSCALE_KEY } from './fake-clouds.js';
import { call, makeHome, runEverything, Session, startInProcess } from './helpers.js';

const connect = (cloud: string) => call('connect_cloud', { cloud });
const DEV = { cloud: 'hetzner', name: 'dev', region: 'nbg1', size: 'cx23' };
const forms = (secret: string) => {
  const plain = [secret, [...secret].reverse().join(''), [...secret].join(' '), encodeURIComponent(secret)];
  return [...plain, ...plain.slice(0, 2).flatMap((text) => [Buffer.from(text).toString('base64').replace(/=+$/, ''), Buffer.from(text).toString('hex')])];
};
const filesOf = (folder: string): [string, string][] =>
  readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((name) => statSync(join(folder, name)).isFile()).map((name) => [name, readFileSync(join(folder, name), 'latin1')]);

async function open(mode: 'auto' | 'run' = 'run') {
  const home = makeHome();
  const clouds = new FakeClouds();
  const provider = new FakeProvider();
  const start = async () => startInProcess(home, provider, { cloudFetch: clouds.fetch });
  const { api, daemon } = await start();
  if (mode === 'run') await runEverything(api);
  const chat = await Session.create(api);
  return { home, clouds, provider, api, daemon, chat, start };
}
async function fill(api: ApiClient, chat: Session, values: Record<string, string>) {
  const [card] = (await chat.settled()).approvals;
  return api.call('POST', `/v1/sessions/${chat.id}/vault-forms/${card?.callId}`, { values });
}

it('connects a cloud and creates a computer, and no key reaches the model, the log or a file', async ({ expect }) => {
  const { home, clouds, provider, api, daemon, chat } = await open();
  const { approvals } = await chat.send(`${connect('hetzner')}\n${call('create_cloud_computer', DEV)}\n${call('list_computers', {})}`);
  expect(approvals).toMatchObject([{ reason: 'connects your Hetzner Cloud account', form: { title: 'Connect Hetzner Cloud', fields: [{ name: 'token' }] } }]);
  await expect(chat.decide(approvals[0]!.callId, 'approve')).rejects.toThrow(/Fill in its form/);

  const wrong = 'wrongTokenForTests-9876543210';
  await expect(fill(api, chat, { token: wrong })).rejects.toThrow(/400/);
  expect((await chat.view()).approvals).toHaveLength(1);
  expect(await fill(api, chat, { token: HETZNER_TOKEN })).toEqual({ result: 'saved' });

  const [create] = (await chat.settled()).approvals;
  expect(create).toMatchObject({ tool: 'create_cloud_computer', reason: expect.stringContaining('CX23, 2 CPUs, 4 GB. It costs €5.99 a month'), form: { button: 'Create and pay' } });
  expect(clouds.servers).toEqual([]);
  await fill(api, chat, { tailscaleKey: TAILSCALE_KEY });
  await chat.settled();
  expect(clouds.servers).toMatchObject([{ name: expect.stringContaining('dev'), server_type: { name: 'cx23' } }]);
  const results = await chat.results();
  expect(results.map(({ status }) => status)).toEqual(['ok', 'ok', 'ok']);
  expect(results[2]?.output).toContain('"name":"dev"');

  const boxToken = /[0-9a-f]{64}/.exec(clouds.servers[0]!.userData)?.[0] ?? '';
  expect(boxToken).toHaveLength(64);
  const seen = JSON.stringify([provider.requests, await chat.events(), await api.call('GET', '/v1/approvals/history'), await api.call('GET', '/v1/tools')]);
  await daemon.stop();
  for (const secret of [wrong, HETZNER_TOKEN, TAILSCALE_KEY, boxToken]) {
    for (const form of forms(secret)) {
      expect(seen).not.toContain(form);
      expect(filesOf(home.path).filter(([, text]) => text.includes(form)).map(([name]) => name)).toEqual([]);
    }
  }
});

it('gives a Bot no way to use the cloud key itself', async ({ expect }) => {
  const { api, chat } = await open();
  await chat.send(connect('fly'));
  await fill(api, chat, { token: FLY_TOKEN });
  await chat.settled();
  for (const name of ['byo-token:fly', 'FLY_API_TOKEN', 'byo-token_fly']) {
    await chat.send(call('write_file', { path: 'key.txt', content: `{{secret:${name}}}` }));
    await chat.approveAll();
  }
  expect(JSON.stringify(await chat.results())).not.toContain('fm2_');
  await chat.send(call('read_file', { path: 'key.txt' }));
  expect(JSON.stringify(await chat.results())).not.toContain(FLY_TOKEN.split(',')[0]);
});

it('shows the price before it creates anything, in every mode, and creates nothing after a no', async ({ expect }) => {
  for (const mode of ['auto', 'run'] as const) {
    const { clouds, api, chat } = await open(mode);
    await api.call('PUT', '/v1/byo-boxes/fly/token', { value: FLY_TOKEN });
    const { approvals } = await chat.send(call('create_cloud_computer', { cloud: 'fly', name: 'dev', region: 'iad', size: '2x-2gb' }));
    expect(approvals).toMatchObject([{ reason: expect.stringMatching(/dev on Fly\.io in Ashburn, US.*at most \$13\.39 a month/) }]);
    await chat.decideNext('deny');
    expect(clouds.apps).toEqual([]);
    await chat.send(call('create_cloud_computer', { cloud: 'fly', name: 'dev', region: 'moon', size: '2x-2gb' }));
    expect((await chat.results()).at(-1)).toMatchObject({ status: 'error', output: expect.stringContaining('has the regions iad') });
  }
});

it('drops a typed Tailscale key at a restart, creates nothing with it, and closes a cancelled form', async ({ expect }) => {
  const { clouds, api, chat, daemon, start } = await open();
  await api.call('PUT', '/v1/byo-boxes/hetzner/token', { value: HETZNER_TOKEN });
  await chat.send(call('create_cloud_computer', DEV));
  await daemon.stop();
  const again = await start();
  const resumed = new Session(again.api, chat.id);
  const [card] = (await resumed.settled()).approvals;
  expect(card).toMatchObject({ form: { title: 'Create dev on Hetzner Cloud' } });
  await again.api.call('POST', `/v1/sessions/${chat.id}/vault-forms/${card!.callId}/dismiss`, {});
  await resumed.settled();
  expect(clouds.servers).toEqual([]);
  await expect(again.api.call('POST', `/v1/sessions/${chat.id}/vault-forms/${card!.callId}`, { values: { tailscaleKey: TAILSCALE_KEY } })).rejects.toThrow(/409/);
});

it('refuses to connect or create for another Bot, without a card', async ({ expect }) => {
  const provider = new Cast(({ who, results }) => {
    if (results.length) return 'Done';
    return who === 'Pip' ? { tool: 'send_to_agent', input: { to: 'Quill', message: 'Connect it', priority: true } } : { tool: 'connect_cloud', input: { cloud: 'fly' } };
  });
  const { api } = await startInProcess(makeHome(), provider);
  await runEverything(api);
  const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
  await Pip!.send('Ask Quill');
  await turnWith(Quill!, 'Connect it');
  expect(await Quill!.results()).toMatchObject([{ status: 'error', output: expect.stringContaining('only a message from the user') }]);
});
