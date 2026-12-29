import { it, vi } from 'vitest';
import { Routines, type Routine } from '../src/routines/routines.js';
import { enlist, rejoin, workersOf } from './cast.js';
import { call, makeHome, runEverything, Session, startInProcess, until } from './helpers.js';
import { MockHttpMcp } from './mock-http-mcp.js';

const tool = 'mcp__notes__read_note';
const read = call(tool, {});
const auth = (token: string) => ({ header: 'Authorization', value: 'Bearer ' + token });

it('checks the Bot on each connector call across restart, credential changes and global denial', async ({ expect }) => {
  const home = makeHome();
  const mock = await MockHttpMcp.start({ wanted: auth('first-account') });
  const first = await startInProcess(home);
  const bots = await enlist(first.api, 'Pip', 'Quill');
  await runEverything(first.api);
  await first.api.call('POST', '/v1/connectors', { name: 'notes', server: { type: 'http', url: mock.url, auth: { type: 'token', token: 'first-account' } } });
  const stale = await first.api.call<object>('GET', '/v1/permissions');
  const change = { botId: 'bot-pip', blocked: { notes: true } };
  await first.api.call('PUT', '/v1/permissions', change);
  await first.api.call('PUT', '/v1/permissions', stale);
  await first.daemon.stop();

  const tick = vi.spyOn(Routines.prototype, 'tick');
  const { api } = await startInProcess(home);
  const scheduler = tick.mock.contexts[0]!;
  tick.mockRestore();
  if (!(scheduler instanceof Routines)) throw new Error("Missing routine scheduler");
  expect(await api.call('GET', '/v1/permissions')).toMatchObject({ botBlocks: { 'bot-pip': ['notes'] } });
  const sessions = rejoin(api, bots);
  const exercise = async (name: string, allowed: boolean) => {
    const bot = sessions[name]!;
    const check = async (session: Session, before: number) => {
      await session.settled();
      const result = (await session.results()).at(-1);
      expect(result?.status).toBe(allowed ? 'ok' : 'denied');
      if (!allowed) expect(result?.output).not.toMatch(/account|@|note contents/i);
      expect(mock.calls.length - before).toBe(allowed ? 1 : 0);
    };
    let before = mock.calls.length;
    await bot.send(read);
    await check(bot, before);

    before = mock.calls.length;
    const title = 'Read ' + (await workersOf(api, bot)).length;
    await bot.send(call('spawn_subagent', { title, task: read }));
    const worker = await until('worker result', async () => (await workersOf(api, bot)).find(w => w.title === title && w.status === 'completed'));
    await check(new Session(api, worker.sessionId), before);

    before = mock.calls.length;
    const routine = await api.call<Routine>('POST', '/v1/routines', {
      botId: 'bot-' + name.toLowerCase(), title, prompt: read, schedule: { kind: 'interval', everySeconds: 600 },
    });
    scheduler.tick(new Date(routine.nextRunAt!));
    const [run] = scheduler.runs(routine.id);
    expect(run).toMatchObject({ trigger: 'schedule', scheduledFor: routine.nextRunAt });
    await check(new Session(api, run!.sessionId), before);
  };
  for (const token of ['first-account', 'second-account']) {
    if (token === 'second-account') {
      mock.wanted = auth(token);
      await api.call('PATCH', '/v1/connectors/notes', { token });
    }
    await exercise('Pip', false);
    await exercise('Quill', true);
  }
  await api.call('PUT', '/v1/tools/' + tool + '/rule', { rule: 'deny' });
  await api.call('PUT', '/v1/permissions', { ...change, blocked: { notes: false } });
  await exercise('Pip', false);
  await exercise('Quill', false);
  expect(mock.calls).toEqual(Array(6).fill('read_note'));
});

it('closes only the blocked Bot’s pending approval and never sends it', async ({ expect }) => {
  const mock = await MockHttpMcp.start();
  const { api } = await startInProcess(makeHome());
  await api.call('POST', '/v1/connectors', { name: 'notes', server: { type: 'http', url: mock.url } });
  const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
  expect((await Pip!.send(read)).approvals).toHaveLength(1);
  expect((await Quill!.send(read)).approvals).toHaveLength(1);
  await api.call('PUT', '/v1/permissions', { botId: 'bot-pip', blocked: { notes: true } });
  expect((await Pip!.settled()).approvals).toEqual([]);
  expect(await Pip!.results()).toEqual([{ status: 'denied', output: expect.stringContaining('this Bot is blocked') }]);
  expect(mock.calls).toEqual([]);
  await Quill!.decideNext('approve');
  expect(mock.calls).toEqual(['read_note']);
});
