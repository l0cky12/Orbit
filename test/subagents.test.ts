import { ordinary } from './review-fixture.js';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { openDatabase } from '../src/db.js';
import { FakeProvider } from '../src/fake.js';
import { alertFor } from '../src/notifications/alerts.js';
import { Cast, enlist, gate, rejoin, syncBots, turnsOf, turnWith, workersOf } from './cast.js';
import { call, closeLater, makeHome, Session, startInProcess, until } from './helpers.js';

const spawn = (title: string, task: string) => call('spawn_subagent', { title, task });
const isWorker = (heard: string, request: { messages: unknown[] }) => JSON.stringify(request.messages[0]).includes('You are a background worker') || heard.includes('You are a background worker');

async function startedWorker(parent: Session): Promise<string> {
  const id = /started worker (\S+)/.exec((await parent.results()).at(-1)?.output ?? '')?.[1];
  if (!id) throw new Error('no worker was started');
  return id;
}

function heldWorker(result: string) {
  const held = gate();
  const provider = new FakeProvider();
  const complete = provider.complete.bind(provider);
  provider.complete = async (request, signal) => {
    if (!isWorker('', request)) return complete(request, signal);
    await Promise.race([held.opened, new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('stopped'))))]);
    const reply = await complete(request, signal);
    return { ...reply, content: [{ type: 'text', text: result }], stopReason: 'end_turn' };
  };
  return { provider, open: held.open };
}

describe.concurrent('a background worker', () => {
  it('leaves its parent free, reports its status, and wakes the parent once with its result', async ({ expect }) => {
    const { provider, open } = heldWorker('three sources agree');
    const { api } = await startInProcess(makeHome(), provider);
    const { Pip } = await enlist(api, 'Pip', 'Quill');
    expect((await Pip!.send(spawn('Research', 'find sources'))).status).toBe('idle');
    const id = await startedWorker(Pip!);
    await Pip!.send('are you there?');
    expect(await Pip!.reply()).toBe('ok');
    await Pip!.send(call('check_subagent', { id }));
    expect(await Pip!.reply()).toContain('Research: running');
    expect((await workersOf(api, Pip!))[0]).toMatchObject({ id, title: 'Research', status: 'running' });

    open();
    const woken = await turnWith(Pip!, 'three sources agree');
    expect(woken.from).toEqual({ kind: 'subagent', id, title: 'Research', status: 'completed' });
    await Pip!.send(call('check_subagent', { id }));
    expect(await Pip!.reply()).toContain('Research: completed\n\nthree sources agree');
    expect((await turnsOf(Pip!)).filter(({ from }) => from?.kind === 'subagent')).toHaveLength(1);
    const { sessions } = await api.call<{ sessions: unknown[] }>('GET', '/v1/sessions');
    expect(sessions).toHaveLength(2);
  });

  it('works for a chat without a Bot, such as one from the iPhone', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const chat = await Session.create(api);
    await chat.send(spawn('Look', 'look around'));
    expect((await turnWith(chat, 'The background worker "Look"')).from).toMatchObject({ kind: 'subagent', status: 'completed' });
  });

  it('gets new instructions before its next step', async ({ expect }) => {
    const reading = gate();
    const steered = gate();
    let steering = '';
    const provider = new Cast(async ({ who, heard, results, request }) => {
      if (request.system.startsWith('Review one Skydocked action.')) {
        return JSON.stringify(ordinary);
      }
      if (isWorker(heard, request)) {
        if (steering) return `steered: ${steering}`;
        if (heard.includes('New instructions')) {
          steering = heard.split('started you:\n')[1] ?? '';
          return { tool: 'write_file', input: { path: 'sources.txt', content: 'Notes' } };
        }
        reading.open();
        await steered.opened;
        return { tool: 'list_files', input: {} };
      }
      if (who === 'Pip' && results.length === 0 && heard.includes('begin')) return { tool: 'spawn_subagent', input: { title: 'Job', task: 'work' } };
      if (heard.includes('steer ')) return { tool: 'message_subagent', input: { id: heard.split('steer ')[1], message: 'use only primary sources' } };
      return 'fine';
    });
    const { api } = await startInProcess(makeHome(), provider);
    const { Pip } = await enlist(api, 'Pip', 'Quill');
    await Pip!.send('begin');
    const id = await startedWorker(Pip!);
    await reading.opened;
    await Pip!.send(`steer ${id}`);
    steered.open();
    await turnWith(Pip!, 'steered: use only primary sources');
    const worker = new Session(api, (await workersOf(api, Pip!))[0]!.sessionId);
    expect((await worker.events()).filter(({ kind }) => kind === 'turn_steered')).toHaveLength(1);
    expect(await turnsOf(worker)).toHaveLength(1);
    const review = provider.scenes.find(scene => scene.request.system.startsWith('Review one Skydocked action.'));
    expect(review?.heard).toContain('sources.txt');
    expect(review?.heard).not.toContain('use only primary sources');
  });

  it('goes on in a new turn when new instructions arrive during its last answer', async ({ expect }) => {
    const answering = gate();
    const sent = gate();
    const provider = new Cast(async ({ heard, results, request }) => {
      if (isWorker(heard, request)) {
        if (heard.includes('also check the dates')) return 'dates checked';
        answering.open();
        await sent.opened;
        return 'first answer';
      }
      if (results.length === 0 && heard.includes('begin')) return { tool: 'spawn_subagent', input: { title: 'Job', task: 'work' } };
      if (results.length === 0 && heard.includes('steer ')) return { tool: 'message_subagent', input: { id: heard.split('steer ')[1], message: 'also check the dates' } };
      return 'fine';
    });
    const { api } = await startInProcess(makeHome(), provider);
    const { Pip } = await enlist(api, 'Pip', 'Quill');
    await Pip!.send('begin');
    await answering.opened;
    await Pip!.send(`steer ${await startedWorker(Pip!)}`);
    sent.open();
    await turnWith(Pip!, 'dates checked');
    expect((await turnsOf(Pip!)).filter(({ from }) => from?.kind === 'subagent')).toHaveLength(1);
  });

  it('can be stopped by its parent, which hears of it once and without a turn of its own', async ({ expect }) => {
    const { api } = await startInProcess(makeHome(), heldWorker('never').provider);
    const { Pip } = await enlist(api, 'Pip', 'Quill');
    await Pip!.send(spawn('Research', 'find sources'));
    const id = await startedWorker(Pip!);
    await Pip!.send(call('stop_subagent', { id }));
    expect(await Pip!.reply()).toBe('the worker is stopped');
    await Pip!.send(call('stop_subagent', { id }));
    expect(await Pip!.reply()).toBe('the worker had already ended: stopped');
    await Pip!.send(call('message_subagent', { id, message: 'go on' }));
    expect((await Pip!.results()).at(-1)).toMatchObject({ status: 'error', output: expect.stringContaining('not running any more') });
    const turns = await turnsOf(Pip!);
    expect(turns).toHaveLength(4);
    expect(turns.filter(({ context }) => context.includes('background worker Research'))).toHaveLength(1);
  });

  it('can be stopped by the user, which wakes its parent, and a second stop changes nothing', async ({ expect }) => {
    const { api } = await startInProcess(makeHome(), heldWorker('never').provider);
    const { Pip } = await enlist(api, 'Pip', 'Quill');
    await Pip!.send(spawn('Research', 'find sources'));
    const id = await startedWorker(Pip!);
    const stop = async () => (await api.call<{ subagent: { status: string } }>('POST', `/v1/subagents/${id}/stop`, {})).subagent.status;
    expect(await stop()).toBe('stopped');
    expect((await turnWith(Pip!, 'The background worker "Research"')).from).toMatchObject({ status: 'stopped' });
    expect(await stop()).toBe('stopped');
    expect(await turnsOf(Pip!)).toHaveLength(2);
    await expect(api.call('POST', '/v1/subagents/nobody/stop', {})).rejects.toThrow('404');
  });

  it('tells its parent when it fails', async ({ expect }) => {
    const provider = new Cast(({ heard, results, request }) => {
      if (isWorker(heard, request)) throw new Error('the model is down');
      return results.length === 0 && heard.includes('begin') ? { tool: 'spawn_subagent', input: { title: 'Job', task: 'work' } } : 'fine';
    });
    const { api } = await startInProcess(makeHome(), provider);
    const { Pip } = await enlist(api, 'Pip', 'Quill');
    await Pip!.send('begin');
    const woken = await turnWith(Pip!, 'the model is down');
    expect(woken.from).toMatchObject({ kind: 'subagent', status: 'failed' });
  });

  it('cannot start workers of its own or reach the worker of another chat', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
    await Pip!.send(spawn('Outer', spawn('Inner', 'work')));
    const woken = await turnWith(Pip!, 'The background worker "Outer"');
    expect(woken.text).toContain('a background worker cannot start another one');
    const [outer] = await workersOf(api, Pip!);
    await Quill!.send(call('check_subagent', { id: outer!.id }));
    expect((await Quill!.results())[0]).toMatchObject({ status: 'error', output: expect.stringContaining('in this conversation') });
  });

  it('finishes after a restart, keeps its result, and never tells its parent twice', async ({ expect }) => {
    const home = makeHome();
    const first = await startInProcess(home, heldWorker('never').provider);
    const bots = await enlist(first.api, 'Pip', 'Quill');
    await bots.Pip!.send(spawn('Research', 'find sources'));
    const id = await startedWorker(bots.Pip!);
    await first.daemon.stop();

    const { provider, open } = heldWorker('found after a restart');
    open();
    const second = await startInProcess(home, provider);
    await turnWith(rejoin(second.api, bots).Pip!, 'found after a restart');
    await second.daemon.stop();

    const third = await startInProcess(home);
    const { Pip } = rejoin(third.api, bots);
    await Pip!.send(call('check_subagent', { id }));
    expect(await Pip!.reply()).toContain('Research: completed\n\nfound after a restart');
    expect((await turnsOf(Pip!)).filter(({ from }) => from?.kind === 'subagent')).toHaveLength(1);
  });

  it('does not go on after its Bot is deleted, also with new instructions waiting', async ({ expect }) => {
    const { api } = await startInProcess(makeHome(), heldWorker('never').provider);
    const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
    await Pip!.send(spawn('Research', 'find sources'));
    const id = await startedWorker(Pip!);
    await Pip!.send(call('message_subagent', { id, message: 'look further' }));
    await syncBots(api, { Quill: Quill! });
    const [worker] = await until('the worker to stop', async () => {
      const workers = await workersOf(api, Pip!);
      return workers[0]?.status === 'stopped' && workers;
    });
    expect(await turnsOf(new Session(api, worker!.sessionId))).toHaveLength(1);
    expect((await turnsOf(Pip!)).filter(({ from }) => from?.kind === 'subagent')).toEqual([]);
  });

  it('sends no notification of its own except for an approval, and links to its Bot keep the chat', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const { Pip } = await enlist(api, 'Pip', 'Quill');
    await Pip!.send(spawn('Writer', call('write_file', { path: 'a.txt', content: 'a' })));
    const [worker] = await until('the approval', async () => {
      const workers = await workersOf(api, Pip!);
      return workers[0]?.approvals.length === 1 && workers;
    });
    const link = () => api.call<{ sessionId: string }>('GET', '/v1/notifications/bots/bot-pip');
    expect((await link()).sessionId).toBe(Pip!.id);
    const session = new Session(api, worker!.sessionId);
    await session.decideNext('approve');
    await turnWith(Pip!, 'wrote 1 bytes to a.txt');
    const kindsOf = async (of: Session) => {
      const events = await of.events();
      return events.flatMap((event) => alertFor(event, () => events.filter(({ seq }) => seq <= event.seq))?.kind ?? []);
    };
    expect(await kindsOf(session)).toEqual(['approval']);
    expect(await kindsOf(Pip!)).toEqual(['reply', 'reply']);
    expect((await link()).sessionId).toBe(Pip!.id);
  });

  it('stays listed while its question waits, and tells its parent what came of the answer', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    const { Pip } = await enlist(api, 'Pip', 'Quill');
    const input = { questions: [{ id: 'way', prompt: 'Which way?', options: [{ id: 'train', label: 'Train' }] }] };
    await Pip!.send(spawn('Asker', call('ask_question', input)));
    const waiting = await until('the question', async () => {
      const [worker] = await workersOf(api, Pip!);
      return worker?.status === 'completed' && worker.cards.length === 1 && worker;
    });
    expect(waiting.cards).toMatchObject([{ kind: 'question', sessionId: waiting.sessionId, questions: input.questions }]);
    const reports = async () => (await turnsOf(Pip!)).filter(({ from }) => from?.kind === 'subagent' && from.id === waiting.id);
    await until('the first report', async () => (await reports()).length === 1);
    const add = closeLater(openDatabase(join(home.path, 'agentd.sqlite'))).prepare(`INSERT INTO subagents (id, parent_session, call_id, session_id, title, chain_id, status, created_at, finished_at)
      VALUES (@id, @parent, @id, @id, 'Later', 'chain', 'completed', '2026-01-01', '2026-01-01')`);
    for (let index = 0; index < 20; index++) add.run({ id: `later-${index}`, parent: Pip!.id });
    expect((await workersOf(api, Pip!)).map(({ id }) => id)).toContain(waiting.id);

    await Pip!.settled();
    await api.call('POST', `/v1/sessions/${waiting.sessionId}/question-cards/${waiting.cards[0]!.callId}`, { state: 'answered', answers: [{ questionId: 'way', optionIds: ['train'] }] });
    const [, answered] = await until('the second report', async () => {
      const all = await reports();
      return all.length === 2 && all;
    });
    expect(answered?.text).toContain('ok');
    expect((await workersOf(api, Pip!)).flatMap(({ cards }) => cards)).toEqual([]);
  });

  it.for([
    { state: 'answered', answers: [{ questionId: 'way', optionIds: ['train'] }] },
    { state: 'dismissed' },
  ])('does not wake a deleted Bot when its worker question is $state', async (settlement, { expect }) => {
    const { api } = await startInProcess(makeHome());
    const bots = await enlist(api, 'Pip', 'Quill');
    const input = { questions: [{ id: 'way', prompt: 'Which way?', options: [{ id: 'train', label: 'Train' }] }] };
    await bots.Pip!.send(spawn('Asker', call('ask_question', input)));
    const waiting = await until('the question', async () => {
      const [worker] = await workersOf(api, bots.Pip!);
      return worker?.status === 'completed' && worker.cards.length === 1 && worker;
    });
    await turnWith(bots.Pip!, 'The background worker "Asker"');
    await bots.Pip!.settled();
    await syncBots(api, { Quill: bots.Quill! });
    expect((await workersOf(api, bots.Pip!))[0]?.cards).toEqual([]);

    const turns = (await turnsOf(bots.Pip!)).length;
    expect(await api.call('POST', `/v1/sessions/${waiting.sessionId}/question-cards/${waiting.cards[0]!.callId}`, settlement))
      .toMatchObject({ result: 'settled', card: settlement });
    await new Session(api, waiting.sessionId).settled();
    await bots.Quill!.send('hello');
    expect((await turnsOf(bots.Pip!)).length).toBe(turns);
  });

  it('shows the approval it waits for', async () => {
    const { api } = await startInProcess(makeHome());
    const { Pip } = await enlist(api, 'Pip', 'Quill');
    await Pip!.send(spawn('Writer', call('write_file', { path: 'a.txt', content: 'a' })));
    const [worker] = await until('the approval', async () => {
      const workers = await workersOf(api, Pip!);
      return workers[0]?.approvals.length === 1 && workers;
    });
    await new Session(api, worker!.sessionId).decideNext('approve');
    await turnWith(Pip!, 'wrote 1 bytes to a.txt');
  });
});
