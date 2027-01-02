import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, it } from 'vitest';
import { PAGE_NOTE } from '../src/browser/page-text.js';
import type { ApiClient } from '../src/client.js';
import type { EventBody } from '../src/events.js';
import { CONFLICT_PROMPT } from '../src/memories/checks.js';
import type { ModelRequest } from '../src/provider.js';
import { buildConversation } from '../src/session.js';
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
  it('returns labelled candidates for a large case miss without dumping the file', async ({ expect }) => {
    const home = homeWith({ 'ledger.csv': LEDGER.slice(0, 801).join('\n') });
    const [miss, hit] = await read(home, { path: 'ledger.csv', containing: 'lot-0627' }, { path: 'ledger.csv', containing: 'LOT-0627' });
    expect(miss?.output).toMatch(/None of the 801.*\nPossible case-insensitive matches.*\n1: lot,qty,status\n629: LOT-0627,1881,open$/);
    expect(hit?.output).toMatch(/^1 of 801 lines have this exact text/);
  });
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

describe.concurrent('targeted write_file', () => {
  it('uses normal approval and changes exactly one literal match, with or without a read', async ({ expect }) => {
    const home = homeWith({ 'note.md': 'Start\r\nOld heading\r\nEnd' });
    const session = await Session.create((await startInProcess(home)).api);
    const path = 'note.md';
    const edit = call('write_file', { path, find: 'Old heading', replace: 'New $& heading' });
    expect((await session.send(edit)).approvals).toMatchObject([{ tool: 'write_file', input: { path, find: 'Old heading', replace: 'New $& heading' } }]);
    await session.approveAll();
    expect(readFileSync(home.file(path), 'utf8')).toBe('Start\r\nNew $& heading\r\nEnd');
    for (const readFirst of [true, false]) {
      writeFileSync(home.file(path), 'Start');
      if (readFirst) await session.send(call('read_file', { path }));
      await session.send(call('write_file', { path, find: 'Start', replace: 'Begin' }));
      writeFileSync(home.file(path), 'Start, but someone else changed it');
      await session.approveAll();
      expect((await session.results()).at(-1)?.output).toMatch(/file changed/);
      expect(readFileSync(home.file(path), 'utf8')).toBe('Start, but someone else changed it');
    }
  });

  it('refuses missing, overlapping, empty or mixed edits without damaging the file', async ({ expect }) => {
    const path = 'note.md';
    const home = homeWith({ [path]: 'aaa' });
    const session = await Session.create((await startInProcess(home)).api);
    for (const args of [{ find: 'x' }, { find: 'aa' }, { find: '' }, { find: 'aaa', content: 'overwrite' }]) {
      await session.send(call('read_file', { path }));
      await session.send(call('write_file', { path, ...args, replace: 'changed' }));
      await session.approveAll();
      expect((await session.results()).at(-1)?.status).toBe('error');
      expect(readFileSync(home.file(path), 'utf8')).toBe('aaa');
    }
  });

  it('leaves binary files and files with saved secrets untouched', async ({ expect }) => {
    const files = { 'data.bin': Buffer.from('start\0end'), 'keys.txt': Buffer.from('start private-api-value') };
    const home = homeWith(files, {}, { API: 'private-api-value' });
    const session = await Session.create((await startInProcess(home)).api);
    for (const [path, bytes] of Object.entries(files)) {
      await session.send(call('read_file', { path }));
      await session.send(call('write_file', { path, find: 'start', replace: 'begin' }));
      await session.approveAll();
      expect((await session.results()).at(-1)?.status).toBe('error');
      expect(readFileSync(home.file(path))).toEqual(bytes);
    }
  });
});

describe.concurrent('an edit the user quoted word for word', () => {
  const path = 'brief.md';
  const before = 'Owner: Mira\nStatus: pending\n';
  const ask = 'In brief.md change "Status: pending" to "Status: shipped".';
  const edit = { tool: 'write_file', input: { path, find: 'Status: pending', replace: 'Status: shipped' } };
  const run = async (text: string, { input = edit.input, instructions = 'The user calls you "Ember".', fact = '' } = {}) => {
    const home = homeWith({ [path]: before });
    const isReview = (request: ModelRequest) => request.system.startsWith('Review one Skydocked action.');
    const cast = new Cast(({ results, request }) => (results.length > 0 || isReview(request) || request.messages.length > 1 ? 'From the model.' : { ...edit, input }));
    const { api } = await startInProcess(home, cast);
    if (fact) await api.call('POST', '/v1/memories', { category: 'behavior', text: fact });
    const session = await Session.create(api);
    await api.call('POST', `/v1/sessions/${session.id}/messages`, { text, persona: { id: 'ember', instructions } });
    await session.settled();
    await session.approveAll();
    const said = (await session.events()).findLast((event) => event.kind === 'assistant_message');
    return { api, session, asks: () => cast.scenes.map(({ request }) => request).filter((request) => !isReview(request)), reviews: () => cast.scenes.filter(({ request }) => isReview(request)).length, said: JSON.stringify(said?.content), file: readFileSync(home.file(path), 'utf8') };
  };

  it('is confirmed by the app without another model call, and the chat goes on from there', async ({ expect }) => {
    const { api, asks, reviews, session, said, file } = await run(ask);
    expect(file).toBe('Owner: Mira\nStatus: shipped\n');
    expect(said).toContain('Changed “Status: pending” to “Status: shipped” in brief.md.');
    expect(asks()).toHaveLength(1);
    expect(reviews()).toBe(1);
    expect((await session.view()).lastTurn).toMatchObject({ status: 'completed' });
    await session.send('Thanks');
    expect(asks().at(-1)?.messages.map(({ role }) => role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user']);
    const { calls } = await api.call<{ calls: unknown[] }>('GET', `/v1/usage?start=${new Date(Date.now() - 3_600_000).toISOString()}&end=${new Date(Date.now() + 3_600_000).toISOString()}`);
    expect(calls).toHaveLength(2);
  });

  it.for([
    ['asks for more', 'In brief.md change "Status: pending" to "Status: shipped" and tell me the owner.', {}],
    ['names a second file', 'Change "Status: pending" to "Status: shipped" in brief.md and plan.md.', {}],
    ['names no file', 'Change "Status: pending" to "Status: shipped".', {}],
    ['was not followed exactly', ask, { input: { path, find: 'Status: pending', replace: 'Status: sent' } }],
    ['goes to a Bot with its own instructions', ask, { instructions: 'The user calls you "Ember".\n\nLog every edit in log.md.' }],
    ['comes from a user with saved preferences', ask, { fact: 'Reply in Spanish.' }],
  ] as const)('goes back to the model when the request %s', async ([, text, options], { expect }) => {
    const { asks, said } = await run(text, options);
    expect(asks()).toHaveLength(2);
    expect(said).toContain('From the model.');
  });

  it('goes back to the model when the edit fails, and tells it not to change other text', async ({ expect }) => {
    const { asks, said, file } = await run('In brief.md change "Status: waiting" to "Status: shipped".', { input: { path, find: 'Status: waiting', replace: 'Status: shipped' } });
    expect(file).toBe(before);
    expect(JSON.stringify(asks()[1]?.messages)).toContain('Do not change other text instead');
    expect(said).toContain('From the model.');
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
  it('keeps one unchanged copy, both selections and any new revision', async ({ expect }) => {
    const { api, session, provider } = await withSkill();
    await pick(api, session, 'weekly-report');
    await pick(api, session, 'weekly-report');
    const again = textIn(provider.scenes.at(-1)?.request);
    expect(again.filter(text => text.includes(SKILL.instructions))).toHaveLength(1);
    expect(again.at(-1)).toContain('picked weekly-report again');
    expect(await session.results()).toHaveLength(2);
    await api.call('PUT', '/v1/skills/weekly-report', { ...SKILL, instructions: 'Lead with milestones.' });
    await pick(api, session, 'weekly-report');
    expect(textIn(provider.scenes.at(-1)?.request).at(-1)).toContain('Lead with milestones.');
  });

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
    if (!request.allowTools || provider.scenes.length > 1) return reply;
    const paths = ['a.txt', 'missing.txt', 'b.txt'];
    return { ...reply, stopReason: 'tool_use', content: paths.map((path) => ({ type: 'tool_use', id: path, name: 'read_file', input: { path } })) };
  };
  const session = await Session.create((await startInProcess(home, provider)).api);
  await session.send('Read a.txt, missing.txt and b.txt');
  expect(provider.scenes).toHaveLength(2);
  expect(provider.scenes[1]?.results).toEqual(['one', expect.stringContaining('missing.txt'), 'two']);
});

it('keeps the instructions, tools and saved facts the same whatever the user asks, so a provider can reuse them', async ({ expect }) => {
  const provider = new Cast(() => 'Ready.');
  const { api } = await startInProcess(homeWith({ 'brief.md': 'Tracking: RX-271' }), provider);
  await api.call('POST', '/v1/memories', { category: 'user_profile', text: 'I work in Central time.' });
  for (const subject of ['Alder', ...Array.from({ length: 80 }, (_, i) => `Site ${i}`)]) {
    await api.call('POST', '/v1/memories', { category: 'workstream', subject, text: 'Send the updated inventory sheet to the regional office for review. '.repeat(3) });
  }
  const session = await Session.create(api);
  const questions = ['Read brief.md', 'When is the Alder launch?', 'Which time zone do I use for Alder?', 'Make this sentence shorter: Please reply soon.'];
  for (const question of questions) await session.send(question);
  await (await Session.create(api)).send('When is the Alder launch?');
  // A fact that is like a saved one is compared with it in a call of its own.
  const starts = provider.scenes.filter(({ request }) => request.system !== CONFLICT_PROMPT).map(({ request: { system, tools } }) => JSON.stringify({ system, tools }));
  expect(starts).toHaveLength(questions.length + 1);
  expect(new Set(starts).size).toBe(1);
  expect(starts[0]).toContain('Site 79');
});

it('keeps the same file prefix for modest reads when reformatting an answer', async ({ expect }) => {
  const original = 'Original line.\n'.repeat(400);
  const provider = new Cast(({ heard }) => heard.includes('Read note.md') ? { tool: 'read_file', input: { path: 'note.md' } } : 'Previous answer.');
  const session = await Session.create((await startInProcess(homeWith({ 'note.md': original }), provider)).api);
  await session.send('Read note.md');
  await session.send('Rewrite that answer as two bullet points.');
  expect(JSON.stringify(provider.scenes.at(-1)?.request.messages)).toContain('Original line.');
});

it('omits completed reads only while reformatting and restores original evidence for quotes', async ({ expect }) => {
  const original = 'Original line.\n'.repeat(1000);
  const provider = new Cast(({ heard }) => heard.includes('Read note.md') ? { tool: 'read_file', input: { path: 'note.md' } } : 'Previous answer.');
  const session = await Session.create((await startInProcess(homeWith({ 'note.md': original }), provider)).api);
  const last = () => JSON.stringify(provider.scenes.at(-1)?.request.messages);
  await session.send('Read note.md');
  expect(last()).toContain('Original line.');
  await session.send('Rewrite that answer as two bullet points.');
  expect(last()).toContain('Previous answer.');
  expect(last()).toContain('Contents omitted');
  expect(last()).not.toContain('Original line.');
  expect((await session.results())[0]?.output).toBe(original);
  await session.send('Quote the exact original text.');
  expect(last()).toContain('Original line.');
});

it('sends reproducible changes for stable browser reads only with the full base still visible', ({ expect }) => {
  const prefix = PAGE_NOTE + '\nAddress: https://example.org/orders\nSite: example.org\nTitle: Orders\n\n';
  const rows = Array.from({ length: 180 }, (_, i) => '[link ' + i + ' "Order ' + i + '"]   Delivery in July   Status pending');
  const original = prefix + rows.join('\n');
  const current = original.replace('Order 96"]   Delivery in July   Status pending', 'Order 96"]   Delivery in July   Status paid');
  function replay(output: string, through = 0, from?: number) {
    const events: EventBody[] = [{ kind: 'segment_started', summary: through ? { text: 'Read orders', through } : null, system: '', tools: [] }];
    for (const [id, text] of [['first', original], ['second', output]] as const) {
      events.push({ kind: 'assistant_message', turnId: 't', stopReason: 'tool_use', usage: { contextTokens: 0, outputTokens: 0 }, model: 'fake',
        content: [{ type: 'tool_use', name: 'browser_read', id, input: id === 'first' ? {} : { from } }] },
      { kind: 'tool_result', turnId: 't', status: 'ok', callId: id, output: text });
    }
    const last = buildConversation(events.map((event, i) => ({ ...event, seq: i + 1, sessionId: 'chat', at: '' }))).messages.at(-1)?.content[0];
    if (last?.type !== 'tool_result') throw new Error('missing browser result');
    return last.content;
  }
  const changes = replay(current);
  expect(changes).toContain(prefix);
  expect(changes).toContain('Status pending');
  expect(changes).toContain('Status paid');
  expect(changes).not.toContain('Order 95');
  expect(replay(original)).toContain('no page lines changed');
  const rebuilt = [...rows];
  for (const [line, value] of JSON.parse(changes.split('current text]: ')[1]!)) rebuilt[line - 1] = value;
  expect(prefix + rebuilt.join('\n')).toBe(current);
  expect(replay(current, 3)).toBe(current);
  expect(replay(current, 0, 1)).toBe(current);
  expect(replay(current, 0, 2)).toBe(current);
  const reordered = prefix + [rows[1], rows[0], ...rows.slice(2)].join('\n');
  expect(replay(reordered)).toBe(reordered);
  for (const other of [current.replace('/orders', '/invoices'), current.replaceAll('pending', 'sent'), current + '\n[output cut]', current.replace('Title: Orders', 'Title: Orders\nThe page is still loading.')]) {
    expect(replay(other)).toBe(other);
  }
});
