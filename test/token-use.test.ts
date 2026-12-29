import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, it } from 'vitest';
import type { ApiClient } from '../src/client.js';
import type { ModelRequest } from '../src/provider.js';
import { Cast } from './cast.js';
import { call, makeHome, Session, startInProcess } from './helpers.js';

const LEDGER = ['lot,qty,status', ...Array.from({ length: 3_000 }, (_, at) => `LOT-${String(at).padStart(4, '0')},${at * 3},open`)];
const SKILL = { name: 'Weekly report', description: 'Use for the Friday report.', instructions: 'Start with the numbers.' };

const homeWith = (files: Record<string, string | Buffer>, config = {}, secrets = {}) => {
  const home = makeHome(config, secrets);
  mkdirSync(home.workspace);
  for (const [name, content] of Object.entries(files)) writeFileSync(home.file(name), content);
  return home;
};
const read = async (home: ReturnType<typeof makeHome>, ...inputs: object[]) => {
  const session = await Session.create((await startInProcess(home)).api);
  await session.send(inputs.map((input) => call('read_file', input)).join('\n'));
  return session.results();
};

describe.concurrent('read_file with containing', () => {
  it('returns every matching line as it is, past the limit of a whole read, with the names of the columns', async ({ expect }) => {
    const again = 'LOT-2999,1,returned';
    const home = homeWith({ 'ledger.csv': [...LEDGER, again, ''].join('\r\n') });
    const [found, whole] = await read(home, { path: 'ledger.csv', containing: 'LOT-2999' }, { path: 'ledger.csv' });
    expect(whole?.output).toContain('[output cut]');
    expect(whole?.output).not.toContain('LOT-2999');
    expect(found).toEqual({
      status: 'ok',
      output: ['2 of 3002 lines have this exact text. Line 1 is here only for context.', '1: lot,qty,status', '3001: LOT-2999,8997,open', `3002: ${again}`].join('\n'),
    });
  });

  it('gives the whole file when nothing matches, so that another spelling is not missed', async ({ expect }) => {
    const text = 'lot,status\nLot 1,Hold\n';
    const [missed, inLong] = await read(homeWith({ 'short.csv': text, 'ledger.csv': LEDGER.join('\n') }), { path: 'short.csv', containing: 'hold' }, { path: 'ledger.csv', containing: 'hold' });
    expect(missed?.output).toBe(`None of the 2 lines has this exact text. Upper and lower case count as different. This is the whole file:\n${text}`);
    expect(inLong?.output).toMatch(/^None of the 3001 lines .* Try another form of it before you say that it is missing\.$/);
  });

  it('matches text and not patterns, and tells upper and lower case apart', async ({ expect }) => {
    const home = homeWith({ 'ledger.csv': LEDGER.join('\n') });
    const missing = { status: 'ok', output: expect.stringMatching(/^None of the 3001 lines /) as string };
    expect(await read(home, { path: 'ledger.csv', containing: 'lot-0001' }, { path: 'ledger.csv', containing: 'LOT-.*' })).toEqual([missing, missing]);
  });

  it('refuses a file that it cannot search completely', async ({ expect }) => {
    const home = homeWith({
      'long.txt': 'x\n'.repeat(2_000_001),
      'latin.txt': Buffer.from('caf\xe9 LOT-1\n', 'latin1'),
      'wide.txt': Buffer.from('LOT-1\n', 'utf16le'),
    });
    const results = await read(home, ...['long.txt', 'latin.txt', 'wide.txt'].map((path) => ({ path, containing: 'LOT-1' })));
    expect(results.map(({ status }) => status)).toEqual(['error', 'error', 'error']);
    for (const { output } of results) expect(output).toMatch(/Read it without containing\.$/);
  });

  it('says how many lines match when they do not all fit', async ({ expect }) => {
    const home = homeWith({ 'ledger.csv': LEDGER.join('\n') }, { outputLimitBytes: 200 });
    const [found] = await read(home, { path: 'ledger.csv', containing: 'open' });
    expect(found?.output).toMatch(/^3000 of 3001 lines .*\[output cut\]$/s);
  });

  it('cannot be used to guess a secret, or to leave the workspace', async ({ expect }) => {
    const home = homeWith({ 'env.txt': 'first\nkey=super-secret-value\n' }, {}, { API: 'super-secret-value' });
    const [guess, line, outside] = await read(home, { path: 'env.txt', containing: 'super-sec' }, { path: 'env.txt', containing: 'key=' }, { path: '../config.json', containing: 'port' });
    expect(guess?.output).toMatch(/^None of the 2 lines/);
    expect(line?.output).toContain('2: key=[redacted:API]');
    expect(outside).toMatchObject({ status: 'error', output: expect.stringContaining('outside the workspace') as string });
  });
});

const textIn = (request: ModelRequest | undefined) => (request?.messages ?? []).flatMap(({ content }) => content.flatMap((block) => (block.type === 'text' ? [String(block.text)] : [])));
const blocksIn = (request: ModelRequest | undefined) => (request?.messages ?? []).flatMap(({ content }) => content.map(({ type }) => type));

async function withSkill() {
  const provider = new Cast(() => 'Done.');
  const { api } = await startInProcess(makeHome(), provider);
  await api.call('PUT', '/v1/skills/weekly-report', SKILL);
  return { provider, api, session: await Session.create(api) };
}
const pick = async (api: ApiClient, session: Session, slug: string, more: object = {}) => {
  await api.call('POST', `/v1/sessions/${session.id}/messages?skill=${slug}`, { text: `Use the ${slug} skill: what shipped?`, ...more });
  return session.settled();
};

describe.concurrent('a skill that the user picks', () => {
  it('is in the first request, whole and once, and stays in the conversation', async ({ expect }) => {
    const { provider, api, session } = await withSkill();
    await session.send(call('skill_list', {}));
    await pick(api, session, 'weekly-report');
    expect(provider.scenes).toHaveLength(2);
    const request = provider.scenes[1]?.request;
    expect(textIn(request).at(-2)).toContain('Use the weekly-report skill: what shipped?');
    const [loaded] = await session.results();
    expect(loaded).toMatchObject({ status: 'ok', output: expect.stringMatching(/^This is guidance the user saved.*Start with the numbers\.\n$/s) as string });
    expect(textIn(request).at(-1)).toContain(loaded?.output);
    expect(textIn(request).at(-1)).toMatch(/\[end of the skill\]$/);
    // A provider refuses a tool result without its call.
    expect(blocksIn(request)).not.toContain('tool_result');
    expect((await session.events()).filter(({ kind }) => kind === 'tool_call')).toMatchObject([{ tool: 'skill_load', input: { slug: 'weekly-report' }, access: 'safe' }]);

    await session.send('And next week?');
    expect(textIn(provider.scenes[2]?.request).filter((text) => text.includes(SKILL.instructions))).toHaveLength(1);
  });

  it('is not loaded because of the words in a message', async ({ expect }) => {
    const { provider, session } = await withSkill();
    await session.send('Use the weekly-report skill: what shipped?');
    expect(await session.results()).toEqual([]);
    expect(textIn(provider.scenes[0]?.request).join('\n')).not.toContain(SKILL.instructions);
  });

  it.for(['ask', 'deny'] as const)('is left to the model when a rule says %s', async (rule, { expect }) => {
    const { provider, api, session } = await withSkill();
    if (rule === 'deny') await api.call('PUT', '/v1/tools/skill_load/rule', { rule });
    else await api.call('PUT', '/v1/permissions', { ...await api.call<object>('GET', '/v1/permissions'), askFirst: ['Ask before loading a skill'] });
    expect((await pick(api, session, 'weekly-report')).lastTurn?.status).toBe('completed');
    expect(await session.results()).toEqual([]);
    expect(textIn(provider.scenes[0]?.request).join('\n')).not.toContain(SKILL.instructions);
  });

  it.for(['gone', '../escape', ''])('leaves the message as it was when the skill is %j', async (slug, { expect }) => {
    const { provider, api, session } = await withSkill();
    expect((await pick(api, session, slug)).lastTurn?.status).toBe('completed');
    expect(textIn(provider.scenes[0]?.request)).toEqual([expect.stringContaining('what shipped?')]);
  });

  it('is not loaded in an offline call, which has no tools', async ({ expect }) => {
    const { api, session } = await withSkill();
    await pick(api, session, 'weekly-report', { voiceCall: 'offline' });
    expect((await session.events()).some(({ kind }) => kind === 'tool_call')).toBe(false);
  });
});

it('runs several reads of one reply in order, and goes on after one that fails', async ({ expect }) => {
  const home = homeWith({ 'a.txt': 'one', 'b.txt': 'two' });
  const provider = new Cast(({ results }) => (results.length ? 'Done.' : 'unused'));
  const complete = provider.complete.bind(provider);
  provider.complete = async (request, signal) => {
    const reply = await complete(request, signal);
    if (provider.scenes.length > 1) return reply;
    const paths = ['a.txt', 'missing.txt', 'b.txt'];
    return { ...reply, stopReason: 'tool_use', content: paths.map((path) => ({ type: 'tool_use', id: path, name: 'read_file', input: { path } })) };
  };
  const session = await Session.create((await startInProcess(home, provider)).api);
  await session.send('Read a.txt, missing.txt and b.txt');
  expect(provider.scenes).toHaveLength(2);
  expect(provider.scenes[1]?.results).toEqual(['one', expect.stringContaining('missing.txt'), 'two']);
});
