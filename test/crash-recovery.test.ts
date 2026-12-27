import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import type { AgentEvent, EventBody } from '../src/events.js';
import { call, DaemonExit, makeHome, mcpArgs, mcpProcesses, onFileFinished, processesNaming, Session, shell, spawnDaemon, uniqueNap, until, type DaemonProcess, type Home } from './helpers.js';

const APPENDS_IN_ONE_TURN = 19;
const windows = process.platform === 'win32';
const effect = (path: string, text: string) => windows ? call('write_file', { path, content: text + '\n' }) : shell(`echo ${text} >> ${path}`);
const PROMPT = [
  effect('effects.log', 'effect'),
  call('read_file', { path: 'effects.log' }),
  call('remember', { fact: 'the user likes green tea' }),
  effect('second.log', 'second'),
].join('\n');

type Crash = { at: number; when: 'before' | 'after'; everyLife?: boolean };

async function finishDespiteCrashes(home: Home, crash: Crash): Promise<{ lives: number; events: AgentEvent[]; memories: number }> {
  const crashing = () => spawnDaemon(home, { entry: 'test/crashing-daemon.mjs', env: { CRASH_AT: String(crash.at), CRASH_WHEN: crash.when } });
  const resume = () => spawnDaemon(home, windows ? { entry: 'test/crashing-daemon.mjs' } : {});
  const wasKilled = ({ child }: Pick<DaemonProcess, 'child'>) => windows
    ? child.exitCode === 1 && existsSync(join(home.path, `killed-${child.pid}`))
    : child.signalCode === 'SIGKILL';
  let lives = 1;
  let daemon: DaemonProcess = await crashing();
  let sessionId: string | null = null;
  for (let attempt = 0; attempt < 400; attempt++) {
    if (wasKilled(daemon)) {
      lives++;
      const next = await (crash.everyLife ? crashing() : resume()).catch((error: unknown) => {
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

function linesIn(home: Home, file: string): number {
  const count = (path: string) => (home.read(path) ?? '').split('\n').filter(Boolean).length;
  const lines = count(file);
  if (windows && count(file + '.writes') !== lines) throw new Error(`repeated or missing write to ${file}`);
  return lines;
}

function outcomes(events: AgentEvent[]): string[] {
  return events.flatMap((event) => (event.kind === 'tool_result' ? [event.status] : []));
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
    const calls = events.flatMap((event) => (event.kind === 'tool_call' ? [event] : []));
    const effects = [linesIn(home, 'effects.log'), null, memories, linesIn(home, 'second.log')];
    for (const [index, status] of outcomes(events).entries()) {
      const effect = effects[index];
      if (effect === null) expect(status).toBe(linesIn(home, 'effects.log') > 0 ? 'ok' : 'error');
      else if (running.includes(calls[index]?.callId ?? '')) {
        expect(status).toBe('interrupted');
        expect(effect).toBeLessThanOrEqual(1);
      } else expect([status, effect]).toEqual(['ok', 1]);
    }
  });

  it('has no more appends than the cases above cover', async ({ expect }) => {
    const { lives, events } = await finishDespiteCrashes(makeHome(), { at: APPENDS_IN_ONE_TURN + 1, when: 'before' });
    expect(lives).toBe(1);
    expect(outcomes(events)).toEqual(['ok', 'ok', 'ok', 'ok']);
  });

  it('still finishes when every daemon dies at its second append', async ({ expect }) => {
    const home = makeHome();
    const { lives, events } = await finishDespiteCrashes(home, { at: 2, when: 'after', everyLife: true });
    expect(lives).toBeGreaterThan(5);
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
    await session.send(shell(`echo started >> effects.log; setsid sleep ${nap} & sleep ${nap}`));
    const pending = (await session.view()).approvals[0];
    await session.decide(pending?.callId ?? '', 'approve');
    await until('the command to start', () => home.read('effects.log'));
    expect(processesNaming(nap)).not.toEqual([]);
    await first.kill();
    await until('the command to be gone', () => processesNaming(nap).length === 0, 3_000);

    const second = await spawnDaemon(home);
    const resumed = new Session(second.api, session.id);
    expect(await resumed.settled()).toMatchObject({ status: 'idle', lastTurn: { status: 'completed' } });
    expect(await resumed.results()).toEqual([{ status: 'interrupted', output: expect.stringContaining('It was not run again') }]);
    expect(linesIn(home, 'effects.log')).toBe(1);
  });

  it('leaves no stubborn MCP server running by the next startup', async ({ expect }) => {
    const stubborn = { command: process.execPath, args: mcpArgs('-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1_000)"), timeoutMs: 60_000 };
    const home = makeHome({ mcpServers: { stubborn } });
    const first = await spawnDaemon(home);
    await (await Session.create(first.api)).post('hello');
    const left = await until('the server to start', () => mcpProcesses(home)[0]);
    if (windows) onFileFinished(async () => {
      if (mcpProcesses(home).includes(left)) process.kill(left, 'SIGKILL');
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
    const start = () => spawnDaemon(home, windows ? { entry: 'test/crashing-daemon.mjs' } : {});
    const first = await start();
    const session = await Session.create(first.api);
    const before = await session.send(effect('effects.log', 'effect'));
    await first.kill();

    const second = await start();
    const resumed = new Session(second.api, session.id);
    expect(await resumed.view()).toEqual(before);
    expect(existsSync(home.file('effects.log'))).toBe(false);
    expect(await resumed.decideNext('approve')).toMatchObject({ status: 'idle', lastTurn: { status: 'completed' } });
    await second.kill();

    const third = await start();
    expect(await new Session(third.api, session.id).results()).toEqual([{ status: 'ok', output: expect.stringContaining(windows ? 'wrote 7 bytes to effects.log' : 'exit code 0') }]);
    expect(linesIn(home, 'effects.log')).toBe(1);
  });
});
