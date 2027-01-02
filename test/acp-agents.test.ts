import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import agents from '../src/acp/agents.json' with { type: 'json' };
import type { AgentView } from '../src/acp/agents.js';
import type { ApiClient } from '../src/client.js';
import { programOf } from '../src/acp/install.js';
import { AgentCatalog, NewAgent } from '../src/acp/catalog.js';
import { deviceCode, signInUrl, type LoginView } from '../src/cli-login.js';
import { makeHome, onFileFinished, root, Session, spawnDaemon, until } from './helpers.js';
import { installStubs } from './stubs.js';

type Script = { needs?: 'key' | 'sign-in'; tool?: 'announced' | 'asks'; says?: string; tells?: string[]; forgets?: true; waits?: true; protocol?: number; hangs?: true; litters?: true; floods?: true; dies?: true; scribbles?: true; babbles?: true; splits?: true };
type Overview = { agents: AgentView[]; accounts: { provider: string; id: string; label: string; isDefault: boolean; isNew: boolean }[]; connected: string[] };
const KEY = 'dummy-agent-key-0123456789';

function program(script: Script, folder = mkdtempSync(join(tmpdir(), 'agentd-agent-'))): string {
  onFileFinished(() => rm(folder, { recursive: true, force: true }));
  mkdirSync(folder, { recursive: true });
  const file = join(folder, 'agent.mjs');
  copyFileSync(join(root, 'test/stub-acp.mjs'), file);
  writeFileSync(join(folder, 'script.json'), JSON.stringify(script));
  return file;
}

async function start(script: Script, more: object = {}) {
  const home = makeHome();
  const daemon = await spawnDaemon(home, { env: { PATH: `${installStubs(home).path}:/usr/bin:/bin` } });
  return { ...daemon, home, ...await meet(daemon.api, program(script), more) };
}

async function meet(api: ApiClient, command: string, more: object = {}) {
  const { provider } = await api.call<{ provider: string }>('POST', '/v1/providers/agents', { name: 'My Agent', command, ...more });
  const overview = () => api.call<Overview>('GET', '/v1/providers');
  const agent = async () => (await overview()).agents.find((each) => each.provider === provider)!;
  const change = (action: object) => api.call<{ id: string; login: LoginView | null }>('POST', `/v1/providers/${provider}/accounts`, action);
  return { provider, overview, agent, change };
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
  it('retains the folder, preferences and disabled state of an existing custom command', ({ expect }) => {
    const home = makeHome();
    const command = program({});
    writeFileSync(join(home.path, 'acp-agents.json'), JSON.stringify([{
      id: 'my-old', name: 'Old', brand: 'acp-my-old', description: 'My old program', version: null, isCustom: true,
      program: { path: command, args: ['one two'] }, env: { NO_COLOR: '1' }, folder: 'Daily research', disabled: true,
    }]));
    const catalog = new AgentCatalog(home.path, []);
    const saved = catalog.find('acp-my-old')!;
    expect(saved).toMatchObject({ directory: 'Daily research', disabled: true, env: { NO_COLOR: '1' } });
    catalog.disable(saved, false);
    expect(new AgentCatalog(home.path, []).find('acp-my-old')).toMatchObject({
      directory: 'Daily research', disabled: false, env: { NO_COLOR: '1' }, program: { path: command, args: ['one two'] },
    });
  });

  it('refuses a transitive package with a different version after an edit', ({ expect }) => {
    const home = makeHome();
    const catalog = new AgentCatalog(home.path, []);
    const agent = catalog.add({ name: 'Test', command: 'second@1.0.0', npm: 'second@1.0.0', args: [], environment: {} });
    const folder = join(home.path, 'agents', agent.id, agent.installId!, 'node_modules', 'second');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'agent.mjs'), '');
    const manifest = join(folder, 'package.json');
    writeFileSync(manifest, JSON.stringify({ name: 'second', version: '2.0.0', bin: 'agent.mjs' }));
    expect(programOf(home.path, [], agent)).toBeNull();
    writeFileSync(manifest, JSON.stringify({ name: 'second', version: '1.0.0', bin: 'agent.mjs' }));
    expect(programOf(home.path, [], agent)?.file).toBe(join(folder, 'agent.mjs'));
  });

  it('answers with the chosen model, and lists the models it has', async ({ expect }) => {
    const { api, provider, agent, overview } = await start({});
    expect(await agent()).toMatchObject({ name: 'My Agent', isCustom: true, worksSignedOut: true, models: [{ id: 'small' }, { id: 'large' }] });
    expect((await overview()).connected).toContain(provider);
    const { end, all } = await turn(api, provider, 'large');
    expect(end).toMatchObject({ status: 'completed' });
    expect(all).toContain('heard hello on large');
  });

  it('keeps ordered arguments, a private working directory and only the selected environment across restart', async ({ expect }) => {
    const home = makeHome();
    const first = await spawnDaemon(home, { env: { HTTPS_PROXY: 'http://proxy.invalid:8080', XDG_OTHER: 'do-not-inherit' } });
    const command = program({ tells: [] });
    const args = ['two words', '', '$(echo literal)'];
    const { provider, agent } = await meet(first.api, command, { args, folder: 'project-1', env: { NO_COLOR: '1' }, accent: '#123456' });
    expect(await agent()).toMatchObject({ signedIn: true, configuration: { command, args, folder: 'project-1', accent: '#123456' } });
    const { all } = await turn(first.api, provider);
    expect(all).toContain('two words');
    expect(all).toContain('$(echo literal)');
    expect(all).toContain('/skydocked/work/project-1');
    expect(all).toContain('NO_COLOR');
    expect(all).not.toContain('proxy.invalid');
    expect(all).not.toContain('do-not-inherit');
    await first.kill();
    const second = await spawnDaemon(home);
    expect((await turn(second.api, provider)).all).toContain('two words');
  });

  it('disables, edits, retries and re-enables an agent without changing its identity', async ({ expect }) => {
    const { api, provider, agent, overview } = await start({});
    const save = (body: object) => api.call('POST', '/v1/providers/agents', { provider, ...body });
    expect(await agent()).toMatchObject({ signedIn: true });
    await save({ action: 'disable' });
    expect(await agent()).toMatchObject({ disabled: true, models: [], signedIn: null });
    expect((await overview()).connected).not.toContain(provider);
    await expect(api.call('POST', `/v1/providers/${provider}/install`)).rejects.toThrow(/Enable the agent/);
    expect((await turn(api, provider)).end).toMatchObject({ status: 'failed' });
    const command = program({ protocol: 42 });
    await save({ name: 'Edited', command });
    expect(await agent()).toMatchObject({ name: 'Edited', disabled: true });
    await save({ action: 'enable' });
    expect((await agent()).problem).toContain('version 42');
    writeFileSync(join(command, '../script.json'), '{}');
    await save({ action: 'test' });
    expect(await agent()).toMatchObject({ signedIn: true });
    expect((await turn(api, provider)).all).toContain('heard hello on small');
  });

  it('refuses unsafe settings and explains missing executables', async ({ expect }) => {
    const { api } = await start({});
    const command = join(program({}), '../absent');
    const { agent } = await meet(api, command);
    expect((await agent()).problem).toMatch(/find.*program/i);
    for (const invalid of [{ folder: '..' }, { folder: '/root' }, { env: { NODE_OPTIONS: '--inspect' } }, { args: ['bad\0'] }]) {
      await expect(meet(api, command, invalid)).rejects.toThrow();
    }
  });

  it('requires removing saved accounts before changing which command receives them', async ({ expect }) => {
    const { api, provider, change } = await start({ needs: 'key' }, { keyVariable: 'STUB_KEY' });
    await change({ action: 'add', value: KEY });
    await expect(api.call('POST', '/v1/providers/agents', { provider, name: 'Edited', command: program({}) })).rejects.toThrow(/remove.*account/i);
  });

  it('probes a new command after removing an agent with the same name', async ({ expect }) => {
    const { api, provider, agent } = await start({});
    expect((await agent()).signedIn).toBe(true);
    await api.call('DELETE', `/v1/providers/agents/${provider}`);
    const next = await meet(api, program({ protocol: 12 }));
    expect((await next.agent()).problem).toContain('version 12');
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

  it('edits a local agent in place, tests it, and blocks disabled execution across restarts', async ({ expect }) => {
    const { api, provider, agent, home, kill } = await start({});
    const control = (body: object) => api.call('POST', `/v1/providers/agents/${provider}`, body);
    const config = {
      name: 'Personal ACP', command: program({ tells: [] }),
      args: ['one two', '', '$(echo ignored)'], accent: '#246aff', directory: 'sample', environment: { ACP_REGION: 'uk' },
    };
    await control({ action: 'edit', config });
    expect(await agent()).toMatchObject({ provider, configuration: { ...config, disabled: false } });
    expect(await control({ action: 'test' })).toMatchObject({ models: 2, images: false });
    const reply = await turn(api, provider);
    expect(reply.end).toMatchObject({ status: 'completed' });
    expect(reply.all).toContain('one two');
    expect(reply.all).toContain('$(echo ignored)');
    expect(reply.all).toContain('ACP_REGION');
    await control({ action: 'disable' });
    expect(await agent()).toMatchObject({ configuration: { disabled: true }, models: [], path: null });
    await expect(control({ action: 'test' })).rejects.toThrow(/disabled/);
    expect((await turn(api, provider)).end).toMatchObject({ status: 'failed' });
    await kill();
    const resumed = await spawnDaemon(home);
    await expect(resumed.api.call('POST', `/v1/providers/agents/${provider}`, { action: 'test' })).rejects.toThrow(/disabled/);
    await resumed.api.call('POST', `/v1/providers/agents/${provider}`, { action: 'enable' });
    expect((await turn(resumed.api, provider)).end).toMatchObject({ status: 'completed' });
  });

  it('does not transfer a saved account to a changed executable or argument list', async ({ expect }) => {
    const { api, provider, change, agent } = await start({ needs: 'key' }, { keyVariable: 'STUB_KEY' });
    await change({ action: 'add', value: KEY });
    const config = { name: 'Changed', command: program({}), keyVariable: 'STUB_KEY' };
    await expect(api.call('POST', `/v1/providers/agents/${provider}`, { action: 'edit', config })).rejects.toThrow(/account/i);
    expect(await agent()).toMatchObject({ name: 'My Agent', usesApiKey: true });
  });

  it('does not launch a leftover dependency when switching packages at the same version', async ({ expect }) => {
    const { home, api, provider, agent } = await start({});
    const folder = join(home.path, 'agents', provider.slice('acp-'.length), '1.0.0', 'node_modules', 'other');
    program({}, folder);
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ bin: 'agent.mjs' }));
    await api.call('POST', `/v1/providers/agents/${provider}`, { action: 'edit', config: { name: 'Other', command: 'other@1.0.0' } });
    expect(await agent()).toMatchObject({ path: null, install: { command: 'npm install other@1.0.0' } });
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

  it('may not live where it would see agentd, the workspace or the home folder', async ({ expect }) => {
    const { api, home } = await start({});
    const outside = mkdtempSync(join(tmpdir(), 'agentd-links-'));
    onFileFinished(() => rm(outside, { recursive: true, force: true }));
    const link = join(outside, 'agent.mjs');
    symlinkSync(program({}, home.path), link);
    for (const command of [join(home.path, 'agent.mjs'), link, program({}, home.workspace), program({}, join(home.workspace, 'inner'))]) {
      await expect(api.call('POST', '/v1/providers/agents', { name: 'X', command }), command).rejects.toThrow(/folder of its own/);
    }
  });

  it('cannot keep agentd from starting with what it leaves in a sign-in', async ({ expect }) => {
    const { agent, change, home, kill } = await start({ needs: 'sign-in', litters: true, waits: true });
    await agent();
    const { id } = await change({ action: 'add', method: 'browser' });
    const accounts = join(home.path, 'provider-accounts');
    await until('the deep folder', () => existsSync(join(accounts, id, ...Array<string>(15).fill('d'.repeat(200)))));
    await kill();
    await spawnDaemon(home);
    await until('the folder to go', () => readdirSync(accounts).length === 0);
    expect(existsSync(join(accounts, id))).toBe(false);
  });

  it('cannot hold up agentd with what it prints during a sign-in', async ({ expect }) => {
    const { api, agent, change } = await start({ needs: 'sign-in', floods: true, waits: true });
    await agent();
    const { id } = await change({ action: 'add', method: 'browser' });
    await until('the link', async () => (await change({ action: 'status', id })).login?.url);
    const before = Date.now();
    for (let i = 0; i < 5; i++) await api.call('GET', '/v1/tools');
    expect(Date.now() - before).toBeLessThan(5_000);
    await change({ action: 'cancel', id });
  });

  it('does not show its key when it dies with the key in its last words', async ({ expect }) => {
    const { api, provider, change } = await start({ needs: 'key', dies: true }, { keyVariable: 'STUB_KEY' });
    await change({ action: 'add', value: 'gsk_dummyShort01' });
    const { end, all } = await turn(api, provider);
    expect(end).toMatchObject({ status: 'failed' });
    expect(all).toContain('exit code 3');
    expect(all).not.toContain('gsk_dummyShort01');
  });

  it('stops when its account goes, and leaves nothing behind', async ({ expect }) => {
    const { api, provider, change, home } = await start({ needs: 'key', scribbles: true }, { keyVariable: 'STUB_KEY' });
    const { id } = await change({ action: 'add', value: KEY });
    const running = turn(api, provider);
    await until('the agent to write', () => existsSync(join(home.path, 'provider-accounts', id, 's9')));
    await change({ action: 'remove', id });
    expect(readdirSync(join(home.path, 'provider-accounts'))).toEqual([]);
    expect((await running).end).toMatchObject({ status: 'failed' });
  });

  it('fails a sign-in while the saved keys cannot be read, and agentd goes on', async ({ expect }) => {
    const home = makeHome();
    const command = program({ needs: 'sign-in' });
    writeFileSync(join(home.path, 'acp-agents.json'), JSON.stringify([{ id: 'my-x', name: 'X', version: null, description: '', brand: 'b', isCustom: true, program: { path: command, args: [] }, signIn: { method: 'web' } }]), { mode: 0o600 });
    writeFileSync(join(home.path, 'provider-keys.enc'), 'damaged', { mode: 0o600 });
    const { api } = await spawnDaemon(home);
    const account = (action: object) => api.call<{ id: string; login: LoginView }>('POST', '/v1/providers/acp-my-x/accounts', action);
    const { id } = await account({ action: 'add', method: 'browser' });
    await until('the sign-in to end', async () => (await account({ action: 'status', id })).login.state !== 'pending');
    expect((await account({ action: 'status', id })).login).toMatchObject({ state: 'failed' });
  });

  it('does not hold up the list of providers when it hangs', async ({ expect }) => {
    const { agent } = await start({ hangs: true });
    const before = Date.now();
    expect((await agent()).problem).toMatch(/not answered yet/);
    expect((await agent()).problem).toMatch(/not answered yet/);
    expect(Date.now() - before).toBeLessThan(18_000);
  });

  it('is stopped when its answer never ends', async ({ expect }) => {
    const { api, provider } = await start({ babbles: true });
    expect((await turn(api, provider)).all).toContain('its answer is too long');
  });

  it('keeps a character that arrives in two parts', async ({ expect }) => {
    const { api, provider } = await start({ splits: true });
    expect((await turn(api, provider)).all).toContain('Zürich');
  });

  it('keeps its program while it runs, and is not installed again while it is removed', async ({ expect }) => {
    const home = makeHome();
    installStubs(home);
    const path = join(home.path, 'stubs');
    const command = program({ needs: 'key', scribbles: true });
    writeFileSync(join(path, 'npm'), `#!/bin/sh\nmkdir -p "$3/node_modules/pkg"\ncp '${command}' '${join(command, '../script.json')}' "$3/node_modules/pkg/"\necho '{"name":"pkg","version":"1.0.0","bin":"agent.mjs"}' > "$3/node_modules/pkg/package.json"\n`);
    chmodSync(join(path, 'npm'), 0o755);
    const { api } = await spawnDaemon(home, { env: { PATH: `${path}:/usr/bin:/bin` } });
    const { provider, change } = await meet(api, 'pkg@1.0.0', { keyVariable: 'STUB_KEY' });
    const install = () => api.call<{ state: string }>('POST', `/v1/providers/${provider}/install`);
    await install();
    await until('the install', async () => (await api.call<{ state: string }>('GET', `/v1/providers/${provider}/install`)).state === 'completed');
    const { id } = await change({ action: 'add', value: KEY });
    const running = turn(api, provider);
    await until('the agent to write', () => existsSync(join(home.path, 'provider-accounts', id, 's9')));
    await expect(install()).rejects.toThrow(/is running/);
    const gone = api.call('DELETE', `/v1/providers/agents/${provider}`);
    await install().catch(() => {});
    await gone;
    await running;
    expect(existsSync(join(home.path, 'agents', provider.slice('acp-'.length)))).toBe(false);
  });
});

it('keeps work inside the sandbox and accepts only non-loader preferences', ({ expect }) => {
  const base = { name: 'Demo', command: 'pkg@1.0.0' };
  for (const directory of ['..', '/tmp', 'folder/child', '.']) expect(NewAgent.safeParse({ ...base, directory }).success).toBe(false);
  for (const environment of [{ NODE_OPTIONS: 'x' }, { ACP_REGION: 'a\nb' }, { LD_PRELOAD: 'x' }, { PATH: '/tmp' }]) {
    expect(NewAgent.safeParse({ ...base, environment }).success).toBe(false);
  }
  expect(NewAgent.safeParse({ ...base, keyVariable: 'ACP_REGION', environment: { ACP_REGION: 'uk' } }).success).toBe(false);
});

it('takes only an exact version, and no file', ({ expect }) => {
  const isTaken = (command: string) => NewAgent.safeParse({ name: 'X', command }).success;
  expect(['a@1.2.3', '@scope/a@0.10.0-beta.1', 'a@1.2.3+build.5'].filter((command) => !isTaken(command))).toEqual([]);
  expect(['a@1.2.3_x', 'a@1.2.3.x', 'a@01.2.3', 'a@1.2.3.tgz', 'a@1.2.3-x.tgz', 'a@1.2.3-x.tar.gz', 'a@^1.2.3'].filter(isTaken)).toEqual([]);
});

it('reads the page and the code of a sign-in, and refuses a link with a user name', ({ expect }) => {
  expect(signInUrl('Open https://login.example.com/device?code=1\nCode: ABCD-1234\n')).toBe('https://login.example.com/device?code=1');
  expect(signInUrl('Open https://login.exam')).toBeNull();
  expect(signInUrl('https://accounts.google.com@evil.example/\n')).toBeNull();
  expect(signInUrl('https://sites.google.com/x https://accounts.google.com/o\n', ['accounts.google.com'])).toBe('https://accounts.google.com/o');
  expect(deviceCode('Enter this code:  ABCD-1234 \n')).toBe('ABCD-1234');
  expect(deviceCode('Enter this code:\n   ABCD-1234\r\n')).toBe('ABCD-1234');
  const before = Date.now();
  expect(deviceCode('\n'.repeat(60_000))).toBeNull();
  expect(signInUrl('https://'.repeat(60_000))).toBeNull();
  expect(Date.now() - before).toBeLessThan(1_000);
});
