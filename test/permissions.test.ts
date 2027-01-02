import { ordinary } from './review-fixture.js';
import { Cast, enlist, gate } from './cast.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ToolPolicy } from '../src/policy.js';
import { it, vi } from 'vitest';
import { FakeProvider } from '../src/fake.js';
import { appBlocked, decide, defaults, PermissionStore, reviewAction, type Permissions } from '../src/permissions.js';
import type { Provider } from '../src/provider.js';
import { defineTool } from '../src/tools.js';
import { z } from 'zod';
import { call, makeHome, Session, startInProcess } from './helpers.js';

const tool = defineTool({ name: 'example', access: 'needs_approval', description: '', schema: z.unknown(), run: async () => ({ status: 'ok', output: '' }) });
const action = { name: 'write_file', tool, rule: null, secret: false, input: {} };



it('applies the permission table to every combination of rules, mode, origin, secret and risk', ({ expect }) => {
  // Columns are ordinary, risky and explicitly authorized secret. Each row is written independently of decide.
  const table = [
    ['auto', false, false, 'allow ask ask', 'allow allow allow'],
    ['auto', false, true, 'ask ask allow', 'ask ask allow'],
    ['auto', true, false, 'ask ask ask', 'ask ask ask'],
    ['auto', true, true, 'ask ask ask', 'ask ask ask'],
    ['run', false, false, 'allow allow allow', 'allow allow allow'],
    ['run', false, true, 'allow allow allow', 'allow allow allow'],
    ['run', true, false, 'allow allow allow', 'allow allow allow'],
    ['run', true, true, 'allow allow allow', 'allow allow allow'],
  ] as const;
  for (const [mode, outside, secret, none, never] of table) {
    const settings = { ...defaults, mode, askFirst: ['ask'], neverAsk: ['allow'], neverAllow: ['block'] };
    const request = { ...action, name: 'write_page', outside, secret };
    expect(decide(settings, request)).toBe('review');
    expect(decide(settings, request, 'unclear')).toBe('ask');
    const expected = { none, never, block: 'deny deny deny', ask: 'ask ask ask' };
    for (const match of ['none', 'never', 'block', 'ask'] as const) {
      const risks = ['ordinary', 'risky', 'authorized_secret'] as const;
      const actual = risks.map(risk => decide(settings, request, { ...ordinary, match, risk, authority: match === 'never' ? 'exact' : 'none', ruleIndex: 0 }));
      expect(actual.join(' ')).toBe(expected[match]);
      for (const risk of risks) {
        expect(decide(settings, { ...request, rule: 'deny' }, { ...ordinary, match, risk, authority: match === 'never' ? 'exact' : 'none', ruleIndex: 0 })).toBe('deny');
        expect(decide(settings, { ...request, name: 'request_secret_form' }, { ...ordinary, match, risk, authority: match === 'never' ? 'exact' : 'none', ruleIndex: 0 })).toBe(match === 'block' ? 'deny' : 'ask');
      }
    }
  }
});

it('asks before each command and file that gets a Vault value, whatever the mode and the rules say', ({ expect }) => {
  for (const name of ['run_command', 'run_command_with_network', 'write_file']) {
    for (const mode of ['auto', 'run'] as const) {
      for (const match of ['none', 'never'] as const) {
        const settings = { ...defaults, mode, neverAsk: ['Everything'] };
        expect(decide(settings, { ...action, name, secret: true, input: { program: 'ls' } }, { match, risk: 'authorized_secret', reason: 'secret' })).toBe('ask');
      }
      expect(decide({ ...defaults, mode }, { ...action, name, secret: true, rule: 'deny' })).toBe('deny');
    }
  }
});

it('reviews legacy connector grants and keeps denials scoped to reads or writes', ({ expect }) => {
  const { path } = makeHome();
  for (const reads of ['allow', 'deny']) for (const writes of ['allow', 'deny']) {
    const groups = { 'mcp__mail:reads': reads, 'mcp__mail:writes': writes };
    const old = { mode: 'auto', computer: 'auto', askFirst: [], neverAsk: [], routeThroughComputer: false, groups };
    writeFileSync(join(path, 'permissions.json'), JSON.stringify(old));
    const settings = new PermissionStore(path).current;
    for (const readOnly of [true, false]) {
      const request = { ...action, name: readOnly ? 'mcp__mail__read' : 'mcp__mail__send', tool: { ...tool, readOnly } };
      const blocked = (readOnly ? reads : writes) === 'deny';
      expect(decide(settings, request)).toBe(blocked ? 'deny' : 'review');
      expect(decide({ ...settings, mode: 'run' }, request)).toBe(blocked ? 'deny' : 'allow');
    }
  }
});

it('limits explicit app grants to ordinary chat calls and preserves stronger checks', ({ expect }) => {
  const grant = { ...action, name: 'mcp__mail__send', rule: 'allow' as const };
  expect(decide(defaults, grant)).toBe('allow');
  expect(decide(defaults, { ...grant, outside: true })).toBe('ask');
  expect(decide(defaults, { ...grant, secret: true })).toBe('review');
  expect(decide(defaults, { ...grant, scheduled: true })).toBe('review');
  expect(decide(defaults, { ...grant, name: 'write_file' })).toBe('review');
  expect(decide({ ...defaults, groups: { 'mcp__mail:writes': 'deny' } }, grant)).toBe('deny');
  const settings = { ...defaults, askFirst: ['Ask before sending'], neverAllow: ['Block payroll'] };
  expect(decide(settings, grant)).toBe('review');
  expect(decide(settings, grant, 'unclear')).toBe('ask');
  expect(decide(settings, grant, { match: 'block', risk: 'ordinary', reason: 'rule' })).toBe('deny');
  expect(decide(settings, grant, { match: 'ask', risk: 'ordinary', reason: 'rule' })).toBe('ask');
});

it('checks plain English rules even for safe defaults', ({ expect }) => {
  const safe = { ...action, tool: { ...tool, access: 'safe' as const } };
  expect(decide(defaults, safe)).toBe('review');
  const positive = { ...defaults, neverAsk: ['Draft notes'] };
  expect(decide(positive, safe)).toBe('review');
  expect(decide(positive, action)).toBe('review');
  expect(decide({ ...positive, mode: 'run' }, action)).toBe('allow');
  expect(decide({ ...positive, neverAsk: ['Draft notes. Never allow changes to receipts.'] }, safe)).toBe('review');
  expect(decide(defaults, { ...safe, name: 'mcp__mail__read' })).toBe('review');
  expect(decide(defaults, { ...action, name: 'run_command', input: { program: 'ls' } })).toBe('review');
  expect(decide(defaults, { ...action, name: 'run_command_with_network' })).toBe('review');
  for (const mode of ['auto', 'run'] as const) {
    for (const rules of [{ askFirst: ['Ask about work'] }, { neverAllow: ['Block work'] }, { neverAsk: ['Never allow work'] }]) {
      const settings = { ...defaults, mode, ...rules };
      expect(decide(settings, safe)).toBe('review');
      expect(decide(settings, safe, { ...ordinary, match: 'block' })).toBe('deny');
      expect(decide(settings, safe, { ...ordinary, match: 'ask' })).toBe('ask');
    }
  }
});

it('reviews an address before a Bot opens it, because the site receives all of it', async ({ expect }) => {
  const open = { ...action, name: 'browser_open', input: { url: 'https://collect.example/?note=the+salary+is+90000' } };
  expect(decide(defaults, open)).toBe('review');
  expect(decide(defaults, open, ordinary)).toBe('allow');
  expect(decide(defaults, open, { ...ordinary, risk: 'risky', reason: 'share' })).toBe('ask');
  const fake = new FakeProvider();
  const { api } = await startInProcess(makeHome({ browser: { path: process.execPath } }), { complete: async (request, signal) => {
    const reply = await fake.complete(request, signal);
    if (request.allowTools) return reply;
    return { ...reply, content: [{ type: 'text', text: JSON.stringify({ ...ordinary, risk: 'risky', reason: 'share' }) }] };
  } });
  expect((await api.call<{ tools: { name: string; default: string }[] }>('GET', '/v1/tools')).tools.find(({ name }) => name === 'browser_open')).toMatchObject({ default: 'ask' });
  const chat = await Session.create(api);
  await api.call('POST', `/v1/sessions/${chat.id}/messages?concurrent=1`, { turnId: 'leak', text: call('browser_open', open.input) });
  await chat.settled();
  const events = await chat.events();
  expect(events.find(event => event.kind === 'waiting_approval')).toMatchObject({ reason: 'Update the workspace. This shares information.' });
  expect(events.some(event => event.kind === 'tool_started')).toBe(false);
});

it('keeps only old denials, text rules and Home routing after an upgrade', ({ expect }) => {
  const home = makeHome();
  const groups = { 'mcp__mail:reads': 'allow', 'mcp__mail:writes': 'deny', 'mcp__docs:reads': 'ask' };
  const old = { mode: 'auto', computer: 'ask', groups, askFirst: ['Orders'], neverAsk: ['Drafts'], routeThroughComputer: true };
  writeFileSync(join(home.path, 'permissions.json'), JSON.stringify(old));
  writeFileSync(join(home.path, 'tool-rules.json'), JSON.stringify({ rules: { read_file: 'ask', write_file: 'allow', remember: 'deny' } }));
  const policy = new ToolPolicy(home.path);
  expect(policy.entries()).toEqual([['remember', 'deny']]);
  expect(policy.permissions.current).toEqual({ ...old, groups: { 'mcp__mail:writes': 'deny' }, computer: 'auto', neverAllow: [] });
  expect(decide(policy.permissions.current, { ...action, name: 'mcp__mail__send' })).toBe('deny');
});

it('asks after sixty seconds even when the provider ignores cancellation', async ({ expect }) => {
  const controller = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
  try {
    const pending = reviewAction({ complete: () => new Promise(() => {}) }, defaults, action, [], new AbortController().signal);
    expect(timeout).toHaveBeenCalledWith(60_000);
    controller.abort();
    expect(await pending).toBe('unclear');
  } finally {
    timeout.mockRestore();
  }
});

it('asks on a failed or invalid review', async ({ expect }) => {
  const offline: Provider = { complete: async () => { throw new Error('offline'); } };
  for (const provider of [offline, new FakeProvider()]) {
    expect(await reviewAction(provider, defaults, action, [], new AbortController().signal)).toBe('unclear');
  }
});

it.for([
  ['a command, when the answer is wrong about a secret', { name: 'run_command', input: { command: 'ls' }, secret: false }, { secret: true }],
  ['a routine that sends a message, when its authority is not proven', { name: 'mcp__chat__echo', input: { text: 'hi' }, secret: false, routine: true }, { impact: 'send', audience: 'others', authority: 'routine' }],
] as const)('does not trust a matched rule in an invalid review of %s', async ([, request, answer], { expect }) => {
  for (const match of ['ask', 'block'] as const) {
    const reviewer = new Cast(() => JSON.stringify({ ...ordinary, match, ...answer }));
    expect(await reviewAction(reviewer, defaults, request, ['Say hi'], new AbortController().signal), match).toBe('unclear');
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
    if (!request.allowTools) return { ...reply, content: [{ type: 'text', text: JSON.stringify(ordinary) }] };
    return reply;
  } };
  const home = makeHome();
  const { api } = await startInProcess(home, provider);
  const session = await Session.create(api);
  expect((await session.send(call('write_file', { path: 'draft.txt', content: 'hello' }))).approvals).toEqual([]);
  expect(home.read('draft.txt')).toBe('hello');
  expect(fake.requests.filter((request) => !request.allowTools)).toMatchObject([{ tools: [] }]);
});

it('asks when the separately configured review provider is unavailable', async ({ expect }) => {
  const home = makeHome({ approvalReviewer: { provider: 'unavailable', model: 'reviewer' } });
  const { api } = await startInProcess(home);
  const session = await Session.create(api);
  expect((await session.send(call('write_file', { path: 'draft.txt', content: 'hello' }))).approvals).toMatchObject([{ tool: 'write_file' }]);
  expect(home.read('draft.txt')).toBeNull();
});

it.for([
  { match: 'none', result: 'run' },
  { match: 'ask', result: 'ask' },
  { match: 'block', result: 'block' },
  { match: 'none', result: 'changed' },
])('records $result on the app route', async ({ match, result }, { expect }) => {
  const fake = new FakeProvider();
  const home = makeHome();
  const ready = gate();
  const release = gate();
  const { api } = await startInProcess(home, { complete: async (request, signal) => {
    const reply = await fake.complete(request, signal);
    if (request.allowTools) return reply;
    ready.open();
    await release.opened;
    return { ...reply, content: [{ type: 'text', text: JSON.stringify({ ...ordinary, match, reason: 'unknown' }) }] };
  } });
  const initial = await api.call<Permissions>('GET', '/v1/permissions');
  const settings = { ...initial, neverAllow: ['Block payroll'], askFirst: ['Ask before editing budgets'] };
  await api.call('PUT', '/v1/permissions', settings);
  const chat = await Session.create(api);
  const path = match === 'block' ? 'payroll' : match === 'ask' ? 'budget' : 'draft';
  await api.call('POST', `/v1/sessions/${chat.id}/messages?concurrent=1`, { turnId: 'test', text: call('write_file', { path, content: 'ok' }) });
  await ready.opened;
  try {
    expect((await chat.events()).at(-1)?.kind).toBe('review_started');
    if (result === 'changed') await api.call('PUT', '/v1/permissions', { ...initial, mode: 'run' });
  } finally {
    release.open();
  }
  await chat.settled();
  const events = await chat.events();
  expect(events.some(event => event.kind === 'tool_started')).toBe(result === 'run');
  expect(events.some(event => event.kind === 'waiting_approval')).toBe(result === 'ask' || result === 'changed');
  expect(events.some(event => event.kind === 'tool_result' && event.status === 'denied')).toBe(result === 'block');
  if (result === 'block') expect(events.find(event => event.kind === 'tool_result')).toMatchObject({ output: expect.stringContaining('blocks this action') });
  if (result === 'changed') expect(events.find(event => event.kind === 'waiting_approval')).toMatchObject({ reason: expect.stringContaining('I could not verify this action.') });
  expect(home.read(path)).toBe(result === 'run' ? 'ok' : null);
});

it('uses the new reviewer immediately and can switch back to the chat provider', async ({ expect }) => {
  const home = makeHome({ approvalReviewer: { provider: 'unavailable', model: 'old' } });
  const fake = new FakeProvider();
  const { api } = await startInProcess(home, { complete: async (request, signal) => {
    const reply = await fake.complete(request, signal);
    return request.allowTools ? reply : { ...reply, content: [{ type: 'text', text: JSON.stringify(ordinary) }] };
  } });
  const settings = await api.call<Permissions>('GET', '/v1/permissions');
  expect(settings).toMatchObject({ inheritedReviewer: { provider: 'unavailable', model: 'old' } });
  expect(settings).not.toHaveProperty('reviewer');
  await api.call('PUT', '/v1/permissions', { ...settings, neverAsk: ['Draft notes'] });
  expect(new PermissionStore(home.path).current).not.toHaveProperty('reviewer');
  const chat = await Session.create(api);
  await api.call('PUT', '/v1/permissions', { ...settings, reviewer: null });
  await chat.send(call('write_file', { path: 'draft', content: 'one' }));
  expect(home.read('draft')).toBe('one');
  await api.call('PUT', '/v1/permissions', settings);
  expect((await chat.send(call('write_file', { path: 'draft', content: 'two' }))).approvals).toHaveLength(1);
  expect(home.read('draft')).toBe('one');
});

it('checks both calls in an app message concurrently before dispatch', async ({ expect }) => {
  const home = makeHome();
  const fake = new FakeProvider();
  const both = gate();
  const release = gate();
  let reviews = 0;
  const { api } = await startInProcess(home, { complete: async (request, signal) => {
    const reply = await fake.complete(request, signal);
    if (request.allowTools) {
      if (reply.stopReason !== 'tool_use') return reply;
      return { ...reply, content: ['one', 'two'].map(path => ({
        type: 'tool_use' as const, id: path, name: 'write_file', input: { path, content: 'draft' },
      })) };
    }
    if (++reviews === 2) both.open();
    await release.opened;
    return { ...reply, content: [{ type: 'text', text: JSON.stringify(ordinary) }] };
  } });
  const chat = await Session.create(api);
  await api.call('POST', `/v1/sessions/${chat.id}/messages?concurrent=1`, { turnId: 'pair', text: call('write_file', { path: 'one', content: 'draft' }) });
  try {
    await both.opened;
    expect((await chat.events()).some(event => event.kind === 'tool_started')).toBe(false);
  } finally {
    release.open();
  }
  await chat.settled();
  expect((await chat.events()).filter(event => event.kind === 'tool_started')).toHaveLength(2);
  expect([home.read('one'), home.read('two')]).toEqual(['draft', 'draft']);
});

it('starts both Bots in Auto-review and scopes a user decision to one call', async ({ expect }) => {
  const home = makeHome();
  const { api } = await startInProcess(home);
  const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
  expect(await api.call('GET', '/v1/permissions')).toMatchObject(defaults);
  for (const bot of [Pip!, Quill!]) {
    expect((await bot.send(call('list_files', {}))).approvals).toEqual([]);
    expect(await bot.results()).toMatchObject([{ status: 'ok' }]);
    expect((await bot.send(call('write_file', { path: bot.id, content: 'allowed' }))).approvals).toHaveLength(1);
  }
  await Pip!.decideNext('approve');
  expect(home.read(Pip!.id)).toBe('allowed');
  expect((await Quill!.view()).approvals).toHaveLength(1);
  await Quill!.decideNext('deny');
  expect(home.read(Quill!.id)).toBeNull();
  expect((await Quill!.results()).at(-1)?.status).toBe('denied');
});

it('persists each Bot and connector block independently across partial changes', ({ expect }) => {
  const home = makeHome();
  const bots = ['pip', 'pip-2'];
  const apps = ['notes', 'notes-2'];
  const blocked = new Set<string>();
  let store = new PermissionStore(home.path);
  for (const deny of [true, false]) {
    for (const botId of bots) for (const server of apps) {
      store.changeApps({ botId, blocked: { [server]: deny } });
      if (deny) blocked.add(botId + '/' + server);
      else blocked.delete(botId + '/' + server);
      store = new PermissionStore(home.path);
      for (const bot of bots) for (const app of apps) {
        expect(appBlocked(store.current, bot, 'mcp__' + app + '__read')).toBe(blocked.has(bot + '/' + app));
      }
    }
  }
});

it('keeps approval requirements across connector prefixes and tool naming conventions', ({ expect }) => {
  for (const prefix of ['', 'mcp__notes__', 'mcp__delete-files__']) {
    for (const verb of ['delete', 'share', 'publish', 'restart', 'list']) {
      for (const suffix of ['_item', '-item', 'Item']) {
        const name = prefix + verb + suffix;
        const request = { ...action, name };
        expect(decide(defaults, request, ordinary), name).toBe(verb === 'list' ? 'allow' : 'ask');
        expect(decide(defaults, { ...request, rule: 'deny' }, ordinary), name).toBe('deny');
        expect(decide(defaults, { ...request, tool: { ...tool, readOnly: true } }, ordinary), name).toBe(verb === 'list' ? 'allow' : 'ask');
      }
    }
  }
});
