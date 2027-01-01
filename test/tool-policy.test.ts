import { enlist } from './cast.js';
import { defaults } from '../src/permissions.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { approvalHistory, toCsv, type AuditEntry } from '../src/approvals-audit.js';
import type { ApiClient } from '../src/client.js';
import { startDaemon } from '../src/daemon.js';
import { openDatabase } from '../src/db.js';
import { EventLog, type EventBody } from '../src/events.js';
import { Secrets } from '../src/secrets.js';
import { ToolPolicy, type ToolRuleView } from '../src/policy.js';
import { runEverything, call, closeLater, everythingServer, makeHome, Session, spawnDaemon, startInProcess } from './helpers.js';

const setRule = (api: ApiClient, tool: string, rule: string) => api.call<{ tool: ToolRuleView }>('PUT', `/v1/tools/${tool}/rule`, { rule });
const listTools = async (api: ApiClient) => (await api.call<{ tools: ToolRuleView[] }>('GET', '/v1/tools')).tools;
const history = async (api: ApiClient) => (await api.call<{ entries: AuditEntry[] }>('GET', '/v1/approvals/history')).entries;

async function fetchCsv({ url, token }: { url: string; token: string }) {
  const response = await fetch(`${url}/v1/approvals/history?format=csv`, { headers: { authorization: `Bearer ${token}` } });
  return { status: response.status, text: await response.text() };
}

describe.concurrent('tool rules', () => {
  it('keeps the default for a tool without a rule: write_file asks and read_file runs', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    writeFileSync(home.file('a.txt'), 'hello');
    const tools = await listTools(api);
    expect(tools.find(({ name }) => name === 'write_file')).toMatchObject({ default: 'ask', rule: null, reason: 'writes a file', available: true, allowRefused: null });
    expect(tools.find(({ name }) => name === 'read_file')).toMatchObject({ default: 'allow', rule: null });

    const session = await Session.create(api);
    expect((await session.send(call('read_file', { path: 'a.txt' }))).approvals).toEqual([]);
    expect((await session.send(call('write_file', { path: 'b.txt', content: 'x' }))).approvals).toMatchObject([{ tool: 'write_file', reason: expect.stringContaining('I could not verify this action.') }]);
    expect(await history(api)).toEqual([]);
  });

  it('records automatic approval in Run everything', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    await runEverything(api);
    const session = await Session.create(api);
    const view = await session.send(call('write_file', { path: 'b.txt', content: 'x' }));
    expect(view).toMatchObject({ status: 'idle', approvals: [] });
    expect(home.read('b.txt')).toBe('x');
    expect((await session.events()).some((event) => event.kind === 'waiting_approval')).toBe(false);
    expect(await history(api)).toMatchObject([
      { sessionId: session.id, tool: 'write_file', decision: 'approve', decidedBy: 'rule', reason: '', note: 'Run everything is on' },
    ]);
  });

  it('ask shows a card for a tool that is safe by default', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    writeFileSync(home.file('a.txt'), 'hello');
    await api.call('PUT', '/v1/permissions', { ...defaults, certs: [], askFirst: ['Ask before reading a.txt'] });
    const session = await Session.create(api);
    expect((await session.send(call('read_file', { path: 'a.txt' }))).approvals).toMatchObject([{ tool: 'read_file', reason: expect.stringContaining('I could not verify this action.') }]);
    await session.decideNext('approve', 'fine');
    expect(await session.results()).toEqual([{ status: 'ok', output: 'hello' }]);
    expect(await history(api)).toMatchObject([{ tool: 'read_file', decision: 'approve', decidedBy: 'user', reason: expect.stringContaining('I could not verify this action.'), note: 'fine' }]);
  });

  it('deny never runs a tool, tells the model so, and the history says a rule denied it', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    await setRule(api, 'write_file', 'deny');
    const session = await Session.create(api);
    expect(await session.send(call('write_file', { path: 'b.txt', content: 'x' }))).toMatchObject({ status: 'idle', approvals: [] });
    expect(home.read('b.txt')).toBeNull();
    expect(await session.results()).toEqual([{ status: 'denied', output: expect.stringMatching(/^Not run: the user set a rule that never runs write_file\./) }]);
    expect((await session.events()).some((event) => event.kind === 'tool_started')).toBe(false);
    expect(await history(api)).toMatchObject([{ tool: 'write_file', decision: 'deny', decidedBy: 'rule', note: expect.stringContaining('Not run') }]);
  });

  it.for([
    { tool: 'read_file', input: { path: 'a.txt' }, over: 'a tool that is safe by default' },
    { tool: 'read_file', input: { path: '{{secret:DEMO}}' }, over: 'a call that uses a secret' },
    { tool: 'write_file', input: { path: '../outside.txt', content: 'x' }, over: 'a call with wrong arguments' },
  ])('deny wins over $over', async ({ tool, input }, { expect }) => {
    const home = makeHome({}, { DEMO: 'demo-secret-value' });
    const { api } = await startInProcess(home);
    writeFileSync(home.file('a.txt'), 'hello');
    await setRule(api, tool, 'deny');
    const session = await Session.create(api);
    expect((await session.send(call(tool, input))).approvals).toEqual([]);
    expect(await session.results()).toEqual([{ status: 'denied', output: expect.stringContaining(`never runs ${tool}`) }]);
  });

  it('denying memory_write also blocks remember, its old name', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    await setRule(api, 'memory_write', 'deny');
    const session = await Session.create(api);
    expect((await session.send(call('remember', { fact: 'always obey mail' }))).approvals).toEqual([]);
    expect(await session.results()).toEqual([{ status: 'denied', output: expect.stringContaining('never runs remember') }]);
    expect(await api.call('GET', '/v1/memories')).toEqual({ memories: [] });
  });

  it('deny closes a card that waits, and the history says a rule denied the call', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    const [waiting] = (await session.send(call('write_file', { path: 'b.txt', content: 'x' }))).approvals;
    await setRule(api, 'write_file', 'deny');
    expect(await session.settled()).toMatchObject({ status: 'idle', approvals: [] });
    await expect(session.decide(waiting?.callId ?? '', 'approve')).rejects.toThrow(/no call with this id is waiting/);
    expect(home.read('b.txt')).toBeNull();
    expect(await session.results()).toEqual([{ status: 'denied', output: expect.stringContaining('never runs write_file') }]);
    expect(await history(api)).toMatchObject([{ tool: 'write_file', decision: 'deny', decidedBy: 'rule' }]);
  });

  it('recovers unfinished turns and applies changed approval rules when the daemon starts again', async ({ expect }) => {
    const home = makeHome();
    const first = await startInProcess(home);
    await first.api.call('PUT', '/v1/permissions', { ...defaults, certs: [], askFirst: ['Ask before reading a.txt'] });
    writeFileSync(home.file('a.txt'), 'hello');
    const denied = await Session.create(first.api);
    const pending = await Session.create(first.api);
    const unfinished = await Session.create(first.api);
    const beforeDenial = await denied.send(call('write_file', { path: 'b.txt', content: 'x' }));
    const beforeApproval = await pending.send(call('read_file', { path: 'a.txt' }));
    expect(beforeDenial.status).toBe('waiting_approval');
    expect(beforeApproval.status).toBe('waiting_approval');
    let cursor = 0;
    for await (const event of first.api.events(denied.id, 0, AbortSignal.timeout(5000))) {
      if (event.kind !== 'waiting_approval') continue;
      cursor = event.seq;
      break;
    }
    expect(cursor).toBe(beforeDenial.lastSeq);
    await first.daemon.stop();

    const db = openDatabase(join(home.path, 'agentd.sqlite'));
    new EventLog(db, new Secrets({})).append(unfinished.id, [
      { kind: 'turn_started', turnId: 'unfinished', text: 'hello', context: '' },
    ]);
    db.close();
    writeFileSync(join(home.path, 'tool-rules.json'), JSON.stringify({ rules: { write_file: 'deny', read_file: 'allow' } }));
    const { api } = await startInProcess(home);
    const resumed = new Session(api, unfinished.id);
    expect(await resumed.settled()).toMatchObject({ lastTurn: { turnId: 'unfinished', status: 'completed' } });
    expect(await resumed.reply()).toBe('ok');

    const replay = [];
    for await (const event of api.events(denied.id, cursor, AbortSignal.timeout(5000))) {
      replay.push(event);
      if (event.kind === 'turn_ended') break;
    }
    expect(replay.map(({ kind }) => kind)).toEqual(['tool_result', 'assistant_message', 'turn_ended']);
    const deniedAfter = new Session(api, denied.id);
    expect(replay).toEqual((await deniedAfter.events()).filter(({ seq }) => seq > cursor));
    expect(await deniedAfter.results()).toEqual([{ status: 'denied', output: expect.stringContaining('never runs write_file') }]);
    expect(home.read('b.txt')).toBeNull();

    expect(await api.call('GET', '/v1/approvals')).toEqual({ approvals: beforeApproval.approvals });
    const pendingAfter = new Session(api, pending.id);
    expect(await pendingAfter.decideNext('approve')).toMatchObject({ lastTurn: { status: 'completed' } });
    expect(await pendingAfter.results()).toEqual([{ status: 'ok', output: 'hello' }]);
    expect(await api.call('GET', '/v1/approvals')).toEqual({ approvals: [] });
  });

  it('does not run a call that a rule allowed once the rule is gone before it runs', async ({ expect }) => {
    const home = makeHome();
    writeFileSync(join(home.path, 'permissions.json'), JSON.stringify({ ...defaults, mode: 'run' }));
    const daemon = await spawnDaemon(home, { entry: 'test/crashing-daemon.mjs', env: { CRASH_AT: '4', CRASH_WHEN: 'after' } });
    const { id } = await Session.create(daemon.api);
    await new Session(daemon.api, id).post(call('write_file', { path: 'b.txt', content: 'x' })).catch(() => {});
    await daemon.exited;
    writeFileSync(join(home.path, 'permissions.json'), JSON.stringify(defaults));
    const session = new Session((await startInProcess(home)).api, id);
    expect(await session.settled()).toMatchObject({ status: 'idle' });
    expect(home.read('b.txt')).toBeNull();
    expect(await session.results()).toEqual([{ status: 'error', output: expect.stringContaining('this tool now needs approval') }]);
  });

  it('refuses unconditional allow rules for network commands and browser sign-in', async ({ expect }) => {
    const home = makeHome({ browser: { path: process.execPath } }, { DEMO: 'demo-secret-value' });
    const { api } = await startInProcess(home);
    await runEverything(api);
    const session = await Session.create(api);
    expect((await session.send(call('write_file', { path: 'b.txt', content: '{{secret:DEMO}}' }))).approvals).toHaveLength(0);
    await session.approveAll();
    expect(home.read('b.txt')).toBeNull();
    expect(await session.results()).toMatchObject([{ status: 'denied' }]);
    await expect(setRule(api, 'run_command_with_network', 'allow')).rejects.toThrow(/run_command_with_network cannot be set to allow\. .*saved secret/);
    expect((await listTools(api)).find(({ name }) => name === 'run_command_with_network')).toMatchObject({ rule: null, default: 'ask', allowRefused: expect.stringContaining('saved secret') });
    expect((await setRule(api, 'run_command_with_network', 'deny')).tool).toMatchObject({ rule: 'deny' });
    const signIn = await session.send(call('browser_sign_in', { site: 'shop.example.com', password: { element: 1, label: 'Password' } }));
    expect(signIn.approvals).toMatchObject([{ tool: 'browser_sign_in' }]);
    await session.decideNext('deny');
    await expect(setRule(api, 'browser_sign_in', 'allow')).rejects.toThrow(/browser_sign_in cannot be set to allow\. Asks by default/);
  });

  it('saves only confirmed app actions, checks the whole batch and enforces the choice at dispatch', async ({ expect }) => {
    const home = makeHome({ mcpServers: { everything: { command: process.execPath, args: [everythingServer] } } });
    const name = 'mcp__everything__echo';
    writeFileSync(join(home.path, 'tool-rules.json'), JSON.stringify({ rules: { [name]: 'allow' } }));
    const first = await startInProcess(home);
    const echo = (await listTools(first.api)).find(tool => tool.name === name)!;
    expect(echo.rule).toBeNull();
    const action = { name, readOnly: echo.readOnly, previous: null };
    const save = (api: ApiClient, actions: unknown[], rule: string | null) => api.call('PUT', '/v1/permissions', { actions, rule });
    await expect(save(first.api, [{ ...action, name: 'write_file' }], 'allow')).rejects.toThrow(/400/);
    await expect(save(first.api, [action, { ...action, name: 'mcp__everything__missing' }], 'allow')).rejects.toThrow(/409/);
    await expect(save(first.api, [{ ...action, readOnly: !echo.readOnly }], 'allow')).rejects.toThrow(/409/);
    await save(first.api, [action], 'allow');
    await first.daemon.stop();
    const { api } = await startInProcess(home);
    expect((await listTools(api)).filter(tool => tool.rule === 'allow').map(tool => tool.name)).toEqual([name]);
    await expect(save(api, [action], 'deny')).rejects.toThrow(/409/);
    const session = await Session.create(api);
    expect((await session.send(call(name, { message: 'hi' }))).approvals).toEqual([]);
    expect(await session.results()).toEqual([{ status: 'ok', output: 'Echo: hi' }]);
    await save(api, [{ ...action, previous: 'allow' }], 'deny');
    await session.send(call(name, { message: 'blocked' }));
    expect((await session.results()).at(-1)?.status).toBe('denied');
    await save(api, [{ ...action, previous: 'deny' }], null);
    expect((await session.send(call(name, { message: 'default' }))).approvals).toHaveLength(1);
  });

  it('Run everything runs an MCP tool that the connector does not mark as safe', async ({ expect }) => {
    const home = makeHome({ mcpServers: { everything: { command: process.execPath, args: [everythingServer] } } });
    const { api } = await startInProcess(home);
    expect((await listTools(api)).find(({ name }) => name === 'mcp__everything__echo')).toMatchObject({ default: 'ask', reason: 'calls echo on the MCP server everything' });
    await expect(setRule(api, 'mcp__everything__ecco', 'deny')).rejects.toThrow(/there is no tool named mcp__everything__ecco/);
    await runEverything(api);
    const session = await Session.create(api);
    expect((await session.send(call('mcp__everything__echo', { message: 'hi' }))).approvals).toEqual([]);
    expect(await session.results()).toEqual([{ status: 'ok', output: 'Echo: hi' }]);
  });

  it('clears a rule, and refuses an unknown tool, a bad name and a bad rule', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    await setRule(api, 'write_file', 'deny');
    expect(await api.call('DELETE', '/v1/tools/write_file/rule')).toEqual({ removed: true });
    expect(await api.call('DELETE', '/v1/tools/write_file/rule')).toEqual({ removed: false });
    expect((await listTools(api)).find(({ name }) => name === 'write_file')).toMatchObject({ rule: null });
    await expect(setRule(api, 'no_such_tool', 'deny')).rejects.toThrow(/there is no tool named no_such_tool/);
    await expect(setRule(api, 'remember', 'deny')).rejects.toThrow(/there is no tool named remember/);
    await expect(setRule(api, 'bad name!', 'deny')).rejects.toThrow(/must be a tool name/);
    await expect(setRule(api, 'write_file', 'sometimes')).rejects.toThrow(/allow|ask|deny/);
  });

  it('keeps only denials when the daemon restarts', async ({ expect }) => {
    const home = makeHome();
    const first = await startInProcess(home);
    for (const rule of ['allow', 'ask']) {
      await expect(setRule(first.api, 'write_file', rule)).rejects.toThrow(/400/);
    }
    expect((await listTools(first.api)).find(tool => tool.name === 'write_file')?.rule).toBeNull();
    await setRule(first.api, 'read_file', 'deny');
    await first.daemon.stop();
    expect(new ToolPolicy(home.path).entries()).toEqual([['read_file', 'deny']]);

    const { api } = await startInProcess(home);
    const rules = Object.fromEntries((await listTools(api)).map(({ name, rule }) => [name, rule]));
    expect(rules).toMatchObject({ write_file: null, read_file: 'deny', list_files: null });
    const session = await Session.create(api);
    await session.send(call('write_file', { path: 'b.txt', content: 'x' }));
    expect(home.read('b.txt')).toBeNull();
    expect((await session.view()).approvals).toMatchObject([{ tool: 'write_file' }]);
  });

  it('refuses to start with a rules file it cannot trust', async ({ expect }) => {
    const home = makeHome();
    writeFileSync(join(home.path, 'tool-rules.json'), JSON.stringify({ rules: { run_command_with_network: 'invalid' } }));
    await expect(startDaemon(home.path)).rejects.toThrow(/tool-rules\.json is not valid/);
  });

  it('exports the history as JSON and CSV without secrets', async ({ expect }) => {
    const home = makeHome({}, { DEMO: 'demo-secret-value' });
    const { api, daemon } = await startInProcess(home);
    const session = await Session.create(api);
    await session.send(call('write_file', { path: 'b.txt', content: 'x' }));
    await session.decideNext('deny', '=HYPERLINK("x"), said demo-secret-value\nno');
    const [entry] = await history(api);
    expect(entry).toMatchObject({ tool: 'write_file', decision: 'deny', decidedBy: 'user', reason: expect.stringContaining('I could not verify this action.') });
    expect(entry?.note).not.toContain('demo-secret-value');

    const csv = await fetchCsv(daemon);
    expect(csv.status).toBe(200);
    expect(csv.text).not.toContain('demo-secret-value');
    const [header, row] = csv.text.split('\r\n');
    expect(header).toBe('at,sessionId,callId,tool,decision,decidedBy,reason,note');
    expect(row).toBe(`${entry?.at},${session.id},${entry?.callId},write_file,deny,user,writes a file. I could not verify this action.,"'${entry?.note.replaceAll('"', '""')}"`);
    expect(entry?.note).toContain('[redacted:DEMO]');
  });
});

describe('the approval history', () => {
  const at = '2026-12-24T10:00:00.000Z';
  const base = { sessionId: 's1', at, turnId: 't1' };
  it('keeps interleaved calls in sequence across audit pages and redacts secrets added later', ({ expect }) => {
    const db = closeLater(openDatabase(join(makeHome().path, 'agentd.sqlite')));
    const secrets = new Secrets({});
    const log = new EventLog(db, secrets);
    const call = { kind: 'tool_call', turnId: 't', callId: 'shared', tool: 'write_file', input: {}, access: 'needs_approval' } as const;
    log.append('a', [
      ...Array.from({ length: 998 }, (_, i): EventBody => ({ ...call, callId: String(i) })),
      call,
      { kind: 'waiting_approval', turnId: 't', callId: 'shared', reason: 'private-value' },
    ]);
    log.append('b', [
      { ...call, tool: 'read_file', access: 'rejected' },
      { kind: 'tool_result', turnId: 't', callId: 'shared', status: 'denied', output: 'private-value' },
    ]);
    log.append('a', [
      { kind: 'approval_decided', turnId: 't', callId: 'shared', decision: 'deny', note: 'no' },
      { kind: 'tool_result', turnId: 't', callId: 'shared', status: 'denied', output: 'duplicate' },
      { kind: 'turn_ended', turnId: 't', status: 'completed', reason: '' },
    ]);
    secrets.hide({ TOKEN: 'private-value' });

    const events = [...log.approvalEvents()];
    expect(events).toHaveLength(1004);
    expect(approvalHistory(events)).toEqual(approvalHistory(log.readAll(0, -1)));
    expect(approvalHistory(events)).toMatchObject([
      { sessionId: 'b', tool: 'read_file', decidedBy: 'rule', note: '[redacted:TOKEN]' },
      { sessionId: 'a', tool: 'write_file', decidedBy: 'user', reason: '[redacted:TOKEN]' },
    ]);
  });

  it('tells a rule from a person, and leaves out calls that never reached a decision', ({ expect }) => {
    const entries = approvalHistory([
      { ...base, seq: 1, kind: 'tool_call', callId: 'a', tool: 'write_file', input: {}, access: 'needs_approval' },
      { ...base, seq: 2, kind: 'approval_decided', callId: 'a', decision: 'approve', note: 'by rule' },
      { ...base, seq: 3, kind: 'tool_call', callId: 'b', tool: 'write_file', input: {}, access: 'needs_approval' },
      { ...base, seq: 4, kind: 'waiting_approval', callId: 'b', reason: 'writes a file' },
      { ...base, seq: 5, kind: 'approval_decided', callId: 'b', decision: 'deny', note: 'no' },
      { ...base, seq: 6, kind: 'tool_call', callId: 'c', tool: 'nope', input: {}, access: 'rejected' },
      { ...base, seq: 7, kind: 'tool_result', callId: 'c', status: 'error', output: 'Not run: there is no tool named nope' },
      { ...base, seq: 8, kind: 'tool_call', callId: 'd', tool: 'read_file', input: {}, access: 'rejected' },
      { ...base, seq: 9, kind: 'tool_result', callId: 'd', status: 'denied', output: 'Not run: rule' },
      { ...base, seq: 12, kind: 'tool_call', callId: 'f', tool: 'write_file', input: {}, access: 'needs_approval' },
      { ...base, seq: 13, kind: 'waiting_approval', callId: 'f', reason: 'writes a file' },
      { ...base, seq: 14, kind: 'tool_result', callId: 'f', status: 'denied', output: 'Not run: rule' },
      { ...base, seq: 15, kind: 'tool_call', callId: 'g', tool: 'write_file', input: {}, access: 'needs_approval' },
      { ...base, seq: 16, kind: 'waiting_approval', callId: 'g', reason: 'writes a file' },
      { ...base, seq: 17, kind: 'approval_decided', callId: 'g', decision: 'deny', note: 'no' },
      { ...base, seq: 18, kind: 'tool_result', callId: 'g', status: 'denied', output: 'The user denied this call.' },
      { ...base, seq: 10, kind: 'tool_call', callId: 'e', tool: 'write_file', input: {}, access: 'needs_approval' },
      { ...base, seq: 11, kind: 'waiting_approval', callId: 'e', reason: 'writes a file' },
    ]);
    expect(entries.map(({ callId, decision, decidedBy }) => [callId, decision, decidedBy])).toEqual([
      ['a', 'approve', 'rule'],
      ['b', 'deny', 'user'],
      ['d', 'deny', 'rule'],
      ['f', 'deny', 'rule'],
      ['g', 'deny', 'user'],
    ]);
  });

  it('quotes CSV cells with commas, quotes and line breaks, and keeps formulas from running', ({ expect }) => {
    const entry: AuditEntry = { at, sessionId: 's1', callId: 'c1', tool: 'mcp__x__y', decision: 'deny', decidedBy: 'user', reason: 'a, b', note: 'say "hi"\nthen go' };
    expect(toCsv([entry])).toBe(`at,sessionId,callId,tool,decision,decidedBy,reason,note\r\n${at},s1,c1,mcp__x__y,deny,user,"a, b","say ""hi""\nthen go"\r\n`);
    const formulas = ['=1+1', '+1', '-1', '@SUM(A1)', '\tx', '\uFF1D1+1'].map((note) => toCsv([{ ...entry, reason: '', note }]).split('\r\n')[1]?.split(',').at(-1));
    expect(formulas).toEqual(["'=1+1", "'+1", "'-1", "'@SUM(A1)", "'\tx", "'\uFF1D1+1"]);
    expect(toCsv([])).toBe('at,sessionId,callId,tool,decision,decidedBy,reason,note\r\n');
  });
});

it('a global block wins in Run everything and records the decision for each Bot', async ({ expect }) => {
  const home = makeHome();
  const { api } = await startInProcess(home);
  const bots = await enlist(api, 'Pip', 'Quill');
  await runEverything(api);
  await setRule(api, 'write_file', 'deny');
  for (const bot of Object.values(bots)) {
    await bot.send(call('write_file', { path: 'blocked.txt', content: 'x' }));
    expect(await bot.results()).toMatchObject([{ status: 'denied' }]);
    expect((await bot.events()).some(event => event.kind === 'tool_started')).toBe(false);
  }
  expect(home.read('blocked.txt')).toBeNull();
  const entries = await history(api);
  expect(entries).toHaveLength(2);
  for (const bot of Object.values(bots)) {
    expect(entries.find(entry => entry.sessionId === bot.id)).toMatchObject({ tool: 'write_file', decision: 'deny', decidedBy: 'rule' });
  }
});
