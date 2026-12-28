import { writeFileSync } from 'node:fs';
import { describe, it } from 'vitest';
import type { ApiClient } from '../src/client.js';
import type { Routine, RoutineRun } from '../src/routines/routines.js';
import { call, makeHome, processesNaming, Session, shell, sleepers, sleepTwice, startInProcess, uniqueNap, until, withLookup, writeLine, type Home } from './helpers.js';

const schedule = { kind: 'interval', everySeconds: 3_600 };

async function inChat(api: ApiClient, prompt: string) {
  const session = await Session.create(api);
  await session.post(prompt);
  return { session, stop: () => api.stopTurn(session.id), outcome: async () => (await session.view()).lastTurn?.status };
}

async function inRoutineRun(api: ApiClient, prompt: string) {
  const routine = await api.call<Routine>('POST', '/v1/routines', { title: 'Report', prompt, schedule });
  const run = await api.call<RoutineRun>('POST', `/v1/routines/${routine.id}/run`);
  const outcome = async () => (await api.call<{ runs: RoutineRun[] }>('GET', `/v1/routines/${routine.id}/runs`)).runs[0]?.outcome;
  return { session: new Session(api, run.sessionId), stop: () => api.stopTurn(run.sessionId, run.id), outcome };
}

const accessOf = async (session: Session) => (await session.events()).flatMap((event) => (event.kind === 'tool_call' ? [event.access] : []));
const started = async (session: Session) => (await session.events()).filter((event) => event.kind === 'tool_started').length;

const PLACES = [
  { place: 'a chat', start: inChat, stopped: 'cancelled' },
  { place: 'a routine run', start: inRoutineRun, stopped: 'stopped' },
];

describe.concurrent.for(PLACES)('permission levels in $place', ({ start, stopped }) => {
  async function open(prompt: string, prepare: (home: Home) => void = () => {}) {
    const home = makeHome();
    const { api } = await startInProcess(home);
    prepare(home);
    return { home, ...(await start(api, prompt)) };
  }

  it('runs an allowed tool without asking', async ({ expect }) => {
    const { session, outcome } = await open(call('read_file', { path: 'notes.txt' }), (home) => writeFileSync(home.file('notes.txt'), 'buy milk'));
    expect(await session.settled()).toMatchObject({ status: 'idle', approvals: [] });
    expect(await accessOf(session)).toEqual(['safe']);
    expect(await session.results()).toEqual([{ status: 'ok', output: expect.stringContaining('buy milk') as string }]);
    expect(await outcome()).toBe('completed');
  });

  it.for([
    { decision: 'approve', result: 'ok', file: 'x', starts: 1 },
    { decision: 'deny', result: 'denied', file: null, starts: 0 },
  ] as const)('holds an "ask" tool until the user answers: $decision', async ({ decision, result, file, starts }, { expect }) => {
    const { home, session, outcome } = await open(call('write_file', { path: 'report.txt', content: 'x' }));
    expect((await session.settled()).approvals).toHaveLength(1);
    expect(await accessOf(session)).toEqual(['needs_approval']);
    expect(await started(session)).toBe(0);
    expect(home.read('report.txt')).toBeNull();

    await session.decideNext(decision);
    expect(await session.results()).toMatchObject([{ status: result }]);
    expect(await started(session)).toBe(starts);
    expect(home.read('report.txt')).toBe(file);
    expect(await outcome()).toBe('completed');
  });

  it.for([
    { why: 'an unknown tool', prompt: call('delete_everything', {}) },
    { why: 'wrong arguments', prompt: call('write_file', { path: 7 }) },
    { why: 'a secret that does not exist', prompt: shell(writeLine('report.txt', 'hi'), { secretEnv: ['NOPE'] }) },
  ])('never runs a blocked call, and does not offer it for approval: $why', async ({ prompt }, { expect }) => {
    const { home, session } = await open(prompt);
    expect(await session.settled()).toMatchObject({ status: 'idle', approvals: [] });
    expect(await accessOf(session)).toEqual(['rejected']);
    expect(await started(session)).toBe(0);
    expect(await session.results()).toEqual([{ status: 'error', output: expect.stringContaining('Not run') as string }]);
    expect(home.read('report.txt')).toBeNull();
  });

  it('keeps a safe tool and an approved command out of the files of agentd', async ({ expect }) => {
    const { session } = await open([call('read_file', { path: '../secrets.json' }), shell({ sh: 'cat ../secrets.json', js: "process.stdout.write(fs.readFileSync('../secrets.json'));" })].join('\n'));
    await session.approveAll();
    expect(await accessOf(session)).toEqual(['rejected', 'needs_approval']);
    expect((await session.results()).map(({ status }) => status)).toEqual(['error', 'error']);
  });

  it('Stop kills an approved command and everything it started', async ({ expect }) => {
    const nap = uniqueNap();
    const { home, session, stop, outcome } = await open([shell(sleepTwice(nap)), shell(writeLine('later.txt', 'later'))].join('\n'));
    const [pending] = (await session.settled()).approvals;
    await session.decide(pending?.callId ?? '', 'approve');
    await until('both sleeps', async () => (await sleepers(nap)).length === 2);

    expect(await stop()).toBe('stopped');
    await until('every process to be gone', async () => (await processesNaming(nap)).length === 0, withLookup(2_000));
    expect(await outcome()).toBe(stopped);
    expect(home.read('later.txt')).toBeNull();
  });
});
