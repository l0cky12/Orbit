import { join } from 'node:path';
import { describe, it, vi } from 'vitest';
import { Attachments } from '../src/attachments.js';
import type { ApiClient } from '../src/client.js';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db.js';
import { Engine, type PendingApproval, type SessionView } from '../src/engine.js';
import { EventLog } from '../src/events.js';
import { FakeProvider } from '../src/fake.js';
import type { ModelReply, ModelRequest } from '../src/provider.js';
import { McpServers } from '../src/mcp.js';
import { MemoryStore } from '../src/memory.js';
import { Routines, type Routine, type RoutineRun, type RunOutcome } from '../src/routines/routines.js';
import { Secrets } from '../src/secrets.js';
import { SkillStore } from '../src/skills/skills.js';
import { builtInTools, ToolRegistry } from '../src/tools.js';
import { Workspace } from '../src/workspace.js';
import { call, makeHome, onFileFinished, processesNaming, Session, shell, spawnDaemon, startInProcess, uniqueNap, until } from './helpers.js';

const at = (time: string, day = '01') => new Date(`2030-01-${day}T${time}Z`);
const everyFiveMinutes = { kind: 'cron', expression: '*/5 * * * *', timezone: 'UTC' } as const;
const everyTenMinutes = { kind: 'interval', everySeconds: 600 } as const;
const WRITE = call('write_file', { path: 'report.txt', content: 'x' });

function makeClockRig() {
  const home = makeHome();
  const config = loadConfig(home.path);
  const db = openDatabase(join(home.path, 'agentd.sqlite'));
  const secrets = new Secrets({ DEMO: 'Secret/Zone' });
  const log = new EventLog(db, secrets);
  const logged: string[] = [];
  const logger = { info: (message: string) => void logged.push(message), error: (_message: string, fields?: Record<string, unknown>) => void logged.push(String(fields?.error)) };
  const memory = new MemoryStore(db, secrets, config.memoryTokenBudget);
  const skills = new SkillStore(config.home, secrets);
  const provider = new FakeProvider();
  const workspace = new Workspace(config.workspace);
  const tools = new ToolRegistry(
    builtInTools({ config, workspace, secrets, memory, skills, availableSkills: skills, canRunCommands: false }),
    new McpServers({ config, secrets, log: logger, wasApproved: () => false }),
  );
  const engine = new Engine({ log, tools, memory, skills, secrets, providers: { resolve: () => provider }, attachments: new Attachments(workspace), limits: config, logger });
  onFileFinished(async () => {
    await engine.stop();
    db.close();
  });
  const open = (known = secrets) => new Routines({ db, engine, secrets: known, logger });
  const routines = open();
  const latest = (routine: Routine, outcome: RunOutcome) =>
    until(`a run that is ${outcome}`, () => {
      const [run] = routines.runs(routine.id);
      return run?.outcome === outcome && run;
    });
  const slots = (routine: Routine) => routines.runs(routine.id).map((run) => run.scheduledFor);
  return { engine, routines, open, latest, slots, logged, log };
}

it.for([
  { prompt: 'hello', status: 'completed' },
  { prompt: 'call read_file invalid-json', status: 'failed' },
])('runs a follow-up from the $status listener without replaying closed turns', async ({ prompt, status }, { expect }) => {
  const { engine, log } = makeClockRig();
  const id = engine.createSession('follow-up');
  const read = log.read.bind(log);
  const reads = vi.spyOn(log, 'read');
  const posts: string[] = [];
  const unsubscribe = log.subscribe(() => {
    const last = read(id).at(-1);
    if (last?.kind === 'turn_ended' && last.turnId === 'first') {
      posts.push(engine.post(id, 'again', 'second'));
    }
  });
  expect(engine.post(id, prompt, 'first')).toBe('started');
  await until('both turns to end', () => read(id).filter((event) => event.kind === 'turn_ended').length >= 2);
  unsubscribe();
  expect(posts).toEqual(['started']);
  expect(read(id).filter((event) => event.kind === 'turn_ended').map((event) => [event.turnId, event.status])).toEqual([
    ['first', status],
    ['second', 'completed'],
  ]);
  // Only the follow-up post needs to read a log ending in turn_ended.
  expect(reads.mock.results.filter((result) => result.type === 'return' && result.value.at(-1)?.kind === 'turn_ended')).toHaveLength(1);
});

const brief = { title: 'Morning brief', prompt: 'say hello', schedule: everyFiveMinutes };

describe('the routine clock', () => {
  it('runs a cron slot once, however often it ticks and whoever ticks', async ({ expect }) => {
    const { routines, open, latest, slots } = makeClockRig();
    const routine = routines.create(brief, at('10:02:00'));
    expect(routine).toMatchObject({ ...brief, paused: false, nextRunAt: '2030-01-01T10:05:00.000Z' });
    routines.tick(at('10:04:59'));
    expect(routines.runs(routine.id)).toEqual([]);
    for (const one of [routines, open(), routines]) one.tick(at('10:05:00'));
    await latest(routine, 'completed');
    routines.tick(at('10:06:00'));
    expect(slots(routine)).toEqual(['2030-01-01T10:05:00.000Z']);
    routines.tick(at('10:10:01'));
    await latest(routine, 'completed');
    expect(slots(routine)).toEqual(['2030-01-01T10:10:00.000Z', '2030-01-01T10:05:00.000Z']);
  });

  it('counts an interval from the planned time, so late ticks do not make it drift', async ({ expect }) => {
    const { routines, latest, slots } = makeClockRig();
    const routine = routines.create({ ...brief, schedule: everyTenMinutes }, at('10:00:00'));
    expect(routine.nextRunAt).toBe('2030-01-01T10:10:00.000Z');
    routines.tick(at('10:10:07'));
    await latest(routine, 'completed');
    expect(slots(routine)).toEqual(['2030-01-01T10:10:00.000Z']);
    expect(routines.get(routine.id)?.nextRunAt).toBe('2030-01-01T10:20:00.000Z');
  });

  it.for([
    { schedule: everyFiveMinutes, due: '2030-01-01T13:30:00.000Z', next: '2030-01-01T13:35:00.000Z' },
    { schedule: everyTenMinutes, due: '2030-01-01T13:32:00.000Z', next: '2030-01-01T13:42:00.000Z' },
  ])('runs once for the latest $schedule.kind slot missed while the daemon was down', ({ schedule, due, next }, { expect }) => {
    const { routines, open, slots } = makeClockRig();
    const routine = routines.create({ ...brief, schedule }, at('10:02:00'));
    open().tick(at('13:33:33'));
    expect(slots(routine)).toEqual([due]);
    expect(routines.get(routine.id)?.nextRunAt).toBe(next);
  });

  it('does not run while paused, and plans from now when resumed', ({ expect }) => {
    const { routines, slots } = makeClockRig();
    const { id } = routines.create({ ...brief, schedule: everyTenMinutes }, at('10:00:00'));
    const paused = routines.update(id, { paused: true }, at('10:01:00'));
    expect(paused).toMatchObject({ paused: true, nextRunAt: null });
    routines.tick(at('12:00:00'));
    const resumed = routines.update(id, { paused: false }, at('12:03:00'));
    expect(resumed).toMatchObject({ paused: false, nextRunAt: '2030-01-01T12:13:00.000Z' });
    routines.tick(at('12:03:01'));
    expect(slots(resumed as Routine)).toEqual([]);
  });

  it('replans only when the schedule itself changes', ({ expect }) => {
    const { routines } = makeClockRig();
    const { id } = routines.create({ ...brief, schedule: everyTenMinutes }, at('10:00:00'));
    expect(routines.update(id, { title: 'Evening brief', schedule: { ...everyTenMinutes } }, at('10:04:00'))).toMatchObject({
      title: 'Evening brief',
      prompt: 'say hello',
      nextRunAt: '2030-01-01T10:10:00.000Z',
      updatedAt: '2030-01-01T10:04:00.000Z',
    });
    expect(routines.update(id, { schedule: everyFiveMinutes }, at('10:04:00'))?.nextRunAt).toBe('2030-01-01T10:05:00.000Z');
    routines.update(id, { paused: true }, at('10:04:00'));
    expect(routines.update(id, { schedule: everyTenMinutes }, at('10:04:00'))).toMatchObject({ paused: true, schedule: everyTenMinutes, nextRunAt: null });
    expect(routines.update('missing', { paused: true })).toBeNull();
  });

  it('skips a slot while the last run is still active, and runs the next one after it', async ({ expect }) => {
    const { engine, routines, latest, slots, logged } = makeClockRig();
    const routine = routines.create({ ...brief, prompt: WRITE }, at('10:02:00'));
    routines.tick(at('10:05:00'));
    const run = await latest(routine, 'waiting_approval');
    expect(routines.runNow(routine.id)).toBe('active');
    routines.tick(at('10:10:00'));
    expect(slots(routine)).toEqual(['2030-01-01T10:05:00.000Z']);
    expect(logged).toContain('routine skipped a slot, because its last run is still active');
    await engine.stopTurn(run.sessionId, run.id);
    routines.tick(at('10:15:00'));
    expect(slots(routine)).toEqual(['2030-01-01T10:15:00.000Z', '2030-01-01T10:05:00.000Z']);
  });

  it('keeps the slot due when a run cannot start, and still runs the other routines', async ({ expect }) => {
    const { engine, routines, latest, slots, logged } = makeClockRig();
    const broken = routines.create({ ...brief, title: 'Broken' }, at('10:02:00'));
    const other = routines.create(brief, at('10:02:01'));
    const { post } = engine;
    engine.post = (...args) => {
      if (engine.view(args[0])?.title === 'Routine: Broken') throw new Error('disk full');
      return post.apply(engine, args);
    };
    routines.tick(at('10:05:00'));
    expect(logged).toEqual(['disk full']);
    expect(slots(broken)).toEqual([]);
    await latest(other, 'completed');
    engine.post = post;
    routines.tick(at('10:05:02'));
    expect(slots(broken)).toEqual(['2030-01-01T10:05:00.000Z']);
  });

  it('runs a paused routine by hand without moving its schedule', async ({ expect }) => {
    const { routines, latest } = makeClockRig();
    const routine = routines.create(brief, at('10:02:00'));
    expect(routines.runNow(routine.id, at('10:03:00'))).toMatchObject({ trigger: 'manual', scheduledFor: null, startedAt: '2030-01-01T10:03:00.000Z', outcome: 'running' });
    expect(routines.get(routine.id)?.nextRunAt).toBe('2030-01-01T10:05:00.000Z');
    await latest(routine, 'completed');
    routines.update(routine.id, { paused: true });
    expect(routines.runNow(routine.id)).toMatchObject({ trigger: 'manual' });
    expect(routines.get(routine.id)?.nextRunAt).toBeNull();
    expect(routines.runNow('missing')).toBeNull();
  });

  it('refuses schedules that are wrong, never run or hold a secret, and hides secrets in the text', ({ expect }) => {
    const { routines } = makeClockRig();
    const create = (schedule: object) => () => routines.create({ ...brief, schedule: { ...everyFiveMinutes, ...schedule } });
    expect(create({ expression: 'soon' })).toThrow('invalid schedule');
    expect(create({ expression: '0 0 31 2 *' })).toThrow('never runs');
    expect(create({ timezone: 'Secret/Zone' })).toThrow(/^invalid schedule: it contains a secret$/);
    const routine = routines.create({ ...brief, title: 'Fly to Secret/Zone', prompt: 'open Secret/Zone' });
    expect(JSON.stringify([routine, routines.list()])).not.toContain('Secret/Zone');
    expect(() => routines.update(routine.id, { schedule: { ...everyFiveMinutes, expression: 'soon' } })).toThrow('invalid schedule');
  });

  it('keeps a schedule intact when a secret added later looks like part of it', ({ expect }) => {
    const { routines, open } = makeClockRig();
    const inParis = { ...everyFiveMinutes, timezone: 'Europe/Paris' };
    const cron = routines.create({ ...brief, schedule: inParis }, at('10:02:00'));
    const interval = routines.create({ ...brief, schedule: everyTenMinutes }, at('10:02:00'));
    const later = open(new Secrets({ ZONE: 'Europe/Paris', DAY: '2030-01-01', KEY: 'everySeconds' }));
    expect(JSON.stringify(later.update(cron.id, { title: 'Renamed' }))).not.toContain('Europe/Paris');
    expect(later.update(interval.id, { title: 'Renamed' })).toMatchObject({ schedule: everyTenMinutes, nextRunAt: '2030-01-01T10:12:00.000Z' });
    expect(routines.get(cron.id)).toMatchObject({ title: 'Renamed', schedule: inParis, nextRunAt: '2030-01-01T10:05:00.000Z' });
  });

  it('keeps the routine and its history when its run cannot be stopped', async ({ expect }) => {
    const { engine, routines, latest } = makeClockRig();
    const routine = routines.create({ ...brief, prompt: WRITE });
    routines.runNow(routine.id);
    await latest(routine, 'waiting_approval');
    const { stopTurn } = engine;
    engine.stopTurn = () => Promise.reject(new Error('disk full'));
    await expect(routines.remove(routine.id)).rejects.toThrow('disk full');
    expect(routines.get(routine.id)).toEqual(routine);
    expect(routines.runs(routine.id)).toMatchObject([{ outcome: 'waiting_approval' }]);
    engine.stopTurn = stopTurn;
    expect(await routines.remove(routine.id)).toBe(true);
    expect(engine.pendingApprovals()).toEqual([]);
  });

  it('starts no run while the routine is being deleted', async ({ expect }) => {
    const { engine, routines, latest, slots } = makeClockRig();
    const routine = routines.create({ ...brief, prompt: WRITE }, at('10:02:00'));
    routines.tick(at('10:05:00'));
    await latest(routine, 'waiting_approval');
    const { stopTurn } = engine;
    engine.stopTurn = async (sessionId, turnId) => {
      const result = await stopTurn.call(engine, sessionId, turnId);
      routines.tick(at('10:10:00'));
      expect(routines.runNow(routine.id)).toBe('active');
      expect(slots(routine)).toEqual(['2030-01-01T10:05:00.000Z']);
      return result;
    };
    expect(await routines.remove(routine.id)).toBe(true);
    expect(routines.get(routine.id)).toBeNull();
    expect(engine.pendingApprovals()).toEqual([]);
  });
});

const schedule = { kind: 'interval', everySeconds: 3_600 };
const DECISIONS = [
  { decision: 'approve', result: 'ok', file: 'x' },
  { decision: 'deny', result: 'denied', file: null },
] as const;
const CRASHES = [
  { when: 'after', outcome: 'stopped' },
  { when: 'before', outcome: 'waiting_approval' },
];
const create = (api: ApiClient, prompt: string) => api.call<Routine>('POST', '/v1/routines', { title: 'Report', prompt, schedule });
const runNow = (api: ApiClient, routine: Routine) => api.call<RoutineRun>('POST', `/v1/routines/${routine.id}/run`);
const history = async (api: ApiClient, routine: Routine) => (await api.call<{ runs: RoutineRun[] }>('GET', `/v1/routines/${routine.id}/runs`)).runs;
const approvals = async (api: ApiClient) => (await api.call<{ approvals: PendingApproval[] }>('GET', '/v1/approvals')).approvals;
const commandGone = (nap: string) => until('the command to be gone', () => processesNaming(nap).length === 0);

async function startNap(api: ApiClient) {
  const nap = uniqueNap();
  const routine = await create(api, [shell(`sleep ${nap} & sleep ${nap}; true`), shell('echo later > later.txt')].join('\n'));
  const run = await runNow(api, routine);
  const session = new Session(api, run.sessionId);
  const [pending] = (await session.settled()).approvals;
  await session.decide(pending?.callId ?? '', 'approve');
  await until('the command to start', () => processesNaming(nap).length > 0);
  return { nap, routine, run };
}

describe.concurrent('the routines API', () => {
  it('batches the newest 100 runs per routine and distinguishes empty from deleted', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    const first = await create(api, 'first');
    const second = await create(api, 'second');
    const empty = await create(api, 'empty');
    const db = openDatabase(join(home.path, 'agentd.sqlite'));
    try {
      const insert = db.prepare("INSERT INTO routine_runs VALUES (?, ?, 'manual', NULL, ?, ?)");
      db.transaction(() => {
        for (let i = 0; i < 101; i++) {
          for (const { id } of [first, second]) insert.run(id + i, id, first.createdAt, id + i);
        }
      })();
    } finally {
      db.close();
    }
    const path = `/v1/routine-runs?routine=${second.id}&routine=gone&routine=${empty.id}&routine=${first.id}`;
    const runs = await history(api, first);
    expect(runs).toHaveLength(100);
    expect(runs[0]?.id).toBe(first.id + '100');
    expect(await api.call('GET', path)).toEqual({ histories: { [second.id]: await history(api, second), [empty.id]: [], [first.id]: runs } });
    await expect(api.call('GET', '/v1/routine-runs')).rejects.toThrow('400');
    await expect(api.call('GET', '/v1/routine-runs?' + 'routine=x&'.repeat(17))).rejects.toThrow('400');
  });

  it('creates, reads, changes, pauses, resumes and deletes a routine', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const routine = await create(api, 'say hello');
    const path = `/v1/routines/${routine.id}`;
    expect(await api.call('GET', '/v1/routines')).toEqual({ routines: [routine] });
    expect(await api.call('GET', '/v1/routines?capabilities=1')).toEqual({ routines: [routine], batchHistories: true });
    expect(await api.call('PATCH', path, { title: 'Weekly report', schedule: everyFiveMinutes })).toMatchObject({ title: 'Weekly report', prompt: 'say hello', schedule: everyFiveMinutes });
    expect(await api.call('PATCH', path, { paused: true })).toMatchObject({ paused: true, nextRunAt: null });
    expect(await api.call('PATCH', path, { paused: false })).toMatchObject({ paused: false, nextRunAt: expect.any(String) as string });
    expect(await api.call('DELETE', path)).toEqual({ removed: true });
    for (const [method, more] of [['GET', ''], ['PATCH', ''], ['DELETE', ''], ['POST', '/run'], ['GET', '/runs']] as const) {
      await expect(api.call(method, `${path}${more}`, method === 'PATCH' ? {} : undefined)).rejects.toThrow('404');
    }
  });

  it.for([
    { schedule: { kind: 'interval', everySeconds: 59 } },
    { schedule: { kind: 'interval', everySeconds: 90.5 } },
    { schedule: { kind: 'cron', expression: 'soon' } },
    { schedule: { kind: 'cron', expression: '* * * * *', everySeconds: 60 } },
    { title: '  ' },
    { prompt: '' },
    { bypassApprovals: true },
  ])('refuses %j', async (change, { expect }) => {
    const { api } = await startInProcess(makeHome());
    await expect(api.call('POST', '/v1/routines', { title: 'Report', prompt: 'say hello', schedule, ...change })).rejects.toThrow('400');
    expect(await api.call('GET', '/v1/routines')).toEqual({ routines: [] });
  });

  it('starts a scheduled run by itself', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const routine = await api.call<Routine>('POST', '/v1/routines', { title: 'Report', prompt: 'say hello', schedule: { kind: 'cron', expression: '* * * * * *' } });
    const run = await until('a finished run', async () => (await history(api, routine)).find((one) => one.outcome === 'completed'));
    expect(run).toMatchObject({ routineId: routine.id, trigger: 'schedule' });
    expect(await new Session(api, run.sessionId).view()).toMatchObject({ title: 'Routine: Report', origin: { kind: 'cron', jobId: routine.id, scheduledFor: run.scheduledFor } });
  });

  it.for(DECISIONS)('asks before a gated action in a run, and obeys "$decision"', async ({ decision, result, file }, { expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    const routine = await create(api, WRITE);
    const run = await runNow(api, routine);
    const session = new Session(api, run.sessionId);
    await session.settled();
    expect(await approvals(api)).toMatchObject([{ sessionId: run.sessionId, tool: 'write_file' }]);
    expect(await history(api, routine)).toMatchObject([{ id: run.id, outcome: 'waiting_approval' }]);
    expect(await api.call('GET', `/v1/routine-runs?routine=${routine.id}`)).toEqual({ histories: { [routine.id]: await history(api, routine) } });
    expect(home.read('report.txt')).toBeNull();
    await expect(runNow(api, routine)).rejects.toThrow('409');

    await session.decideNext(decision);

    expect(await session.results()).toMatchObject([{ status: result }]);
    expect(home.read('report.txt')).toBe(file);
    expect(await history(api, routine)).toMatchObject([{ id: run.id, outcome: 'completed' }]);
    expect(await api.call('GET', `/v1/routine-runs?routine=${routine.id}`)).toEqual({ histories: { [routine.id]: await history(api, routine) } });
  });

  it('records why a run failed', async ({ expect }) => {
    class BrokenProvider extends FakeProvider {
      override complete = () => Promise.reject(new Error('the model is away'));
    }
    const { api } = await startInProcess(makeHome(), new BrokenProvider());
    const routine = await create(api, 'say hello');
    await runNow(api, routine);
    const run = await until('the failed run', async () => (await history(api, routine)).find((one) => one.outcome === 'failed'));
    expect(run.reason).toBe('model call failed: the model is away');
    expect(run.reply).toBe('');
  });

  it('gives the first line of the last reply of each run', async ({ expect }) => {
    const finals = ['  \nTide is high at 9:40.\nWind from the west.', 'An answer to a later message', `${'a'.repeat(199)}🌊 and more`];
    class Briefing extends FakeProvider {
      override async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
        const reply = await super.complete(request, signal);
        if (reply.stopReason === 'tool_use') return { ...reply, content: [{ type: 'text', text: 'Looking at the files first.' }, ...reply.content] };
        return { ...reply, content: [{ type: 'text', text: '\n \t' }, { type: 'text', text: finals.shift() ?? '' }, { type: 'text', text: 'A second block' }] };
      }
    }
    const { api } = await startInProcess(makeHome(), new Briefing());
    const routine = await create(api, call('list_files', { path: '.' }));
    const first = await runNow(api, routine);
    expect(first).toMatchObject({ outcome: 'running', reply: '' });
    await new Session(api, first.sessionId).settled();
    await new Session(api, first.sessionId).send('and then?');
    expect(await history(api, routine)).toMatchObject([{ id: first.id, trigger: 'manual', outcome: 'completed', reason: '', reply: 'Tide is high at 9:40.' }]);
    const second = await runNow(api, routine);
    const finished = await until('the second run', async () => (await history(api, routine)).find((one) => one.id === second.id && one.outcome === 'completed'));
    expect(finished.reply).toBe(`${'a'.repeat(199)}🌊`);
  });

  it('keeps the outcome of a run when its session goes on', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const routine = await create(api, 'say hello');
    const session = new Session(api, (await runNow(api, routine)).sessionId);
    await session.settled();
    await session.send(WRITE);
    expect(await history(api, routine)).toMatchObject([{ outcome: 'completed' }]);
    expect(await runNow(api, routine)).toMatchObject({ outcome: 'running' });
  });

  it('withdraws the approval of a stopped run and refuses a late answer', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const routine = await create(api, WRITE);
    const run = await runNow(api, routine);
    const session = new Session(api, run.sessionId);
    const [pending] = (await session.settled()).approvals;
    expect(await api.stopTurn(run.sessionId, run.id)).toBe('stopped');
    expect(await approvals(api)).toEqual([]);
    await expect(session.decide(pending?.callId ?? '', 'approve')).rejects.toThrow('409');
    expect(await history(api, routine)).toMatchObject([{ outcome: 'stopped', reason: 'stopped by the user' }]);
  });

  it('stops the active run and its commands when the routine is deleted', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    const { nap, routine, run } = await startNap(api);
    await api.call('DELETE', `/v1/routines/${routine.id}`);
    expect(processesNaming(nap)).toEqual([]);
    expect(await api.call<SessionView>('GET', `/v1/sessions/${run.sessionId}`)).toMatchObject({ status: 'idle', lastTurn: { status: 'cancelled' } });
    expect(home.read('later.txt')).toBeNull();
  });
});

describe.concurrent('a routine run across daemon restarts', () => {
  it('still waits for approval after a crash, and can then be stopped for good', async ({ expect }) => {
    const home = makeHome();
    const first = await spawnDaemon(home);
    const routine = await create(first.api, WRITE);
    const run = await runNow(first.api, routine);
    await new Session(first.api, run.sessionId).settled();
    await first.kill();

    const second = await spawnDaemon(home);
    expect(await history(second.api, routine)).toMatchObject([{ id: run.id, outcome: 'waiting_approval' }]);
    expect(await second.api.stopTurn(run.sessionId, run.id)).toBe('stopped');
    await second.kill();

    const { api } = await spawnDaemon(home);
    expect(await history(api, routine)).toMatchObject([{ id: run.id, outcome: 'stopped' }]);
    expect(await approvals(api)).toEqual([]);
    expect(home.read('report.txt')).toBeNull();
  });

  it.for(CRASHES)('survives a crash right $when the stop of a run is committed', async ({ when, outcome }, { expect }) => {
    const home = makeHome();
    const crashing = await spawnDaemon(home, { entry: 'test/crash-on-stop.mjs', env: { CRASH_WHEN: when } });
    const { nap, routine, run } = await startNap(crashing.api);
    await expect(crashing.api.stopTurn(run.sessionId, run.id)).rejects.toThrow();
    await crashing.exited;

    const { api } = await spawnDaemon(home);
    await commandGone(nap);
    await new Session(api, run.sessionId).settled();
    expect(await history(api, routine)).toMatchObject([{ id: run.id, outcome }]);
    if (outcome !== 'stopped') expect(await api.stopTurn(run.sessionId, run.id)).toBe('stopped');
    expect(await history(api, routine)).toMatchObject([{ id: run.id, outcome: 'stopped' }]);
    expect(home.read('later.txt')).toBeNull();
    expect(await runNow(api, routine)).toMatchObject({ outcome: 'running' });
  });
});
