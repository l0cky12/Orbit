import { randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import type { SessionView } from '../src/engine.js';
import type { AgentEvent } from '../src/events.js';
import { buildConversation } from '../src/session.js';
import { enlist, gate, turnsOf, turnWith } from './cast.js';
import { call, makeHome, mcpProcesses, root, Session, spawnDaemon, startInProcess, until } from './helpers.js';
import { callPart, delta, failing, sse, startServer, type Responder } from './model-server.js';

const ready = sse(delta({ content: 'Ready.' }, 'stop'), '[DONE]');
const ask = sse(delta({ content: 'ask' }, 'stop'), '[DONE]');
const info = failing(200, { capabilities: ['completion'] });
const ollama = (baseURL: string, model = 'local-model') => ({ kind: 'ollama', baseURL, model });
const offline = { voiceCall: 'offline' };
const standard = { voiceCall: 'standard' };
const preflight = '/v1/voice/preflight';
const wire = (body: Record<string, unknown>) => body.messages as { role: string; content: string }[];

describe('offline voice calls', () => {
  it('shortens repeated clocks without losing a day change, time zone or interruption', ({ expect }) => {
    const day = 'Current time: Tue Dec 29 2026';
    const tomorrow = 'Current time: Wed Dec 30 2026';
    const contexts = [
      `${day} 23:59:45 GMT-0600`, `${day} 23:59:55 GMT-0600`, `${tomorrow} 00:00:01 GMT-0600`,
      `${tomorrow} 01:00:05 GMT-0500`, `${tomorrow} 01:00:12 GMT-0500\n\nThe user interrupted your last answer.`,
    ];
    const turns = contexts.map((context, seq): AgentEvent => ({
      kind: 'turn_started', sessionId: 'call', seq: seq + 1, at: '', turnId: String(seq), voiceCall: 'offline', context, text: 'Go on.',
    }));
    const segment: AgentEvent = { kind: 'segment_started', sessionId: 'call', seq: 0, at: '', system: '', tools: [], offline: true, summary: null };
    const full = (context: string) => ({ type: 'text', text: `<context>\n${context}\n</context>\n\nGo on.` });
    expect(buildConversation([segment, ...turns]).messages[0]?.content).toEqual(contexts.map((context, i) => i === 1 ? { type: 'text', text: '[23:59:55] Go on.' } : full(context)));
    expect(buildConversation([{ ...segment, summary: { text: 'Earlier', through: 1 } }, ...turns]).messages[0]?.content[1]).toEqual(full(contexts[1]!));
  });

  it('preflights the selected model and keeps the Bot and chat across call and regular turns', async ({ expect }) => {
    const local = await startServer(info, ready, info, ready, info, ready, ready);
    const cloud = await startServer(ready);
    const push = await startServer(failing(200, {}));
    const selection = { provider: 'ollama', model: 'chosen:8b' };
    const home = makeHome({
      provider: { kind: 'openai', model: 'default', baseURL: cloud.url },
      providers: [ollama(local.url.replace('127.0.0.1', 'localhost'))],
      mcpServers: { notes: { command: process.execPath, args: [join(root, 'test/mock-stdio-mcp.mjs')] } },
    }, { OPENAI_API_KEY: 'test-default-key' });
    const { api } = await startInProcess(home);
    expect(await api.call('POST', preflight, { ...offline, selection })).toEqual({ ok: true });
    expect(await api.call('GET', '/v1/sessions')).toEqual({ sessions: [] });
    const { id } = await api.call<SessionView>('POST', '/v1/sessions', { selection });
    const session = new Session(api, id);
    const path = `/v1/sessions/${id}/messages`;
    const persona = { id: 'chief', instructions: 'You are Chief, a travel planner.' };
    const first = { ...offline, turnId: 'first', text: 'First call message', persona };
    const notifications = `/v1/notifications/devices/${randomUUID()}`;
    await api.call('PUT', notifications, { showPreview: true });
    await api.call('PUT', `/v1/notifications/devices/${randomUUID()}`, { webhook: `${push.url}/skydocked-0123456789abcdef`, showPreview: true });

    await api.call('POST', path, first);
    expect((await session.settled()).lastTurn).toMatchObject({ turnId: 'first', status: 'completed' });
    expect(await api.call('POST', path, { ...first, ...standard })).toEqual({ result: 'duplicate' });
    await api.call('POST', path, { ...offline, text: 'Second call message' });
    expect((await session.settled()).lastTurn?.status).toBe('completed');
    expect(await api.call('POST', `${notifications}/collect`, {})).toEqual({ waiting: [] });
    expect(push.received).toEqual([]);
    expect(mcpProcesses(home)).toEqual([]);
    await session.send('Regular message');
    expect(await api.call('POST', `${notifications}/collect`, {})).toMatchObject({ waiting: [{ message: { kind: 'reply', body: 'Ready.' } }] });
    const pushed = await until('regular reply to reach the push server', () => push.received.length > 0 && push.received);
    expect(pushed.map(({ body }) => body.message)).toEqual(['Ready.']);

    expect(cloud.received).toEqual([]);
    expect(local.received.map(({ url, body }) => [url, body.model])).toEqual([
      ['/api/show', 'chosen:8b'], ['/v1/chat/completions', 'chosen:8b:local'],
      ['/api/show', 'chosen:8b'], ['/v1/chat/completions', 'chosen:8b:local'],
      ['/api/show', 'chosen:8b'], ['/v1/chat/completions', 'chosen:8b:local'],
      ['/v1/chat/completions', 'chosen:8b'],
    ]);
    const [probe, firstCall, secondCall, regular] = local.received.filter(({ url }) => url === '/v1/chat/completions').map(({ body }) => body);
    if (!probe) throw new Error('missing readiness check');
    const prefix = wire(probe)[0]?.content ?? '';
    expect(prefix).toContain('one or two short sentences');
    expect(prefix).toContain('Never ask for secrets');
    expect(JSON.stringify(probe)).not.toMatch(/Chief|First call message/);
    if (!firstCall || !secondCall || !regular) throw new Error('missing chat requests');
    for (const call of [firstCall, secondCall]) {
      expect(call).not.toHaveProperty('tools');
      expect(wire(call)[0]?.content.startsWith(prefix)).toBe(true);
      expect(wire(call)[0]?.content).toContain('one or two short sentences');
      expect(wire(call)[0]?.content).toContain('Tools are unavailable');
      expect(wire(call)[0]?.content).toContain('Never ask for secrets');
      expect(wire(call)[0]?.content).not.toMatch(/skill_load|vault_list/);
      expect(wire(call)[0]?.content).toContain(persona.instructions);
    }
    expect(wire(secondCall).map(({ content }) => content).join('\n')).toContain('First call message');
    expect(regular.tools).toEqual(expect.arrayContaining([expect.objectContaining({ function: expect.objectContaining({ name: 'mcp__notes__read_note' }) })]));
    expect(wire(regular)[0]?.content).toContain(persona.instructions);
    expect(wire(regular)[0]?.content).toContain('skill_load');
    expect(JSON.stringify(regular)).not.toContain('one or two short sentences');
    expect((await session.events()).filter(({ kind }) => kind === 'turn_started')).toMatchObject([
      { text: 'First call message', voiceCall: 'offline', persona },
      { text: 'Second call message', voiceCall: 'offline' },
      { text: 'Regular message' },
    ]);
    expect(JSON.stringify(await session.events())).not.toContain('one or two short sentences');
  });

  it('switches to the short prompt when a call starts in a chat with typed messages', async ({ expect }) => {
    const local = await startServer(ready, info, ready, info, ready, ready);
    const { api } = await startInProcess(makeHome({ provider: ollama(local.url) }));
    const { id } = await api.call<SessionView>('POST', '/v1/sessions', { selection: { provider: 'ollama', model: 'chosen:8b' } });
    const session = new Session(api, id);
    await session.send('Typed before the call');
    for (const text of ['First call message', 'Second call message']) {
      await api.call('POST', `/v1/sessions/${id}/messages`, { ...offline, text });
      expect((await session.settled()).lastTurn?.status).toBe('completed');
    }
    await session.send('Typed after the call');
    const [before, firstCall, secondCall, after] = local.received.filter(({ url }) => url === '/v1/chat/completions').map(({ body }) => body);
    if (!before || !firstCall || !secondCall || !after) throw new Error('missing chat requests');
    for (const typed of [before, after]) expect(wire(typed)[0]?.content).toContain('skill_load');
    for (const spoken of [firstCall, secondCall]) {
      expect(wire(spoken)[0]?.content).toContain('Tools are unavailable');
      expect(wire(spoken)[0]?.content).not.toContain('skill_load');
      expect(JSON.stringify(wire(spoken))).toContain('Typed before the call');
    }
    expect((await session.events()).filter(({ kind }) => kind === 'segment_started')).toHaveLength(3);
  });

  it.for([
    { config: { kind: 'openai', model: 'm' }, error: 'choose Ollama' },
    { config: { kind: 'claude-cli' }, error: 'choose Ollama' },
    { config: { kind: 'openai-compatible', model: 'm' }, error: 'choose Ollama' },
    { config: ollama('https://localhost.example.invalid/v1'), error: 'loopback address' },
    { config: ollama('http://127.0.0.1:9/api'), error: 'ending in /v1' },
    { config: ollama('http://127.0.0.1:9/v1', 'gpt-oss:120b-cloud'), error: 'runs in the cloud' },
    { config: ollama('http://127.0.0.1:9/v1', 'gpt-oss:cloud'), error: 'runs in the cloud' },
  ])('rejects incompatible $config', async ({ config, error }, { expect }) => {
    const target = await startServer(ready);
    const provider = config.kind === 'openai' || config.kind === 'openai-compatible' ? { ...config, baseURL: target.url } : config;
    const { api } = await startInProcess(makeHome({ provider }, { OPENAI_API_KEY: 'test-default-key' }));
    const problem = new RegExp(error, 'i');
    await expect(api.call('POST', preflight, offline)).rejects.toThrow(problem);
    await expect(api.call('POST', '/v1/voice/cleanup', { ...offline, transcript: 'private dictation' })).rejects.toThrow(problem);
    const session = await Session.create(api);
    await api.call('POST', `/v1/sessions/${session.id}/messages`, { ...offline, text: 'private chat' });
    expect((await session.settled()).lastTurn).toMatchObject({ status: 'failed', reason: expect.stringMatching(problem) });
    expect(target.received).toEqual([]);
  });

  it.for([
    { remote_host: 'https://example.invalid', remote_model: 'cloud-m' },
    { remote_model: 'cloud-m' },
    { remote_host: 'https://example.invalid' },
  ])('rejects a cloud alias at execution even after successful preflight', async (remote, { expect }) => {
    const cloudInfo = failing(200, { capabilities: ['completion'], ...remote });
    const local = await startServer(info, ready, cloudInfo, cloudInfo);
    const { api } = await startInProcess(makeHome({ provider: ollama(local.url) }));
    expect(await api.call('POST', preflight, offline)).toEqual({ ok: true });
    const session = await Session.create(api);
    await api.call('POST', `/v1/sessions/${session.id}/messages`, { ...offline, text: 'private chat' });
    expect((await session.settled()).lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('runs in the cloud') });
    await expect(api.call('POST', '/v1/voice/cleanup', { ...offline, transcript: 'private dictation' })).rejects.toThrow('runs in the cloud');
    expect(local.received.map(({ url }) => url)).toEqual(['/api/show', '/v1/chat/completions', '/api/show', '/api/show']);
    expect(JSON.stringify(local.received)).not.toContain('private');
  });

  it('rejects redirects from the real chat and metadata endpoints and bypasses environment proxies', async ({ expect }) => {
    const trap = await startServer(ready);
    const redirected = failing(307, '', { location: `${trap.url}/redirected` });
    const local = await startServer(info, redirected, redirected, info, redirected);
    const home = makeHome({ provider: ollama(local.url) });
    const proxy = `http://${trap.host}`;
    const { api } = await spawnDaemon(home, { env: { NODE_USE_ENV_PROXY: '1', http_proxy: proxy, https_proxy: proxy, no_proxy: '', NO_PROXY: '' } });
    await expect(api.call('POST', preflight, offline)).rejects.toThrow('redirected');
    await expect(api.call('POST', '/v1/voice/cleanup', { ...offline, transcript: 'private dictation' })).rejects.toThrow('redirected');
    const session = await Session.create(api);
    await api.call('POST', `/v1/sessions/${session.id}/messages`, { ...offline, text: 'private chat' });
    expect((await session.settled()).lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('redirected') });
    expect(local.received.map(({ url }) => url)).toEqual(['/api/show', '/v1/chat/completions', '/api/show', '/api/show', '/v1/chat/completions']);
    expect(trap.received).toEqual([]);
    expect(trap.lists).toEqual([]);
  });

  it('keeps cleanup on the local route and reports an unavailable model without falling back', async ({ expect }) => {
    const stopped = failing(503, { error: 'model is unavailable' });
    const local = await startServer(info, ready, info, stopped);
    const { api } = await startInProcess(makeHome({ provider: ollama(local.url) }));
    expect(await api.call('POST', '/v1/voice/cleanup', { ...offline, transcript: 'clean this' })).toEqual({ text: 'Ready.' });
    const session = await Session.create(api);
    await api.call('POST', `/v1/sessions/${session.id}/messages`, { ...offline, text: 'try again' });
    expect((await session.settled()).lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('model is unavailable') });
    expect(local.received.map(({ body }) => body.model)).toEqual(['local-model', 'local-model:local', 'local-model', 'local-model:local']);
  });

  it('fails a call cleanly when the local route sends an invalid HTTP response', async ({ expect }) => {
    const invalid = failing(600, {});
    const upgrading = failing(101, '', { connection: 'upgrade', upgrade: 'websocket' });
    const local = await startServer(info, invalid, info, upgrading);
    const { api } = await startInProcess(makeHome({ provider: ollama(local.url) }));
    await expect(api.call('POST', preflight, offline)).rejects.toThrow('invalid HTTP response');
    const session = await Session.create(api);
    await api.call('POST', `/v1/sessions/${session.id}/messages`, { ...offline, text: 'Continue the call' });
    expect((await session.settled()).lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('invalid HTTP response') });
  });

  it('holds a queued Bot turn until the user explicitly returns to a standard turn', async ({ expect }) => {
    const waiting = gate();
    const local = await startServer(info, (reply) => { void waiting.opened.then(() => ready(reply)); });
    const home = makeHome({ providers: [ollama(local.url)] });
    const { api } = await startInProcess(home);
    const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
    if (!Pip || !Quill) throw new Error('missing Bots');
    await api.call('POST', `/v1/sessions/${Quill.id}/messages`, {
      ...offline, selection: { provider: 'ollama' }, text: 'Private call message',
    });
    try {
      await Pip.send(call('send_to_agent', { to: 'Quill', message: 'urgent message', priority: true }));
      expect(await Pip.results()).toMatchObject([{ status: 'ok' }]);
    } finally {
      waiting.open();
    }
    expect((await Quill.settled()).lastTurn?.status).toBe('completed');
    expect((await turnsOf(Quill)).map(({ text }) => text)).toEqual(['Private call message']);

    await Quill.post('Resume chat');
    await turnWith(Quill, 'urgent message');
    expect((await turnsOf(Quill)).map(({ text }) => text)).toEqual(['Private call message', 'Resume chat', 'urgent message']);
  });

  it('revalidates the persisted offline mode when a turn resumes after a daemon crash', async ({ expect }) => {
    const local = await startServer(info, ready);
    const cloud = await startServer(ready);
    const home = makeHome({ provider: ollama(local.url) }, { OPENAI_API_KEY: 'test-openai-key' });
    const first = await spawnDaemon(home, { entry: 'test/crashing-daemon.mjs', env: { CRASH_AT: '3', CRASH_WHEN: 'after' } });
    const { id } = await Session.create(first.api);
    await first.api.call('POST', `/v1/sessions/${id}/messages`, { ...offline, text: 'private chat' }).catch(() => {});
    await first.exited;
    if (process.platform === 'win32') {
      expect(first.child.exitCode).toBe(1);
      expect(existsSync(join(home.path, `killed-${first.child.pid}`))).toBe(true);
    } else {
      expect(first.child.signalCode).toBe('SIGKILL');
    }
    expect(local.received).toEqual([]);

    writeFileSync(join(home.path, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'openai', model: 'm', baseURL: cloud.url } }));
    const second = await spawnDaemon(home);
    const resumed = new Session(second.api, id);
    expect(await resumed.settled()).toMatchObject({ lastTurn: { status: 'failed', reason: expect.stringContaining('Choose Ollama') } });
    expect(cloud.received).toEqual([]);
    expect((await resumed.events()).filter(({ kind }) => kind === 'turn_started')).toMatchObject([{ voiceCall: 'offline', text: 'private chat' }]);
  });

  it('compacts using the selected local model without offering tools or applying spoken style to the summary', async ({ expect }) => {
    const local = await startServer(ready, info, sse(delta({ content: 'The prior turn was about travel.' }, 'stop')), info, ready);
    const { api } = await startInProcess(makeHome({ provider: ollama(local.url), compactAtTokens: 1 }));
    const session = await Session.create(api);
    const path = `/v1/sessions/${session.id}/messages`;
    await api.call('POST', path, { text: 'Travel plans', selection: { provider: 'ollama' } });
    expect((await session.settled()).lastTurn?.status).toBe('completed');
    await api.call('POST', path, { ...offline, text: 'Continue', selection: { provider: 'ollama', model: 'another-model' } });
    expect((await session.settled()).lastTurn?.status).toBe('completed');
    const chats = local.received.filter(({ url }) => url === '/v1/chat/completions').map(({ body }) => body);
    const [, summary, answer] = chats;
    expect(chats.map(({ model }) => model)).toEqual(['local-model', 'another-model:local', 'another-model:local']);
    expect(summary).not.toHaveProperty('tools');
    expect(JSON.stringify(summary)).toContain('Summarize this conversation');
    expect(JSON.stringify(summary)).not.toContain('one or two short sentences');
    expect(answer).not.toHaveProperty('tools');
    expect(JSON.stringify(answer)).toContain('The prior turn was about travel.');
    expect(JSON.stringify(answer)).toContain('one or two short sentences');
  });

  it.for(['auto-review', 'ask'])('blocks unsolicited offline tools and keeps standard approvals even on the same chat with %s', async (rule, { expect }) => {
    const write = callPart(0, 'write', 'write_file', '{"path":"result.txt","content":"approved"}');
    const remember = callPart(1, 'memory', 'memory_write', '{"fact":"Store a flight plan."}');
    const network = callPart(2, 'network', 'run_command_with_network', '{"program":"echo","args":["offline"]}');
    const toolReply = (...calls: unknown[]): Responder => sse(...calls, delta({}, 'tool_calls'), '[DONE]');
    const responses = [ask, ready];
    const local = await startServer(info, toolReply(write, remember, network), info, ready, toolReply(write), ...responses);
    const home = makeHome({ provider: ollama(local.url) });
    const rules = rule === 'ask' ? { memory_write: 'allow', write_file: 'ask' } : { memory_write: 'allow' };
    writeFileSync(join(home.path, 'tool-rules.json'), JSON.stringify({ rules }));
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    const path = `/v1/sessions/${session.id}/messages`;
    await api.call('POST', path, { ...offline, text: 'Try these tools' });
    expect(await session.settled()).toMatchObject({ lastTurn: { status: 'completed' }, approvals: [] });
    expect(home.read('result.txt')).toBeNull();
    expect(await api.call('GET', '/v1/memories')).toEqual({ memories: [] });
    expect(await session.results()).toEqual(Array.from({ length: 3 }, () => ({ status: 'denied', output: 'Not run: tools are unavailable in offline calls.' })));

    expect(await api.call('POST', preflight, standard)).toEqual({ ok: true });
    await api.call('POST', path, { ...standard, selection: { provider: 'ollama' }, text: 'Ask first' });
    expect(await session.settled()).toMatchObject({ status: 'waiting_approval', approvals: [{ tool: 'write_file' }] });
    expect(home.read('result.txt')).toBeNull();
    expect((await session.decideNext('approve')).lastTurn?.status).toBe('completed');
    expect(home.read('result.txt')).toBe('approved');
    const chats = local.received.filter(({ url }) => url === '/v1/chat/completions').map(({ body }) => body);
    for (const body of [chats[2], chats.at(-1)]) {
      expect(wire(body ?? {})[0]?.content).toContain('one or two short sentences');
      expect(Array.isArray(body?.tools)).toBe(true);
    }
    const reviews = chats.map((body) => wire(body)[0]?.content.startsWith('Review one Skydocked action.'));
    expect(chats.map(({ model }) => model)).toEqual(['local-model:local', 'local-model:local', 'local-model', 'local-model', 'local-model']);
    expect(reviews).toEqual([false, false, false, true, false]);
    const review = chats[3];
    expect(review).not.toHaveProperty('tools');
    expect(JSON.parse(wire(review ?? {})[1]?.content ?? 'null')).toMatchObject({ messages: ['Try these tools', 'Ask first'], action: { name: 'write_file', input: { path: 'result.txt', content: 'approved' } } });
  });
});
