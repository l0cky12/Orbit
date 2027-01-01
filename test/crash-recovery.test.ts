import { defaults } from '../src/permissions.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, type TestContext } from 'vitest';
import { openDatabase } from '../src/db.js';
import { EventLog, type AgentEvent, type EventBody } from '../src/events.js';
import { Secrets } from '../src/secrets.js';
import { appendLine, call, DaemonExit, makeHome, mcpArgs, mcpProcesses, processesNaming, Session, shell, sleepTwice, spawnDaemon, uniqueNap, until, withLookup, type DaemonProcess, type Home } from './helpers.js';

const APPENDS_IN_ONE_TURN = 23;
const windows = process.platform === 'win32';
const PROMPT = [
  shell(appendLine('effects.log', 'effect')),
  call('read_file', { path: 'effects.log' }),
  call('remember', { fact: 'the user likes green tea' }),
  shell(appendLine('second.log', 'second')),
].join('\n');

type Crash = { at: number; when: 'before' | 'after'; everyLife?: boolean };

const killedByCrash = (home: Home, { child }: Pick<DaemonProcess, 'child'>) => windows
  ? child.exitCode === 1 && existsSync(join(home.path, `killed-${child.pid}`))
  : child.signalCode === 'SIGKILL';

async function finishDespiteCrashes(home: Home, crash: Crash): Promise<{ lives: number; events: AgentEvent[]; memories: number }> {
  const crashing = () => spawnDaemon(home, { entry: 'test/crashing-daemon.mjs', env: { CRASH_AT: String(crash.at), CRASH_WHEN: crash.when } });
  const wasKilled = (daemon: Pick<DaemonProcess, 'child'>) => killedByCrash(home, daemon);
  let lives = 1;
  let daemon: DaemonProcess = await crashing();
  let sessionId: string | null = null;
  for (let attempt = 0; attempt < 400; attempt++) {
    if (wasKilled(daemon)) {
      lives++;
      const next = await (crash.everyLife ? crashing() : spawnDaemon(home)).catch((error: unknown) => {
        if (crash.everyLife && error instanceof DaemonExit && wasKilled(error)) return null;
        throw error;
      });
      if (!next) continue;
      daemon = next;
    }
    try {
      const session: Session = sessionId === null ? await Session.create(daemon.api) : new Session(daemon.api, sessionId);
      sessionId = session.id;
      await session.post(PROMPT, 'the-only-turn').catch((error: unknown) => {
        if (!String(error).includes('409')) throw error;
      });
      const view = await session.settled();
      if (view.lastTurn) {
        const { memories } = await daemon.api.call<{ memories: unknown[] }>('GET', '/v1/memories');
        const events = await session.events();
        await daemon.kill();
        return { lives, events, memories: memories.length };
      }
      const pending = view.approvals[0];
      if (pending) await session.decide(pending.callId, 'approve');
    } catch (error) {
      await Promise.race([daemon.exited, new Promise((resolve) => setTimeout(resolve, 2_000))]);
      if (!wasKilled(daemon)) throw error;
    }
  }
  throw new Error('the turn never finished');
}

const linesIn = (home: Home, file: string) => (home.read(file) ?? '').split('\n').filter(Boolean).length;

function checkedResults(events: AgentEvent[], expect: TestContext['expect']) {
  const calls = events.filter((event) => event.kind === 'tool_call').map(({ callId }) => callId);
  const results = events.filter((event) => event.kind === 'tool_result');
  expect(calls).toHaveLength(4);
  expect(new Set(calls).size).toBe(4);
  expect(results.map(({ callId }) => callId)).toEqual(calls);
  return results;
}

describe.concurrent('a turn with four tool calls, killed at any event', () => {
  const points = Array.from({ length: APPENDS_IN_ONE_TURN }, (_, index) => index + 1).flatMap((at) => [
    { at, when: 'before' as const },
    { at, when: 'after' as const },
  ]);

  it.for(points)('finishes with no repeated side effect when killed $when append $at', async (crash, { expect }) => {
    const home = makeHome();
    const { lives, events, memories } = await finishDespiteCrashes(home, crash);
    expect(lives).toBe(2);
    expect(events.filter((event) => event.kind === 'turn_started')).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ kind: 'turn_ended', status: 'completed' });
    const crashedAt = JSON.parse(readFileSync(join(home.path, 'crash.json'), 'utf8')) as EventBody[];
    const running = crashedAt.flatMap((body) => (body.kind === (crash.when === 'after' ? 'tool_started' : 'tool_result') ? [body.callId] : []));
    const results = checkedResults(events, expect);
    const effects = [linesIn(home, 'effects.log'), null, memories, linesIn(home, 'second.log')];
    for (const [index, { callId, status }] of results.entries()) {
      const effect = effects[index];
      if (effect === null) expect(status).toBe(linesIn(home, 'effects.log') > 0 ? 'ok' : 'error');
      else if (running.includes(callId)) {
        expect(status).toBe('interrupted');
        expect(effect).toBeLessThanOrEqual(1);
      } else expect([status, effect]).toEqual(['ok', 1]);
    }
  });

  it('has no more appends than the cases above cover', async ({ expect }) => {
    const { lives, events } = await finishDespiteCrashes(makeHome(), { at: APPENDS_IN_ONE_TURN + 1, when: 'before' });
    expect(lives).toBe(1);
    expect(checkedResults(events, expect).map(({ status }) => status)).toEqual(['ok', 'ok', 'ok', 'ok']);
  });

  it('still finishes when every daemon dies at its second append', async ({ expect }) => {
    const home = makeHome();
    const { lives, events } = await finishDespiteCrashes(home, { at: 2, when: 'after', everyLife: true });
    expect(lives).toBeGreaterThan(5);
    checkedResults(events, expect);
    expect(events.at(-1)).toMatchObject({ kind: 'turn_ended', status: 'completed' });
    expect(linesIn(home, 'effects.log')).toBeLessThanOrEqual(1);
    expect(linesIn(home, 'second.log')).toBeLessThanOrEqual(1);
  });
});

describe.concurrent('a daemon killed from outside', () => {
  it('takes a running command down with it, and does not run it again', async ({ expect }) => {
    const home = makeHome();
    const first = await spawnDaemon(home);
    const session = await Session.create(first.api);
    const nap = uniqueNap();
    await session.send(shell({ ...sleepTwice(nap, appendLine('effects.log', 'started')), sh: `echo started >> effects.log; setsid sleep ${nap} & sleep ${nap}` }));
    const pending = (await session.view()).approvals[0];
    await session.decide(pending?.callId ?? '', 'approve');
    await until('the command to start', () => home.read('effects.log'));
    expect(await processesNaming(nap)).not.toEqual([]);
    await first.kill();
    await until('the command to be gone', async () => (await processesNaming(nap)).length === 0, withLookup(3_000));

    const second = await spawnDaemon(home);
    const resumed = new Session(second.api, session.id);
    expect(await resumed.settled()).toMatchObject({ status: 'idle', lastTurn: { status: 'completed' } });
    expect(await resumed.results()).toEqual([{ status: 'interrupted', output: expect.stringContaining('It was not run again') }]);
    expect(linesIn(home, 'effects.log')).toBe(1);
  });

  it('leaves no stubborn MCP server running by the next startup', async ({ expect, onTestFinished }) => {
    const stubborn = { command: process.execPath, args: mcpArgs('-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1_000)"), timeoutMs: 60_000 };
    const home = makeHome({ mcpServers: { stubborn } });
    const first = await spawnDaemon(home);
    await (await Session.create(first.api)).post('hello');
    const left = await until('the server to start', () => mcpProcesses(home)[0]);
    onTestFinished(async () => {
      if (!mcpProcesses(home).includes(left)) return;
      try {
        process.kill(left, 'SIGKILL');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
      await until('the leftover server to exit', () => !mcpProcesses(home).includes(left));
    });
    await first.kill();
    if (windows) await until('the server to exit with the daemon', () => !mcpProcesses(home).includes(left));
    expect(mcpProcesses(home)).toEqual(windows ? [] : [left]);

    const second = await spawnDaemon(home);
    expect(second.log.some((line) => line.includes('killed processes left by an earlier run'))).toBe(!windows);
    expect(mcpProcesses(home)).not.toContain(left);
  });

  it('keeps waiting for an approval it was waiting for, and runs the call once', async ({ expect }) => {
    const home = makeHome();
    const first = await spawnDaemon(home);
    const session = await Session.create(first.api);
    const before = await session.send(shell(appendLine('effects.log', 'effect')));
    await first.kill();

    const second = await spawnDaemon(home);
    const resumed = new Session(second.api, session.id);
    expect(await resumed.view()).toEqual(before);
    expect(existsSync(home.file('effects.log'))).toBe(false);
    expect(await resumed.decideNext('approve')).toMatchObject({ status: 'idle', lastTurn: { status: 'completed' } });
    await second.kill();

    const third = await spawnDaemon(home);
    expect(await new Session(third.api, session.id).results()).toEqual([{ status: 'ok', output: expect.stringContaining('exit code 0') }]);
    expect(linesIn(home, 'effects.log')).toBe(1);
  });
});

it('finishes the startup denial sweep after a crash between approvals', async ({ expect }) => {
  const home = makeHome();
  const rulesPath = join(home.path, 'tool-rules.json');
  writeFileSync(join(home.path, 'permissions.json'), JSON.stringify({ ...defaults, askFirst: ['Ask before reading input.txt'] }));
  const first = await spawnDaemon(home);
  const completed = await Session.create(first.api);
  expect(await completed.send('hello')).toMatchObject({ status: 'idle', lastTurn: { status: 'completed' } });
  const completedEvents = await completed.events();
  const pending = await Session.create(first.api);
  writeFileSync(home.file('input.txt'), 'hello');
  const waiting = await pending.send(call('read_file', { path: 'input.txt' }));
  expect(waiting.status).toBe('waiting_approval');

  const denied = await Promise.all(['a.txt', 'b.txt'].map(async (path) => {
    const session = await Session.create(first.api);
    const view = await session.send(call('write_file', { path, content: 'unexpected write' }));
    expect(view).toMatchObject({ status: 'waiting_approval', approvals: [{ tool: 'write_file' }] });
    return { id: session.id, path, callId: view.approvals[0]?.callId, cursor: view.lastSeq };
  }));
  await first.kill('SIGTERM');
  writeFileSync(rulesPath, JSON.stringify({ rules: { read_file: 'ask', write_file: 'deny' } }));

  const crashed = await spawnDaemon(home, {
    entry: 'test/crashing-daemon.mjs',
    env: { CRASH_AT: '2', CRASH_WHEN: 'before', CRASH_BEFORE_RESUME_YIELDS: '1' },
  }).then(() => null, (error: unknown) => error);
  expect(crashed).toBeInstanceOf(DaemonExit);
  expect(killedByCrash(home, crashed as DaemonExit)).toBe(true);
  const attempted = JSON.parse(readFileSync(join(home.path, 'crash.json'), 'utf8')) as EventBody[];
  expect(attempted).toEqual([expect.objectContaining({ kind: 'tool_result', status: 'denied' })]);

  const db = openDatabase(join(home.path, 'agentd.sqlite'));
  try {
    const log = new EventLog(db, new Secrets({}));
    const written = log.readAll(Math.max(...denied.map(({ cursor }) => cursor)), 2);
    expect(written).toEqual([expect.objectContaining({ kind: 'tool_result', status: 'denied' })]);
    expect([...written, ...attempted].flatMap((event) => event.kind === 'tool_result' ? [event.callId] : []).sort())
      .toEqual(denied.map(({ callId }) => callId).sort());
  } finally {
    db.close();
  }

  const recovered = await spawnDaemon(home);
  const recoveredEvents = await Promise.all(denied.map(async ({ id, path, callId, cursor }) => {
    const session = new Session(recovered.api, id);
    expect(await session.settled()).toMatchObject({ status: 'idle', approvals: [], lastTurn: { status: 'completed' } });
    const events = await session.events();
    expect(events.filter(({ seq }) => seq > cursor)).toMatchObject([
      { kind: 'tool_result', callId, status: 'denied' },
      { kind: 'assistant_message' },
      { kind: 'turn_ended', status: 'completed' },
    ]);
    expect(home.read(path)).toBeNull();
    return events;
  }));
  expect(await recovered.api.call('GET', '/v1/approvals')).toEqual({ approvals: waiting.approvals });
  await recovered.kill('SIGTERM');

  const restarted = await spawnDaemon(home);
  expect(await Promise.all(denied.map(({ id }) => new Session(restarted.api, id).events()))).toEqual(recoveredEvents);
  expect(await new Session(restarted.api, completed.id).events()).toEqual(completedEvents);
  const stillWaiting = new Session(restarted.api, pending.id);
  expect(await stillWaiting.view()).toEqual(waiting);
  expect(await stillWaiting.decideNext('approve')).toMatchObject({ status: 'idle', lastTurn: { status: 'completed' } });
  expect(await stillWaiting.results()).toEqual([{ status: 'ok', output: 'hello' }]);
});
