import { channel } from 'node:diagnostics_channel';
import { writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { it, vi } from 'vitest';
import { ApiClient } from '../src/client.js';
import type { AgentEvent } from '../src/events.js';
import { FakeProvider } from '../src/fake.js';
import type { ModelRequest } from '../src/provider.js';
import { call, finished, makeHome, onFileFinished, runCli, Session, startCli, startInProcess, until, type Home } from './helpers.js';

class MixedTools extends FakeProvider {
  override async complete(request: ModelRequest, signal: AbortSignal) {
    const reply = await super.complete(request, signal);
    if (!request.allowTools) return reply;
    if (request.messages.length > 1) return { ...reply, content: [{ type: 'text' as const, text: 'done' }] };
    const read = { type: 'tool_use' as const, id: 'read', name: 'read_file', input: { path: 'input.txt' } };
    const write = (id: string) => ({ type: 'tool_use' as const, id, name: 'write_file', input: { path: id + '.txt', content: id } });
    return { ...reply, stopReason: 'tool_use' as const, content: [read, write('first'), write('second')] };
  }
}

async function mixedSession() {
  const home = makeHome();
  const { api } = await startInProcess(home, new MixedTools());
  writeFileSync(home.file('input.txt'), 'input');
  return { home, session: await Session.create(api) };
}

const firstNotice = (id: string) => [
  '> go',
  '[call read] read_file {"path":"input.txt"}',
  '[call first] write_file {"path":"first.txt","content":"first"}',
  `[needs approval] writes a file. I could not verify this action. Run: agentctl approve ${id} first\n`,
].join('\n');

const waitingOutput = (id: string) => firstNotice(id) + [
  '[call second] write_file {"path":"second.txt","content":"second"}',
  `[needs approval] writes a file. I could not verify this action. Run: agentctl approve ${id} second`,
  '[ok] input',
  '',
].join('\n');

it('prints the last safe result before waiting, then follows decisions to the next stop', async ({ expect }) => {
  const { home, session } = await mixedSession();
  const { id } = session;
  expect(await runCli(home, 'send', id, 'go')).toEqual({ code: 0, stderr: '', stdout: waitingOutput(id) });
  expect(await session.view()).toMatchObject({ status: 'waiting_approval', approvals: [{ callId: 'first' }, { callId: 'second' }] });

  expect(await runCli(home, 'deny', id, 'first')).toEqual({
    code: 0, stderr: '', stdout: '[denied] first\n[denied] The user denied this call.\n',
  });
  expect(await session.view()).toMatchObject({ status: 'waiting_approval', approvals: [{ callId: 'second' }] });
  expect(await runCli(home, 'approve', id, 'second')).toEqual({
    code: 0, stderr: '', stdout: '[approved] second\n[ok] wrote 6 bytes to second.txt\ndone\n[turn completed]\n',
  });
  expect([home.read('first.txt'), home.read('second.txt')]).toEqual([null, 'second']);
});

function streamOf(id: string, onOpen: (response: ServerResponse) => void) {
  const requests = channel('http.server.request.start');
  const observe = (message: unknown) => {
    const { request, response } = message as { request: IncomingMessage; response: ServerResponse };
    if (request.url !== `/v1/sessions/${id}/stream`) return;
    requests.unsubscribe(observe);
    onOpen(response);
  };
  requests.subscribe(observe);
  onFileFinished(async () => void requests.unsubscribe(observe));
}

function followSend(home: Home, id: string, prompt: string) {
  const child = startCli(home, ['send', id, prompt]);
  let stdout = '';
  child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
  onFileFinished(async () => void child.kill());
  return { result: finished(child), output: () => stdout };
}

it('replays approval notices after another client has decided those calls', async ({ expect }) => {
  const { home, session } = await mixedSession();
  let stream: ServerResponse | undefined;
  streamOf(session.id, (response) => {
    response.cork();
    stream = response;
  });
  const { result } = followSend(home, session.id, 'go');
  const response = await until('the CLI stream to open', () => stream);
  const requests = channel('http.server.request.start');
  let reads = 0;
  const countRead = (message: unknown) => {
    const { request } = message as { request: IncomingMessage };
    if (request.method === 'GET' && request.url?.split('?')[0] === `/v1/sessions/${session.id}`) reads++;
  };
  try {
    expect((await session.settled()).status).toBe('waiting_approval');
    expect(await session.decide('second', 'deny')).toEqual({ result: 'decided' });
    expect(await session.decide('first', 'approve')).toEqual({ result: 'decided' });
    expect((await session.settled()).lastTurn?.status).toBe('completed');
    requests.subscribe(countRead);
  } finally {
    response.uncork();
  }
  expect(await result.finally(() => requests.unsubscribe(countRead))).toEqual({
    code: 0, stderr: '', stdout: waitingOutput(session.id) +
      '[denied] second\n[approved] first\n[ok] wrote 5 bytes to first.txt\n[denied] The user denied this call.\ndone\n[turn completed]\n',
  });
  expect(reads).toBeLessThanOrEqual(2);
  expect([home.read('first.txt'), home.read('second.txt')]).toEqual(['first', null]);
});

function pauseAfterEvents(id: string, ...kinds: AgentEvent['kind'][]) {
  let paused: ServerResponse | undefined;
  streamOf(id, (response) => {
    const write = response.write.bind(response);
    const mockedWrite = vi.spyOn(response, 'write').mockImplementation((...args) => {
      const ready = write(...args);
      const [chunk] = args;
      const frame = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      if (!frame.includes(`\nevent: ${kinds[0]}\n`)) return ready;
      kinds.shift();
      paused = response;
      // The daemon waits for drain before sending the next frame.
      return false;
    });
    response.once('close', () => mockedWrite.mockRestore());
  });
  return {
    resume() {
      if (!paused) throw new Error('the stream has not reached the expected event');
      const response = paused;
      paused = undefined;
      response.emit('drain');
    },
    disconnect() {
      if (!paused?.socket) throw new Error('the paused stream socket is unavailable');
      paused.socket.resetAndDestroy();
    },
  };
}

it.for(['deny', 'stop'] as const)('follows a second client that chooses to %s during replay', async (action, { expect }) => {
  const { home, session } = await mixedSession();
  const { id } = session;
  const { resume } = pauseAfterEvents(id, 'waiting_approval', 'approval_decided');
  const { result, output } = followSend(home, id, 'go');
  await until('the first printed approval notice', () => output() === firstNotice(id));
  expect(await session.settled()).toMatchObject({
    status: 'waiting_approval', approvals: [{ callId: 'first' }, { callId: 'second' }],
  });
  expect(await session.decide('first', 'approve')).toEqual({ result: 'decided' });
  expect(await session.settled()).toMatchObject({ status: 'waiting_approval', approvals: [{ callId: 'second' }] });
  resume();

  const approved = waitingOutput(id) + '[approved] first\n';
  await until('the printed decision for the first call', () => output() === approved);
  const denied = '[denied] second\n[denied] The user denied this call.\ndone\n[turn completed]\n';
  const cancelled = '[cancelled] Not run: the user stopped the turn first.\n[turn cancelled] stopped by the user\n';
  if (action === 'deny') {
    expect(await runCli(home, 'deny', id, 'second')).toEqual({ code: 0, stderr: '', stdout: denied });
  } else {
    expect(await ApiClient.local(home.path).stopTurn(id)).toBe('stopped');
  }
  resume();
  expect(await result).toEqual({
    code: action === 'deny' ? 0 : 1, stderr: '', stdout: approved + '[ok] wrote 5 bytes to first.txt\n' + (action === 'deny' ? denied : cancelled),
  });
  expect(await session.view()).toMatchObject({
    status: 'idle', approvals: [], lastTurn: { status: action === 'deny' ? 'completed' : 'cancelled' },
  });
  expect([home.read('first.txt'), home.read('second.txt')]).toEqual(['first', null]);
});

class PausedModel extends FakeProvider {
  release = () => {};
  readonly #reply = new Promise<void>((resolve) => { this.release = resolve; });

  override async complete(request: ModelRequest, signal: AbortSignal) {
    await this.#reply;
    return super.complete(request, signal);
  }
}

it('reports a dropped stream and lets a fresh connection replay the turn without resending', async ({ expect }) => {
  const home = makeHome();
  const model = new PausedModel();
  const { api } = await startInProcess(home, model);
  const session = await Session.create(api);
  let stream: ServerResponse | undefined;
  streamOf(session.id, (response) => { stream = response; });
  const { result, output } = followSend(home, session.id, 'hello');
  try {
    await until('the CLI to print the prompt', () => output().startsWith('> hello\n'));
    const socket = await until('the CLI stream socket', () => stream?.socket);
    socket.resetAndDestroy();
    expect(await result).toEqual({ code: 1, stdout: '> hello\n', stderr: expect.stringMatching(/^agentctl: .*\n$/) });
  } finally {
    model.release();
  }
  const persisted = await session.settled();
  expect(persisted.lastTurn?.status).toBe('completed');
  const events = await session.events();
  const started = events.find((event) => event.kind === 'turn_started');
  expect(started?.text).toBe('hello');
  const replay: AgentEvent[] = [];
  for await (const event of api.events(session.id, started?.seq, AbortSignal.timeout(5000))) {
    replay.push(event);
    if (event.kind === 'turn_ended') break;
  }
  expect(replay).toEqual(events.filter(({ seq }) => seq > (started?.seq ?? 0)));
  expect(events.filter(({ kind }) => kind === 'turn_started')).toHaveLength(1);
});

it('recovers a dropped approval replay from the last printed notice without resending', async ({ expect }) => {
  const { home, session } = await mixedSession();
  const { id } = session;
  const { disconnect } = pauseAfterEvents(id, 'waiting_approval');
  const { result, output } = followSend(home, id, 'go');
  await until('the first printed approval notice', () => output() === firstNotice(id));
  expect(await session.decide('first', 'approve')).toEqual({ result: 'decided' });
  expect(await session.settled()).toMatchObject({ status: 'waiting_approval', approvals: [{ callId: 'second' }] });
  disconnect();
  expect(await result).toEqual({ code: 1, stdout: firstNotice(id), stderr: expect.stringMatching(/^agentctl: .*\n$/) });

  const anchor = (await session.events()).find((event) => event.kind === 'waiting_approval' && event.callId === 'first');
  if (!anchor) throw new Error('the last printed approval notice was not persisted');
  const api = ApiClient.local(home.path);
  const reconnected = new Session(api, id);
  const replay: AgentEvent[] = [];
  for await (const event of api.events(id, anchor.seq, AbortSignal.timeout(5000))) {
    replay.push(event);
    if (event.kind === 'approval_decided' && event.callId === 'first') {
      expect(await reconnected.decide('second', 'deny')).toEqual({ result: 'decided' });
    }
    if (event.kind === 'turn_ended') break;
  }
  const events = await session.events();
  expect(replay).toEqual(events.filter(({ seq }) => seq > anchor.seq));
  expect(replay.at(-1)).toMatchObject({ kind: 'turn_ended', status: 'completed' });
  expect(events.filter(({ kind }) => kind === 'turn_started')).toHaveLength(1);
  expect([home.read('first.txt'), home.read('second.txt')]).toEqual(['first', null]);
});

it('exits when another client stops the turn', async ({ expect }) => {
  const home = makeHome();
  const model = new PausedModel();
  const { api } = await startInProcess(home, model);
  const session = await Session.create(api);
  const { result, output } = followSend(home, session.id, 'hello');
  try {
    await until('the CLI to print the prompt', () => output() === '> hello\n');
    expect(await api.stopTurn(session.id)).toBe('stopped');
    expect(await result).toEqual({ code: 1, stdout: '> hello\n[turn cancelled] stopped by the user\n', stderr: '' });
    expect((await session.view()).lastTurn?.status).toBe('cancelled');
  } finally {
    model.release();
  }
});

it('prints the tool result and exits nonzero when the turn fails', async ({ expect }) => {
  const home = makeHome({ maxModelCallsPerTurn: 1 });
  const { api } = await startInProcess(home);
  const session = await Session.create(api);
  writeFileSync(home.file('input.txt'), 'input');
  const prompt = call('read_file', { path: 'input.txt' });
  const result = await runCli(home, 'send', session.id, prompt);
  expect(result).toEqual({
    code: 1,
    stderr: '',
    stdout: expect.stringMatching(/^> call read_file \{"path":"input.txt"\}\n\[call \S+\] read_file \{"path":"input.txt"\}\n\[ok\] input\n\[turn failed\] stopped after 1 model calls\n$/),
  });
});
