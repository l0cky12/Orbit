import { expect, it, vi } from 'vitest';
import * as processes from '../src/process.js';
import { call, makeHome, runEverything, Session, startInProcess, touch } from './helpers.js';

vi.mock('../src/process.js', async (importOriginal) => ({ ...(await importOriginal<typeof processes>()), sandboxProblem: vi.fn() }));

type Tools = { tools: { name: string }[] };

it.each([
  { result: 'passes', problem: null, isOffered: true },
  { result: 'fails', problem: 'no sandbox here', isOffered: false },
])('answers and takes a message during the sandbox check, and offers run_command only if it $result', async ({ problem, isOffered }) => {
  let finishCheck: (problem: string | null) => void = () => {};
  vi.mocked(processes.sandboxProblem).mockReturnValueOnce(new Promise((resolve) => { finishCheck = resolve; }));
  const { api } = await startInProcess(makeHome());
  await runEverything(api);
  const session = await Session.create(api);
  expect(await session.post(call('run_command', touch('ran.txt')))).toMatchObject({ result: 'started' });

  let listed = false;
  const listing = api.call<Tools>('GET', '/v1/tools').finally(() => { listed = true; });
  await new Promise((done) => setTimeout(done, 300));
  expect(listed).toBe(false);
  expect((await session.events()).map(({ kind }) => kind)).toEqual(['session_created', 'turn_started']);

  finishCheck(problem);
  expect((await listing).tools.some(({ name }) => name === 'run_command')).toBe(isOffered);
  await session.settled();
  const [result] = await session.results();
  if (isOffered) expect(result?.output).not.toContain('no tool');
  else expect(result).toMatchObject({ status: 'error' });
});

it('stops while the sandbox check still runs', async () => {
  vi.mocked(processes.sandboxProblem).mockImplementationOnce(async (_home, _workspace, signal) => new Promise((resolve) => { signal?.addEventListener('abort', () => resolve('stopped')); }));
  const { daemon } = await startInProcess(makeHome());
  await daemon.stop();
});
