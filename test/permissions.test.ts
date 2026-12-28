import { it } from 'vitest';
import { FakeProvider } from '../src/fake.js';
import { decide, defaults, PermissionStore, reviewAction, type Permissions } from '../src/permissions.js';
import type { Provider } from '../src/provider.js';
import { defineTool } from '../src/tools.js';
import { z } from 'zod';
import { call, makeHome, Session, startInProcess } from './helpers.js';

const tool = defineTool({ name: 'example', access: 'needs_approval', description: '', schema: z.unknown(), run: async () => ({ status: 'ok', output: '' }) });
const action = { name: 'write_file', tool, rule: null, secret: false, input: {} };

it('keeps explicit blocks across every mode, exception result and computer choice', ({ expect }) => {
  for (const mode of ['auto', 'run'] as const) {
    for (const computer of ['auto', 'ask', 'deny', 'allow'] as const) {
      for (const rule of [null, 'allow', 'ask', 'deny'] as const) {
        const settings = { ...defaults, mode, computer, askFirst: ['my reports'], neverAsk: ['test files'] };
        const blocked = computer === 'deny' || rule === 'deny';
        const request = { ...action, rule };
        expect(decide(settings, request)).toBe(blocked ? 'deny' : 'review');
        expect(decide(settings, request, 'ask')).toBe(blocked ? 'deny' : 'ask');
        expect(decide(settings, request, 'never')).toBe(blocked ? 'deny' : 'allow');
        const choice = rule ?? computer;
        expect(decide(settings, request, 'risky')).toBe(blocked ? 'deny' : mode === 'run' || choice === 'allow' ? 'allow' : 'ask');
        expect(decide(settings, request, 'ordinary')).toBe(blocked ? 'deny' : mode === 'auto' && choice === 'ask' ? 'ask' : 'allow');
      }
    }
  }
});

it('checks amounts and every recipient, including blind copies', ({ expect }) => {
  const settings: Permissions = { ...defaults, mode: 'run', askFirst: ['Purchases over $50'] };
  const purchase = { ...action, name: 'mcp__orders__purchase' };
  expect(decide(settings, { ...purchase, input: { amount: 50 } })).toBe('allow');
  expect(decide(settings, { ...purchase, input: { amount: 50.01 } })).toBe('ask');
  expect(decide(settings, purchase)).toBe('ask');
  const gmail = { ...action, name: 'mcp__orbit-gmail__send_message' };
  const team = { ...defaults, neverAsk: ['Emails to my team at atom.com'] };
  const input = { to: ['lee@atom.com'] };
  expect(decide(team, { ...gmail, input })).toBe('allow');
  expect(decide(team, { ...gmail, input: { ...input, bcc: ['a@outside.com'] } }, 'never')).toBe('ask');
  expect(decide({ ...team, groups: { 'mcp__orbit-gmail:writes': 'deny' } }, { ...gmail, input })).toBe('deny');
});

it('asks on a failed or invalid review', async ({ expect }) => {
  const offline: Provider = { complete: async () => { throw new Error('offline'); } };
  for (const provider of [offline, new FakeProvider()]) {
    expect(await reviewAction(provider, defaults, action, [], new AbortController().signal)).toBe('ask');
  }
});

it('saves rules, enforces them in the daemon and keeps denied commands out of the workspace', async ({ expect }) => {
  const home = makeHome();
  const { api } = await startInProcess(home);
  const initial = await api.call<Permissions>('GET', '/v1/permissions');
  expect(initial.mode).toBe('auto');
  const updated = { ...initial, mode: 'run', computer: 'deny' };
  await api.call('PUT', '/v1/permissions', updated);
  expect(new PermissionStore(home.path).current.computer).toBe('deny');
  const session = await Session.create(api);
  const write = call('write_file', { path: 'result.txt', content: 'done' });
  expect((await session.send(write)).approvals).toEqual([]);
  expect(home.read('result.txt')).toBeNull();
  await api.call('PUT', '/v1/permissions', { ...updated, computer: 'auto' });
  expect((await session.send(write)).approvals).toEqual([]);
  expect(home.read('result.txt')).toBe('done');
  await expect(api.call('PUT', '/v1/permissions', { ...initial, certs: ['invalid'] })).rejects.toThrow();
  expect((await api.call<Permissions>('GET', '/v1/permissions')).mode).toBe('run');
});

it('uses a separate tool-free review and checks the result before running', async ({ expect }) => {
  const fake = new FakeProvider();
  const provider: Provider = { complete: async (request, signal) => {
    const reply = await fake.complete(request, signal);
    if (!request.allowTools) return { ...reply, content: [{ type: 'text', text: 'ordinary' }] };
    return reply;
  } };
  const home = makeHome();
  const { api } = await startInProcess(home, provider);
  const session = await Session.create(api);
  expect((await session.send(call('write_file', { path: 'draft.txt', content: 'hello' }))).approvals).toEqual([]);
  expect(home.read('draft.txt')).toBe('hello');
  expect(fake.requests.filter((request) => !request.allowTools)).toMatchObject([{ tools: [] }]);
});

it('skips irrelevant purchase checks for public search and local reads but honors search restrictions', ({ expect }) => {
  const settings = { ...defaults, askFirst: ['Purchases over $50'] };
  const safe = { ...action, tool: { ...tool, access: 'safe' as const } };
  for (const name of ['web_search', 'read_file', 'list_files']) {
    expect(decide(settings, { ...safe, name })).toBeNull();
    expect(decide(settings, { ...safe, name, rule: 'ask' })).toBe('ask');
  }
  expect(decide({ ...settings, askFirst: ['Searches about work'] }, { ...safe, name: 'web_search' })).toBe('review');
});

it('allows a network command by default, after every Ask, Deny and secret check', ({ expect }) => {
  const network = { ...action, name: 'run_command_with_network' };
  expect(decide(defaults, network)).toBe('allow');
  expect(decide({ ...defaults, computer: 'allow' }, network)).toBe('allow');
  expect(decide({ ...defaults, mode: 'run' }, network)).toBe('allow');
  expect(decide({ ...defaults, neverAsk: ['Emails to my team at atom.com'] }, network)).toBe('allow');
  expect(decide({ ...defaults, askFirst: ['Purchases over $50'] }, network)).toBe('review');
  expect(decide({ ...defaults, computer: 'ask' }, network)).toBe('ask');
  expect(decide(defaults, { ...network, rule: 'ask' })).toBe('ask');
  expect(decide({ ...defaults, computer: 'deny' }, network)).toBe('deny');
  expect(decide(defaults, { ...network, rule: 'deny' })).toBe('deny');
  expect(decide(defaults, { ...network, secret: true })).toBe('ask');
  expect(decide({ ...defaults, askFirst: ['my reports'] }, network)).toBe('review');
  expect(decide({ ...defaults, askFirst: ['my reports'] }, network, 'ask')).toBe('ask');
  expect(decide({ ...defaults, askFirst: ['my reports'] }, network, 'risky')).toBe('ask');
  expect(decide({ ...defaults, askFirst: ['my reports'] }, network, 'ordinary')).toBe('allow');
});

it('keeps a different local tool asking by default', ({ expect }) => {
  expect(decide(defaults, { ...action, name: 'run_command' })).toBe('review');
  expect(decide(defaults, { ...action, name: 'write_file', secret: true })).toBe('ask');
});

it('asks when the separately configured review provider is unavailable', async ({ expect }) => {
  const home = makeHome({ approvalReviewer: { provider: 'unavailable', model: 'reviewer' } });
  const { api } = await startInProcess(home);
  const session = await Session.create(api);
  expect((await session.send(call('write_file', { path: 'draft.txt', content: 'hello' }))).approvals).toMatchObject([{ tool: 'write_file' }]);
  expect(home.read('draft.txt')).toBeNull();
});
