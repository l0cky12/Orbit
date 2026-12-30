import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, vi, type TestContext } from 'vitest';
import { Engine } from '../src/engine.js';
import { FakeProvider } from '../src/fake.js';
import { isToolUse, RequestRejected, type ModelReply, type ModelRequest } from '../src/provider.js';
import { shortTranscript } from '../src/session.js';
import { appendLine, call, everythingServer, expectPrivateFile, makeHome, mcpArgs, mcpProcesses, processesNaming, runCli, Session, shell, sleepTwice, spawnDaemon, startInProcess, touch, uniqueNap, until, writeLine } from './helpers.js';

const everything = { command: process.execPath, args: mcpArgs(everythingServer), safeTools: ['echo'] };
const SILENT_SERVER = `
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params } = JSON.parse(line);
    const result = { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'silent', version: '1' } };
    if (method === 'initialize') console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
    if (method === 'tools/list') require('node:fs').writeFileSync('asked', '');
  });
`;
const ENDLESS_SERVER = `
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params } = JSON.parse(line);
    const result = method === 'initialize'
      ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'endless', version: '1' } }
      : { tools: [], nextCursor: 'again' };
    if (id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
  });
`;
const COUNT_SERVER = `
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params } = JSON.parse(line);
    const inputSchema = { type: 'object' };
    const outputSchema = { type: 'object', properties: { count: { type: 'integer' } }, required: ['count'] };
    const report = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: { at: { type: 'string', format: 'date-time' }, pair: { type: 'array', prefixItems: [{ type: 'string' }, { type: 'integer' }], items: false } },
    };
    const last = [
      { name: 'count', inputSchema, outputSchema },
      { name: 'report', inputSchema, outputSchema: report },
      { name: 'unusable', inputSchema, outputSchema: { type: 'object', properties: { phone: { type: 'string', pattern: '^[0-9]{3}\\\\-[0-9]{4}$' } } } },
      { name: 'async', inputSchema, outputSchema: { ...outputSchema, $async: true } },
    ];
    const results = {
      initialize: () => ({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'count', version: '1' } }),
      'tools/list': () => (params?.cursor ? { tools: last } : { tools: [{ name: 'other', inputSchema, outputSchema: { type: 'object' } }], nextCursor: 'two' }),
      'tools/call': () => ({ content: [{ type: 'text', text: 'counted' }], ...params.arguments }),
    };
    if (id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id, result: results[method]() }));
  });
`;

function watchWarnings(onTestFinished: TestContext['onTestFinished']) {
  const warnings: string[] = [];
  const recordWarning = (warning: Error) => warnings.push(warning.name);
  process.on('warning', recordWarning);
  onTestFinished(() => { process.off('warning', recordWarning); });
  return warnings;
}

describe.concurrent('daemon', () => {
  it('lets only one daemon use a home', async ({ expect }) => {
    const home = makeHome();
    const first = await spawnDaemon(home);
    await expect(spawnDaemon(home)).rejects.toThrow('another daemon is already running');
    await first.kill();
    await spawnDaemon(home);
  });

  it('can start again after a failed start in the same process', async ({ expect }) => {
    const { daemon } = await startInProcess(makeHome());
    const home = makeHome({ port: Number(new URL(daemon.url).port) });
    for (let attempt = 1; attempt <= 3; attempt++) {
      await expect(startInProcess(home)).rejects.toThrow('EADDRINUSE');
      expect(existsSync(join(home.path, 'slack.sqlite-wal')), 'attempt ' + attempt).toBe(false);
    }
    await daemon.stop();
    const { api } = await startInProcess(home);
    expect((await (await Session.create(api)).send('hello')).lastTurn).toMatchObject({ status: 'completed' });
  });

  it('keeps its files private and refuses a readable secrets file', async ({ expect }) => {
    const home = makeHome();
    const { daemon } = await startInProcess(home);
    for (const name of ['token', 'agentd.sqlite', 'endpoint.json']) expectPrivateFile(join(home.path, name));
    await daemon.stop();
    const secrets = join(home.path, 'secrets.json');
    if (process.platform === 'win32') {
      execFileSync('icacls.exe', [secrets, '/grant', '*S-1-1-0:R']);
      await expect(startInProcess(home)).rejects.toThrow('open to other users');
    } else {
      chmodSync(secrets, 0o644);
      await expect(startInProcess(home)).rejects.toThrow('is readable by other users');
    }
  });

  it('starts a turn once when a client repeats its request', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const session = await Session.create(api);
    const answers = await Promise.all([1, 2, 3].map(() => session.post(call('write_file', { path: 'once', content: 'ok' }), 'same-turn')));
    expect(answers.map((answer) => answer.result).sort()).toEqual(['duplicate', 'duplicate', 'started']);
    await session.settled();
    await expect(session.post('another')).rejects.toThrow('409');
  });

  it('ends a turn that never stops calling tools', async ({ expect }) => {
    const { api } = await startInProcess(makeHome({ maxModelCallsPerTurn: 3 }));
    const session = await Session.create(api);
    const view = await session.send(Array.from({ length: 10 }, () => call('list_files', {})).join('\n'));
    expect(view.lastTurn).toMatchObject({ status: 'failed', reason: 'stopped after 3 model calls' });
    expect(await session.results()).toHaveLength(3);
  });

  it('ends the turn when the model call fails, and the next turn works', async ({ expect }) => {
    class Flaky extends FakeProvider {
      override complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
        if (JSON.stringify(request.messages.at(-1)?.content.at(-1)).includes('fail now')) throw new Error('overloaded');
        return super.complete(request, signal);
      }
    }
    const { api } = await startInProcess(makeHome(), new Flaky());
    const session = await Session.create(api);
    expect((await session.send('fail now')).lastTurn).toMatchObject({ status: 'failed', reason: 'model call failed: overloaded' });
    expect((await session.send('hello')).lastTurn).toMatchObject({ status: 'completed' });
  });

  it('summarizes a long conversation and drops the old messages from later requests', async ({ expect }) => {
    const provider = new FakeProvider();
    const { api } = await startInProcess(makeHome({ compactAtTokens: 1_500 }), provider);
    const session = await Session.create(api);
    await session.send(`the launch code word is heron ${'filler '.repeat(1_500)}END-OF-FIRST`);
    await session.send('recall heron');
    expect(await session.reply()).toContain('the launch code word is heron');
    const segments = (await session.events()).filter((event) => event.kind === 'segment_started');
    expect(segments).toHaveLength(2);
    expect(provider.requests.filter((request) => !request.allowTools)).toHaveLength(1);
    const last = JSON.stringify(provider.requests.at(-1));
    expect(last).toContain('Summary of the conversation so far');
    expect(last).not.toContain('END-OF-FIRST');
  });

  it('recovers a conversation that has grown too large for the model', async ({ expect }) => {
    class Small extends FakeProvider {
      override complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
        if (JSON.stringify(request.messages).length > 20_000) return Promise.reject(new RequestRejected('prompt is too long'));
        return super.complete(request, signal);
      }
    }
    const home = makeHome({ compactAtTokens: 10_000 });
    const provider = new Small();
    const { api } = await startInProcess(home, provider);
    const session = await Session.create(api);
    await session.send('the launch code word is heron');
    const failed = await session.send('large '.repeat(5_000));
    expect(failed.lastTurn).toMatchObject({ status: 'failed', reason: 'model call failed: prompt is too long' });
    const next = await session.send('recall heron');
    expect(next.lastTurn).toMatchObject({ status: 'completed', reason: '' });
    expect(await session.reply()).toContain('the launch code word is heron');
  });

  it('recovers with default settings when the model accepts far less than the summary threshold', async ({ expect }) => {
    class Tiny extends FakeProvider {
      override complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
        if (Buffer.byteLength(JSON.stringify(request.messages)) > 16_000) return Promise.reject(new RequestRejected('prompt is too long'));
        return super.complete(request, signal);
      }
    }
    const { api } = await startInProcess(makeHome(), new Tiny());
    const session = await Session.create(api);
    expect((await session.send('the launch code word is heron')).lastTurn).toMatchObject({ status: 'completed' });
    expect((await session.send('large '.repeat(7_000))).lastTurn).toMatchObject({ status: 'failed' });
    expect((await session.send('recall heron')).lastTurn).toMatchObject({ status: 'completed' });
    expect(await session.reply()).toContain('the launch code word is heron');
  });

  it('keeps a shortened transcript within its limit', ({ expect }) => {
    const messages = Array.from({ length: 500 }, (_, index) => ({ role: 'user' as const, content: [{ type: 'text' as const, text: `entry ${index} ${'\u20ac'.repeat(index)}` }] }));
    for (const limit of [1, 20, 89, 2_343, 9_375, 150_000]) expect(Buffer.byteLength(shortTranscript(messages, limit))).toBeLessThanOrEqual(limit);
    const shown = shortTranscript(messages, 9_375);
    expect(shown).toContain('entry 0 ');
    expect(shown).toContain('entry 499 ');
    expect(shown).not.toContain('entry 100 ');
  });

  it('runs every call when the model repeats a call ID in a session', async ({ expect }) => {
    class SameId extends FakeProvider {
      override async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
        const reply = await super.complete(request, signal);
        return { ...reply, content: [...reply.content, ...reply.content.filter(isToolUse)].map((block) => (isToolUse(block) ? { ...block, id: 'toolu_same' } : block)) };
      }
    }
    const home = makeHome();
    const provider = new SameId();
    const { api } = await startInProcess(home, provider);
    const session = await Session.create(api);
    for (let turn = 0; turn < 2; turn++) {
      await session.post(shell(appendLine('runs', 'ran')));
      expect((await session.approveAll()).lastTurn).toMatchObject({ status: 'completed' });
    }
    expect(home.read('runs')).toBe('ran\n'.repeat(4));
    const messages = provider.requests.at(-1)?.messages ?? [];
    const called = messages.flatMap(({ role, content }) => (role === 'assistant' ? content.filter(isToolUse).map((block) => block.id) : []));
    const answered = messages.flatMap(({ role, content }) => (role === 'user' ? content.flatMap((block) => (block.type === 'tool_result' ? [block.tool_use_id] : [])) : []));
    expect(called[0]).toBe('toolu_same');
    expect(new Set(called).size).toBe(4);
    expect(answered).toEqual(called);
  });

  it('gives new sessions what earlier sessions saved', async ({ expect }) => {
    const { api } = await startInProcess(makeHome({ memoryTokenBudget: 20 }));
    const [first, open] = [await Session.create(api), await Session.create(api)];
    await open.send('hello');
    await first.post([call('remember', { fact: 'the dentist is on Friday' }), call('remember', { fact: 'x'.repeat(200) })].join('\n'));
    await first.approveAll();
    expect((await first.results())[1]).toMatchObject({ status: 'error', output: expect.stringContaining('memory is full') });
    for (const session of [open, await Session.create(api)]) {
      await session.send('recall dentist');
      expect(await session.reply()).toBe('- the dentist is on Friday');
    }
  });

  it('checks session existence before validating event cursors without rebuilding the view', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const session = await Session.create(api);
    const path = '/v1/sessions/' + session.id;
    const { lastSeq } = await session.view();
    const view = vi.spyOn(Engine.prototype, 'view');
    try {
      await expect(api.call('GET', '/v1/sessions/missing/events?after=bad')).rejects.toThrow('404: there is no such session');
      await expect(api.events('missing', -1).next()).rejects.toThrow('404: there is no such session');
      await expect(api.call('GET', path + '/events?after=bad')).rejects.toThrow('400:');
      await expect(api.events(session.id, -1).next()).rejects.toThrow('400:');
      await expect(api.call('GET', path + '/events?after=' + lastSeq)).resolves.toEqual({ events: [] });
      const stream = api.events(session.id, 0, AbortSignal.timeout(5000));
      try {
        expect((await stream.next()).value).toMatchObject({ seq: lastSeq, sessionId: session.id });
      } finally {
        await stream.return(undefined);
      }
      expect(view).not.toHaveBeenCalledWith(session.id);
    } finally {
      view.mockRestore();
    }
  });

  it('redacts newly configured secrets in both event pages and resumed streams', async ({ expect }) => {
    const home = makeHome();
    const first = await startInProcess(home);
    const session = await Session.create(first.api);
    const { lastSeq } = await session.view();
    const secret = 'example-secret-for-replay';
    await session.send(secret);
    await first.daemon.stop();
    writeFileSync(join(home.path, 'secrets.json'), JSON.stringify({ DEMO: secret }));

    const { api } = await startInProcess(home);
    const page = await api.call<{ events: unknown[] }>('GET', `/v1/sessions/${session.id}/events?after=${lastSeq}`);
    expect(JSON.stringify(page.events)).toContain('[redacted:DEMO]');
    expect(JSON.stringify(page.events)).not.toContain(secret);
    const replay = [];
    for await (const event of api.events(session.id, lastSeq, AbortSignal.timeout(5000))) {
      replay.push(event);
      if (replay.length === page.events.length) break;
    }
    expect(replay).toEqual(page.events);
  });

  it.sequential('resumes a stream from the last event a client saw', async ({ expect, onTestFinished }) => {
    const warnings = watchWarnings(onTestFinished);
    const { api } = await startInProcess(makeHome());
    const session = await Session.create(api);
    const stop = new AbortController();
    const live: number[] = [];
    const following = (async () => {
      for await (const event of api.events(session.id, 0, stop.signal)) live.push(event.seq);
    })().catch(() => {});
    const stopFollowing = async () => {
      stop.abort();
      await following;
    };
    onTestFinished(stopFollowing);
    await session.send(Array.from({ length: 30 }, () => call('list_files', {})).join('\n'));
    const all = (await session.events()).map((event) => event.seq);
    await until('the stream to catch up', () => live.length >= all.length);
    expect(live).toEqual(all);
    const late: number[] = [];
    for await (const event of api.events(session.id, all[50] ?? 0, stop.signal)) {
      late.push(event.seq);
      if (event.seq === all.at(-1)) break;
    }
    expect(late).toEqual(all.slice(51));
    await stopFollowing();
    expect(warnings).not.toContain('MaxListenersExceededWarning');
  });
});

it('works without run_command when the sandbox cannot start', async ({ expect }) => {
  const home = makeHome();
  const first = await spawnDaemon(home);
  const session = await Session.create(first.api);
  await session.send(call('run_command', touch('ran')));
  await first.kill();

  const { api, log } = await spawnDaemon(home, { env: { PATH: '/nonexistent' } });
  await until('the warning', () => log.join('\n').includes(`run_command is off, because ${process.platform === 'win32' ? 'the Windows sandbox' : 'bubblewrap (bwrap)'} cannot start`));
  const resumed = new Session(api, session.id);
  expect(await resumed.decideNext('approve')).toMatchObject({ status: 'idle', lastTurn: { status: 'completed' } });
  expect(await resumed.send([call('run_command', touch('ran')), call('list_files', { path: '.' })].join('\n'))).toMatchObject({ status: 'idle', approvals: [] });
  const [approved, asked, listed] = await resumed.results();
  expect(approved).toEqual({ status: 'error', output: expect.stringContaining('there is no tool named run_command') });
  expect(asked).toEqual({ status: 'error', output: expect.stringContaining('there is no tool named run_command') });
  expect(listed?.status).toBe('ok');
  const segments = (await resumed.events()).filter((event) => event.kind === 'segment_started');
  expect(segments.map((segment) => segment.tools.some((tool) => tool.name === 'run_command'))).toEqual([true, false]);
  expect(segments[1]?.summary).not.toBeNull();
  expect(home.read('ran')).toBeNull();
});

describe.concurrent('MCP servers', () => {
  it('starts a new server after the old one dies', async ({ expect }) => {
    const home = makeHome({ mcpServers: { everything } });
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    await session.send(call('mcp__everything__echo', { message: 'one' }));
    await session.approveAll();
    const [pid] = mcpProcesses(home);
    process.kill(Number(pid), 'SIGKILL');
    const echoed = await until('the server to answer again', async () => {
      await session.send(call('mcp__everything__echo', { message: 'two' }));
      await session.approveAll();
      const last = (await session.results()).at(-1);
      if (last?.status === 'ok') return last;
      expect(last?.output).toBe('MCP error -32000: Connection closed');
      return false;
    });
    expect(echoed.output).toBe('Echo: two');
    expect(mcpProcesses(home)).not.toContain(pid);
  });

  it.sequential('works without a server that does not start, and leaves no process behind', async ({ expect, onTestFinished }) => {
    const warnings = watchWarnings(onTestFinished);
    const provider = new FakeProvider();
    const endless = { command: process.execPath, args: mcpArgs('-e', ENDLESS_SERVER) };
    const mute = { command: process.execPath, args: mcpArgs('-e', 'setTimeout(() => {}, 300000)'), timeoutMs: 500 };
    const home = makeHome({ mcpServers: { missing: { command: 'no-such-program' }, mute, endless, everything } });
    const { api } = await startInProcess(home, provider);
    const session = await Session.create(api);
    expect((await session.send('hello')).lastTurn).toMatchObject({ status: 'completed' });
    const names = provider.requests[0]?.tools.map((tool) => tool.name) ?? [];
    expect(names).toContain('mcp__everything__echo');
    expect(names.some((name) => name.startsWith('mcp__mute') || name.startsWith('mcp__missing'))).toBe(false);
    await until('the mute server to be gone', () => mcpProcesses(home).length === 2, 5_000);
    expect(warnings).not.toContain('MaxListenersExceededWarning');
  });
});

it('checks an MCP result against the output schema, also after a restart', async ({ expect }) => {
  const home = makeHome({ mcpServers: { stub: { command: process.execPath, args: ['-e', COUNT_SERVER] } } });
  const before = await startInProcess(home);
  const { id } = await Session.create(before.api);
  const replies = [{ structuredContent: { count: 'three' } }, {}, { structuredContent: { count: 3 } }, { isError: true }];
  await new Session(before.api, id).send(replies.map((reply) => call('mcp__stub__count', reply)).join('\n'));
  await before.daemon.stop();
  const { api } = await startInProcess(home);
  const session = new Session(api, id);
  await session.approveAll();
  const mismatch = { status: 'error', output: expect.stringMatching(/^The tool ran, but its result does not match its output schema: .+\ncounted$/) };
  expect(await session.results()).toEqual([mismatch, mismatch, { status: 'ok', output: 'counted' }, { status: 'error', output: 'counted' }]);
});

it('accepts MCP results that follow the 2020-12 schema rules', async ({ expect }) => {
  const home = makeHome({ mcpServers: { stub: { command: process.execPath, args: ['-e', COUNT_SERVER] } } });
  const { api } = await startInProcess(home);
  const session = await Session.create(api);
  const calls: [string, unknown][] = [
    ['report', { at: '2026-01-02T03:04:05', pair: ['a', 1] }],
    ['report', { pair: ['a', 'b'] }],
    ['report', { pair: ['a', 1, 2] }],
    ['unusable', { phone: 'none' }],
    ['async', { count: 1 }],
    ['async', { count: 'one' }],
  ];
  await session.send(calls.map(([tool, structuredContent]) => call(`mcp__stub__${tool}`, { structuredContent })).join('\n'));
  await session.approveAll();
  expect((await session.results()).map((result) => result.status)).toEqual(['ok', 'error', 'error', 'ok', 'ok', 'error']);
});

it('stops at once while an MCP server keeps it waiting for a tool list', async ({ expect }) => {
  const home = makeHome({ mcpServers: { silent: { command: process.execPath, args: mcpArgs('-e', SILENT_SERVER), timeoutMs: 60_000 } } });
  const { daemon, api } = await startInProcess(home);
  const session = await Session.create(api);
  await session.post('hello');
  await until('the server to be asked for its tools', () => home.read('../mcp/asked') !== null);
  const started = Date.now();
  await daemon.stop();
  expect(Date.now() - started).toBeLessThan(10_000);
  expect(mcpProcesses(home)).toEqual([]);
});

it('kills a running command when it stops', async ({ expect }) => {
  const home = makeHome();
  const { daemon, api } = await startInProcess(home);
  const session = await Session.create(api);
  const nap = uniqueNap();
  await session.post(shell(sleepTwice(nap, writeLine('started'))));
  const [pending] = (await session.settled()).approvals;
  await session.decide(pending?.callId ?? '', 'approve');
  await until('the command to start', () => home.read('started') !== null);
  expect(await processesNaming(nap)).not.toEqual([]);
  const started = Date.now();
  await daemon.stop();
  expect(Date.now() - started).toBeLessThan(10_000);
  expect(await processesNaming(nap)).toEqual([]);
});

it('shows characters that could disguise a line as escapes', async ({ expect }) => {
  const home = makeHome();
  await startInProcess(home);
  const id = (await runCli(home, 'new')).stdout.trim();
  const tricks = '\u001b[2K \u009b2K \u202e \u2028 \r end';
  const { stdout } = await runCli(home, 'send', id, call('write_file', { path: 'a.txt', content: tricks.replace('\u2028', '') }));
  expect(stdout).toContain('[needs approval]');
  writeFileSync(home.file('b.txt'), tricks);
  const reply = (await runCli(home, 'send', (await runCli(home, 'new')).stdout.trim(), call('read_file', { path: 'b.txt' }))).stdout;
  expect(reply).toContain('\\u001b[2K \\u009b2K \\u202e \\u2028 \\u000d end');
  for (const text of [stdout, reply]) expect(text).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028-\u202e]/);
});

it('says so when a call was already decided', async ({ expect }) => {
  const home = makeHome();
  await startInProcess(home);
  const id = (await runCli(home, 'new')).stdout.trim();
  const sent = await runCli(home, 'send', id, call('write_file', { path: 'a.txt', content: 'a' }));
  const callId = /agentctl approve \S+ (\S+)/.exec(sent.stdout)?.[1] ?? '';
  expect((await runCli(home, 'approve', id, callId)).stdout).toContain('[turn completed]');
  const again = await runCli(home, 'approve', id, callId);
  expect(again).toMatchObject({ code: 0, stdout: expect.stringContaining(`[already approved] ${callId}`) });
});

it('follows a turn to its next stop when calls are approved out of order', async ({ expect }) => {
  class TwoCalls extends FakeProvider {
    override async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
      const reply = await super.complete(request, signal);
      if (request.messages.length > 1) return reply;
      const use = (id: string) => ({ type: 'tool_use' as const, id, name: 'write_file', input: { path: `${id}.txt`, content: id } });
      return { ...reply, stopReason: 'tool_use', content: [use('first'), use('second')] };
    }
  }
  const home = makeHome();
  await startInProcess(home, new TwoCalls());
  const id = (await runCli(home, 'new')).stdout.trim();
  expect((await runCli(home, 'send', id, 'go')).stdout).toContain(`agentctl approve ${id} second`);
  expect((await runCli(home, 'approve', id, 'second')).code).toBe(0);
  expect(home.read('second.txt')).toBeNull();
  expect((await runCli(home, 'approve', id, 'first')).stdout).toContain('[turn completed]');
  expect([home.read('first.txt'), home.read('second.txt')]).toEqual(['first', 'second']);
});

it('still reports a command whose processes it may not signal', async ({ expect }) => {
  const home = makeHome();
  const { api } = await startInProcess(home);
  const session = await Session.create(api);
  await session.send(shell({ sh: 'echo done', js: "console.log('done');" }));
  const spy = vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
  });
  await session.decideNext('approve').finally(() => spy.mockRestore());
  expect(await session.results()).toMatchObject([{ status: 'ok' }]);
});
