import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import agents from '../src/acp/agents.json' with { type: 'json' };
import type { AgentView } from '../src/acp/agents.js';
import type { ApiClient } from '../src/client.js';
import type { LoginView } from '../src/cli-login.js';
import { makeHome, root, Session, spawnDaemon, until, type Home } from './helpers.js';
import { installStubs } from './stubs.js';

type Script = { needs?: 'key' | 'sign-in'; tool?: 'announced' | 'asks'; says?: string; tells?: string[]; forgets?: true; waits?: true; protocol?: number };
type Overview = { agents: AgentView[]; accounts: { provider: string; id: string; label: string; isDefault: boolean; isNew: boolean }[]; connected: string[] };
const KEY = 'dummy-agent-key-0123456789';

function program(home: Home, script: Script): string {
  const folder = join(home.path, 'stub-agent');
  mkdirSync(folder, { recursive: true });
  const file = join(folder, 'agent.mjs');
  copyFileSync(join(root, 'test/stub-acp.mjs'), file);
  writeFileSync(join(folder, 'script.json'), JSON.stringify(script));
  return file;
}

async function start(script: Script, more: object = {}) {
  const home = makeHome();
  const daemon = await spawnDaemon(home, { env: { PATH: `${installStubs(home).path}:/usr/bin:/bin` } });
  const { api } = daemon;
  const { provider } = await api.call<{ provider: string }>('POST', '/v1/providers/agents', { name: 'My Agent', command: program(home, script), ...more });
  const overview = () => api.call<Overview>('GET', '/v1/providers');
  const agent = async () => (await overview()).agents.find((each) => each.provider === provider)!;
  const change = (action: object) => api.call<{ id: string; login: LoginView | null }>('POST', `/v1/providers/${provider}/accounts`, action);
  return { ...daemon, home, provider, overview, agent, change };
}

async function turn(api: ApiClient, provider: string, model = 'small') {
  const session = await Session.create(api);
  await api.call('POST', `/v1/sessions/${session.id}/messages`, { text: 'hello', selection: { provider, model } });
  await session.settled();
  const events = await session.events();
  const end = events.findLast(({ kind }) => kind === 'turn_ended');
  return { end, all: JSON.stringify(events) };
}

it('pins every offered agent to one version, and offers a way in for each', ({ expect }) => {
  for (const { id, npm, builds, key, signIn, worksSignedOut } of agents as { id: string; npm?: { packages: string[] }; builds?: Record<string, { sha256: string }>; key?: object; signIn?: object; worksSignedOut?: boolean }[]) {
    expect(npm ? npm.packages.every((spec) => /@\d+\.\d+\.\d+/.test(spec)) : Object.values(builds ?? {}).every(({ sha256 }) => sha256.length === 64), id).toBe(true);
    expect(Boolean(key ?? signIn ?? worksSignedOut), id).toBe(true);
  }
});

describe.runIf(process.platform === 'linux').concurrent('an agent of the user', () => {
  it('answers with the chosen model, and lists the models it has', async ({ expect }) => {
    const { api, provider, agent, overview } = await start({});
    expect(await agent()).toMatchObject({ name: 'My Agent', isCustom: true, worksSignedOut: true, models: [{ id: 'small' }, { id: 'large' }] });
    expect((await overview()).connected).toContain(provider);
    const { end, all } = await turn(api, provider, 'large');
    expect(end).toMatchObject({ status: 'completed' });
    expect(all).toContain('heard hello on large');
  });

  it('sees neither the home folder nor agentd, and gets its key without showing it to other users', async ({ expect }) => {
    const { api, provider, change, home } = await start({ needs: 'key', tells: [homedir(), '/home', '/run', '/tmp'] }, { keyVariable: 'STUB_KEY' });
    expect((await turn(api, provider)).end).toMatchObject({ status: 'failed', access: { trouble: 'no_account' } });
    await change({ action: 'add', value: KEY });
    const { end, all } = await turn(api, provider);
    expect(end).toMatchObject({ status: 'completed' });
    expect(all).not.toContain(KEY);
    const said = /"folders\\+":(\{.*?\})/.exec(all)?.[1]?.replaceAll('\\', '');
    const folders = JSON.parse(said ?? '') as Record<string, string[] | null>;
    expect(folders[homedir()]).toBeNull();
    expect(folders['/run']).toBeNull();
    expect(folders['/tmp']).toEqual([]);
    expect(all).not.toContain('DBUS_SESSION_BUS_ADDRESS');
    expect(readdirSync(home.path)).toContain('provider-accounts');
  });

  it.for(['announced', 'asks'] as const)('is stopped when it reaches for a tool of its own (%s)', async (tool, { expect }) => {
    const { api, provider } = await start({ tool });
    const { end, all } = await turn(api, provider);
    expect(end).toMatchObject({ status: 'failed' });
    expect(all).toContain('reached for its own tool');
  });

  it('names a refused key without repeating it', async ({ expect }) => {
    const { api, provider, change } = await start({ needs: 'key' }, { keyVariable: 'STUB_KEY' });
    await change({ action: 'add', value: 'dummy-wrong-key-0123' });
    const { end, all } = await turn(api, provider);
    expect(end).toMatchObject({ status: 'failed', access: { trouble: 'api_key' } });
    expect(all).not.toContain('dummy-wrong-key-0123');
  });

  it('signs in on the page it opens, keeps the account, and deletes all of it', async ({ expect }) => {
    const { api, provider, agent, change, overview, home } = await start({ needs: 'sign-in' });
    expect(await agent()).toMatchObject({ signedIn: false, methods: ['browser'], keyName: null });
    const { id, login } = await change({ action: 'add', method: 'browser' });
    expect(login).toMatchObject({ state: 'pending' });
    await until('the sign-in to end', async () => (await change({ action: 'status', id })).login?.state !== 'pending');
    expect((await change({ action: 'status', id })).login).toMatchObject({ state: 'completed' });
    expect((await overview()).accounts).toContainEqual(expect.objectContaining({ provider, id, label: 'Account', isDefault: true, isNew: false }));
    expect((await turn(api, provider)).end).toMatchObject({ status: 'completed' });
    await change({ action: 'remove', id });
    expect(existsSync(join(home.path, 'provider-accounts', id))).toBe(false);
  });

  it('shows the link while it waits, and leaves nothing after a cancel', async ({ expect }) => {
    const { agent, change, overview } = await start({ needs: 'sign-in', waits: true });
    await agent();
    const { id } = await change({ action: 'add', method: 'browser' });
    const status = async () => (await change({ action: 'status', id })).login;
    await until('the link', async () => (await status())?.url === 'https://login.example.com/device?code=1');
    expect((await change({ action: 'cancel', id })).login).toMatchObject({ state: 'cancelled', url: null });
    expect((await overview()).accounts.filter((each) => each.id === id)).toEqual([]);
  });

  it('is not signed in only because it says so', async ({ expect }) => {
    const { agent, change, overview, provider } = await start({ needs: 'sign-in', forgets: true });
    await agent();
    const { id } = await change({ action: 'add', method: 'browser' });
    await until('the sign-in to end', async () => (await change({ action: 'status', id })).login?.state !== 'pending');
    expect((await change({ action: 'status', id })).login).toMatchObject({ state: 'failed' });
    expect((await overview()).connected).not.toContain(provider);
  });

  it('accepts plain words, and says so when the protocol does not match', async ({ expect }) => {
    const plain = await start({ says: 'Just words.' });
    expect((await turn(plain.api, plain.provider)).all).toContain('Just words.');
    const other = await start({ protocol: 7 });
    expect((await other.agent()).problem).toContain('version 7');
  });

  it('can be removed, and must be a program or a package with a version', async ({ expect }) => {
    const { api, provider, overview } = await start({});
    await api.call('DELETE', `/v1/providers/agents/${provider}`);
    expect((await overview()).agents.some((each) => each.provider === provider)).toBe(false);
    for (const command of ['some-agent', 'some-agent@latest', '--flag', 'npx some-agent@1.0.0']) {
      await expect(api.call('POST', '/v1/providers/agents', { name: 'X', command })).rejects.toThrow(/version/);
    }
    await expect(api.call('POST', '/v1/providers/agents', { name: 'X', command: join(homedir(), 'agent') })).rejects.toThrow(/folder of its own/);
    await expect(api.call('POST', '/v1/providers/agents', { name: 'X', command: 'a@1.0.0', keyVariable: 'LD_PRELOAD' })).rejects.toThrow();
  });
});
