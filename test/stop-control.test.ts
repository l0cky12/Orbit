import { runEverything } from './helpers.js';
import { describe, it, vi } from 'vitest';
import * as commands from '../src/process.js';
import { gate } from './cast.js';
import { untilAborted } from '../src/abort.js';
import type { ApiClient } from '../src/client.js';
import type { PendingApproval } from '../src/engine.js';
import type { AgentEvent } from '../src/events.js';
import { FakeProvider } from '../src/fake.js';
import type { ModelReply, ModelRequest } from '../src/provider.js';
import { call, everythingServer, makeHome, onFileFinished, processesNaming, sleepers, withLookup, Session, shell, sleepTwice, spawnDaemon, startInProcess, uniqueNap, until, writeLine } from './helpers.js';

class StallingProvider extends FakeProvider {
  stalled = false;
  release = () => {};

  override async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
    if (this.stalled) return super.complete(request, signal);
    this.stalled = true;
    await new Promise<void>((resolve) => {
      this.release = resolve;
    });
    return super.complete(request, new AbortController().signal);
  }
}

const kinds = (events: AgentEvent[]) => events.map((event) => event.kind);
const endings = (events: AgentEvent[]) => events.flatMap((event) => (event.kind === 'turn_ended' ? [event.status] : []));
const commandGone = (nap: string) => until('the command to be gone', async () => (await processesNaming(nap)).length === 0);

function record(api: ApiClient, sessionId: string | null, after = 0): AgentEvent[] {
  const events: AgentEvent[] = [];
  const closed = new AbortController();
  onFileFinished(async () => closed.abort());
  void (async () => {
    for await (const event of api.events(sessionId, after, closed.signal)) events.push(event);
  })().catch(() => {});
  return events;
}

async function startNap(session: Session, turnId?: string): Promise<string> {
  const nap = uniqueNap();
  await session.post([shell(sleepTwice(nap)), shell(writeLine('later.txt', 'later'))].join('\n'), turnId);
  const [pending] = (await session.settled()).approvals;
  await session.decide(pending?.callId ?? '', 'approve');
  await until('the command to start', async () => (await processesNaming(nap)).length > 0);
  return nap;
}

describe.concurrent('stopping a turn', () => {
  it('ends a turn during a model call, and the session answers the next message', async ({ expect }) => {
    const provider = new StallingProvider();
    const { api } = await startInProcess(makeHome(), provider);
    const session = await Session.create(api);
    await session.post('something slow');
    await until('the model call', () => provider.stalled);

    expect(await api.stopTurn(session.id)).toBe('stopped');

    expect(await session.view()).toMatchObject({ status: 'idle', lastTurn: { status: 'cancelled', reason: 'stopped by the user' } });
    expect(kinds(await session.events())).toEqual(['session_created', 'turn_started', 'segment_started', 'turn_ended']);
    expect(await session.send('hello')).toMatchObject({ status: 'idle', lastTurn: { status: 'completed' } });
    expect(await session.reply()).toBe('ok');
  });

  it('tells the model that the user stopped the earlier turn', async ({ expect }) => {
    const provider = new StallingProvider();
    const { api } = await startInProcess(makeHome(), provider);
    const session = await Session.create(api);
    await session.post('something slow');
    await until('the model call', () => provider.stalled);
    await api.stopTurn(session.id);
    await session.send('hello');

    const texts = provider.requests.at(-1)?.messages.flatMap((message) => message.content.map((block) => ('text' in block ? block.text : block.type)));
    expect(texts).toEqual([expect.stringContaining('something slow'), expect.stringContaining('The user stopped this turn'), expect.stringContaining('hello')]);
  });

  it('does not wait for a model call that ignores the stop, and drops its late reply', async ({ expect }) => {
    const provider = new StallingProvider();
    const { api } = await startInProcess(makeHome(), provider);
    const session = await Session.create(api);
    await session.post(call('list_files', {}));
    await until('the model call', () => provider.stalled);

    expect(await api.stopTurn(session.id)).toBe('stopped');
    expect(await session.send('hello')).toMatchObject({ lastTurn: { status: 'completed' } });
    const before = await session.events();
    provider.release();
    await until('the late reply', () => provider.requests.length === 2);

    expect(await session.send('again')).toMatchObject({ lastTurn: { status: 'completed' } });
    const after = await session.events();
    expect(after.slice(0, before.length)).toEqual(before);
    expect(kinds(after.slice(before.length))).toEqual(['turn_started', 'assistant_message', 'turn_ended']);
  });

  it('kills the running command and everything it started, and runs no later call', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    const nap = await startNap(session);
    await until('both children to start', async () => (await sleepers(nap)).length === 2);
    expect(await api.stopTurn(session.id)).toBe('stopped');

    await until('parent and both children to exit', async () => (await processesNaming(nap)).length === 0, withLookup(2_000));
    const events = await session.events();
    expect(events.filter(event => event.kind === 'tool_call')).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ kind: 'turn_ended', status: 'cancelled', reason: 'stopped by the user' });
    expect(await session.results()).toEqual([{ status: 'cancelled', output: expect.stringContaining('may have partly taken effect') }]);
    expect(await session.view()).toMatchObject({ status: 'idle', approvals: [], lastTurn: { status: 'cancelled' } });
    expect(home.read('later.txt')).toBeNull();

    await session.post(shell(writeLine('new.txt', 'new')));
    expect(await session.approveAll()).toMatchObject({ lastTurn: { status: 'completed' } });
    expect(home.read('new.txt')).toBe('new\n');
  });

  it('stops only the session it names', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const [stopped, other] = [await Session.create(api), await Session.create(api)];
    const [stoppedNap, otherNap] = [await startNap(stopped), await startNap(other)];

    await api.stopTurn(stopped.id);
    await commandGone(stoppedNap);

    expect(await processesNaming(otherNap)).not.toEqual([]);
    expect((await other.view()).status).toBe('running');
    await api.stopTurn(other.id);
    await commandGone(otherNap);
  });

  it('runs a message posted while the stopped command is still ending', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    const teardown = gate();
    const release = gate();
    const run = commands.runCommand;
    const spy = vi.spyOn(commands, 'runCommand').mockImplementation(async (command) => {
      if (command.home !== home.path) return run(command);
      try {
        return await run(command);
      } finally {
        teardown.open();
        await release.opened;
      }
    });
    try {
      const nap = await startNap(session);
      const stopping = api.stopTurn(session.id);
      try {
        const deadline = AbortSignal.timeout(10_000);
        await untilAborted(deadline, teardown.opened);
        expect(endings(await session.events())).toEqual(['cancelled']);
        expect(await untilAborted(deadline, session.post('hello'))).toEqual({ result: 'started' });
        expect(endings(await session.events())).toEqual(['cancelled']);
      } finally {
        release.open();
        await stopping;
      }
      expect(await session.settled()).toMatchObject({ lastTurn: { status: 'completed' } });
      expect(endings(await session.events())).toEqual(['cancelled', 'completed']);
      await commandGone(nap);
    } finally {
      release.open();
      spy.mockRestore();
    }
  });

  it('leaves the session alone when there is nothing to stop', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const session = await Session.create(api);
    expect(await api.stopTurn(session.id)).toBe('not_running');
    await session.send('hello');
    const before = await session.events();
    expect(await api.stopTurn(session.id)).toBe('not_running');
    expect(await session.events()).toEqual(before);
  });

  it('does not let a late stop for one turn end the next one', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const session = await Session.create(api);
    await session.post('hello', 'first');
    await session.settled();
    await session.post(call('write_file', { path: 'a.txt', content: 'a' }), 'second');
    await session.settled();

    expect(await api.stopTurn(session.id, 'first')).toBe('not_running');
    expect((await session.view()).status).toBe('waiting_approval');
    expect(await api.stopTurn(session.id, 'second')).toBe('stopped');
    expect((await session.view()).status).toBe('idle');
  });

  it('stops a turn that is waiting for a slow MCP server to list its tools', async ({ expect }) => {
    const silent = { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], timeoutMs: 10_000 };
    const { api } = await startInProcess(makeHome({ mcpServers: { silent } }));
    const session = await Session.create(api);
    await session.post('hello');
    const started = Date.now();
    expect(await api.stopTurn(session.id)).toBe('stopped');
    expect(Date.now() - started).toBeLessThan(5_000);
    expect((await session.view()).status).toBe('idle');
  });

  it('keeps an MCP server usable after a call to it is stopped', async ({ expect }) => {
    const everything = { command: process.execPath, args: [everythingServer], safeTools: ['trigger-long-running-operation', 'echo'] };
    const { api } = await startInProcess(makeHome({ mcpServers: { everything } }));
    const session = await Session.create(api);
    await runEverything(api);
    await session.post(call('mcp__everything__trigger-long-running-operation', { duration: 60, steps: 60 }));
    await until('the call to start', async () => kinds(await session.events()).includes('tool_started'));
    expect(await api.stopTurn(session.id)).toBe('stopped');
    await session.send(call('mcp__everything__echo', { message: 'still here' }));
    expect((await session.results()).at(-1)).toEqual({ status: 'ok', output: 'Echo: still here' });
  });
});

describe.concurrent('stopping while a call waits for approval', () => {
  it('cancels the call everywhere and refuses a late decision', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    const [ofSession, ofAll] = [record(api, session.id), record(api, null)];
    const pending = async () => (await api.call<{ approvals: PendingApproval[] }>('GET', '/v1/approvals')).approvals;
    await session.post(call('write_file', { path: 'a.txt', content: 'a' }));
    const [approval] = (await session.settled()).approvals;
    const callId = approval?.callId ?? '';
    expect(await pending()).toEqual([approval]);

    expect(await api.stopTurn(session.id)).toBe('stopped');

    expect(await pending()).toEqual([]);
    expect(await session.view()).toMatchObject({ status: 'idle', approvals: [] });
    await expect(session.decide(callId, 'approve')).rejects.toThrow('409: the turn was stopped');
    await expect(session.decide('no-such-call', 'approve')).rejects.toThrow('404');
    for (const events of [ofSession, ofAll]) {
      await until('the stop on the stream', () => endings(events).length === 1);
      expect(events.slice(-3)).toMatchObject([
        { kind: 'waiting_approval', callId },
        { kind: 'tool_result', callId, status: 'cancelled', output: expect.stringContaining('Not run') },
        { kind: 'turn_ended', status: 'cancelled' },
      ]);
    }
    expect(await session.send('hello')).toMatchObject({ lastTurn: { status: 'completed' } });
    expect(home.read('a.txt')).toBeNull();
  });

  it('records one outcome when an approval and a stop arrive together', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const session = await Session.create(api);
    await session.post(shell(sleepTwice(uniqueNap())));
    const [approval] = (await session.settled()).approvals;
    const [, stopped] = await Promise.allSettled([session.decide(approval?.callId ?? '', 'approve'), api.stopTurn(session.id)]);
    expect(stopped).toEqual({ status: 'fulfilled', value: 'stopped' });
    expect((await session.results()).map((result) => result.status)).toEqual(['cancelled']);
    expect(endings(await session.events())).toEqual(['cancelled']);
  });
});

describe.concurrent('a stopped turn and the event log', () => {
  it('stays stopped after a restart', async ({ expect }) => {
    const home = makeHome();
    const first = await startInProcess(home);
    const session = await Session.create(first.api);
    await startNap(session, 'the-turn');
    await first.api.stopTurn(session.id);
    const events = await session.events();
    await first.daemon.stop();

    const second = await startInProcess(home);
    const again = new Session(second.api, session.id);
    expect(await again.events()).toEqual(events);
    expect(await again.view()).toMatchObject({ status: 'idle', lastTurn: { turnId: 'the-turn', status: 'cancelled' } });
    expect(await again.post('the same message', 'the-turn')).toEqual({ result: 'duplicate' });
    expect(await again.send('hello')).toMatchObject({ lastTurn: { status: 'completed' } });
  });

  it.for([
    { when: 'after', ending: 'cancelled', results: ['cancelled'] },
    { when: 'before', ending: undefined, results: ['interrupted'] },
  ])('survives a crash right $when the stop is committed', async ({ when, ending, results }, { expect }) => {
    const home = makeHome();
    const crashing = await spawnDaemon(home, { entry: 'test/crash-on-stop.mjs', env: { CRASH_WHEN: when } });
    const session = await Session.create(crashing.api);
    const nap = await startNap(session);
    await expect(crashing.api.stopTurn(session.id)).rejects.toThrow();
    await crashing.exited;

    const { api } = await spawnDaemon(home);
    await commandGone(nap);
    const again = new Session(api, session.id);
    await again.settled();
    expect((await again.results()).map((result) => result.status)).toEqual(results);
    expect(endings(await again.events())[0]).toBe(ending);
    expect((await again.view()).status).toBe(ending ? 'idle' : 'waiting_approval');
    if (!ending) expect(await api.stopTurn(session.id)).toBe('stopped');
    expect(await again.send('hello')).toMatchObject({ lastTurn: { status: 'completed' } });
  });
});

describe.concurrent('the stop and event API', () => {
  it('checks the token, the session, and the body', async ({ expect }) => {
    const { daemon, api } = await startInProcess(makeHome());
    const session = await Session.create(api);
    const stop = (id: string, body?: string, token = daemon.token) =>
      fetch(`${daemon.url}/v1/sessions/${id}/stop`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body }) });

    expect((await stop(session.id, undefined, 'wrong')).status).toBe(401);
    expect((await stop('no-such-session')).status).toBe(404);
    expect((await stop(session.id, '{"turn":"x"}')).status).toBe(400);
    const idle = await stop(session.id);
    expect([idle.status, await idle.json()]).toEqual([200, { result: 'not_running' }]);
  });

  it('resumes a stream between the events of a stop without a gap or a repeat', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const session = await Session.create(api);
    await session.post(call('write_file', { path: 'a.txt', content: 'a' }));
    await session.settled();
    await api.stopTurn(session.id);
    const events = await session.events();
    const cancelled = events.findIndex((event) => event.kind === 'tool_result');

    for (const sessionId of [session.id, null]) {
      const resumed = record(api, sessionId, events[cancelled]?.seq);
      await until('the rest of the stream', () => resumed.length > 0);
      expect(resumed).toEqual(events.slice(cancelled + 1));
    }
  });

  it('streams a scheduled session from its start to its stop', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const events = record(api, null);
    const job = await api.call<{ id: string }>('POST', '/v1/cron', { expression: '* * * * * *', prompt: call('write_file', { path: 'a.txt', content: 'a' }) });
    const waiting = await until('the scheduled call', () => events.find((event) => event.kind === 'waiting_approval'));
    await api.stopTurn(waiting.sessionId);
    await until('the stop on the stream', () => endings(events).length === 1);

    const ofRun = events.filter((event) => event.sessionId === waiting.sessionId);
    expect(kinds(ofRun)).toEqual(['session_created', 'turn_started', 'segment_started', 'review_started', 'assistant_message', 'tool_call', 'waiting_approval', 'tool_result', 'turn_ended']);
    expect(ofRun[0]).toMatchObject({ origin: { kind: 'cron', jobId: job.id } });
  });
});
