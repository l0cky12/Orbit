import { ordinary } from './review-fixture.js';
import { randomUUID } from 'node:crypto';
import { it } from 'vitest';
import { Cast, enlist, quietRoom, turnWith } from './cast.js';
import { call, makeHome, runEverything, Session, startInProcess } from './helpers.js';

const mail = { name: 'Mail', about: 'Drafts email replies.', instructions: 'Draft replies. Never send.' };
const create = call('create_bot', mail);
type Saved = typeof mail & { id: string; sessionId: string };
type Sync = { agents: { id: string; name: string; sessionId: string }[]; created?: Saved[] };

it('keeps a bot created in a local chat through restart and stale sync, then lets the desktop delete it', async ({ expect }) => {
  const home = makeHome();
  const { api, daemon } = await startInProcess(home);
  const { Pip } = await enlist(api, 'Pip');
  await runEverything(api);
  await Pip!.send(create);
  expect(await Pip!.results()).toMatchObject([{ status: 'ok' }]);
  const original = { id: 'bot-pip', name: 'Pip', instructions: 'You are Pip.', sessionId: Pip!.id };
  const list = await api.call<Sync>('GET', '/v1/agents');
  expect(list.agents.map(bot => bot.name)).toEqual(['Pip', 'Mail']);
  await daemon.stop();

  const { api: next } = await startInProcess(home);
  const sync = (agents: unknown[]) => next.call<Sync>('PUT', '/v1/agents', { agents });
  const stale = await sync([original]);
  expect(stale.created).toMatchObject([mail]);
  expect(await sync([original])).toEqual(stale);
  const saved = stale.created![0]!;
  expect(saved.sessionId).toBe(list.agents[1]!.sessionId);
  const chat = new Session(next, saved.sessionId);
  await chat.send('recall Never send.');
  expect(await chat.events()).toContainEqual(expect.objectContaining({ kind: 'assistant_message', content: [{ type: 'text', text: mail.instructions }] }));
  expect((await sync([original, saved])).created).toBeUndefined();
  expect((await sync([original])).agents).toEqual([list.agents[0]]);
});

it('adds the bot to Home with its own chat and leaves the original bot and permissions alone', async ({ expect }) => {
  const provider = new Cast(({ results, request }) => {
    if (!request.allowTools) return JSON.stringify(ordinary);
    if (results.length) return results[0]!;
    return request.tools.some(t => t.name === 'create_bot') ? { tool: 'create_bot', input: mail } : 'I cannot press Create.';
  });
  const { api } = await startInProcess(makeHome(), provider);
  const path = '/v1/home/profile';
  const egg = { id: 'egg', name: 'Dr. Eggbot', instructions: 'Tell the user to choose Review bot and then Create.', selection: null, profile: null };
  const initial = await api.call<{ byBot: { egg: string } }>('PUT', path, { revision: 0, bots: [egg] });
  const chat = new Session(api, initial.byBot.egg);
  await chat.send('Create a bot to draft email replies. Never send.');
  expect(await chat.results()).toMatchObject([{ status: 'ok' }]);
  expect(await api.call('GET', path)).toMatchObject({
    revision: 2,
    bots: [{ ...egg, sessionId: chat.id }, { name: mail.name, instructions: mail.instructions, selection: null,
      profile: { instructions: mail.instructions, about: mail.about, routines: [], tasks: [], computer: { state: 'asleep' } } }],
  });
  await expect(api.call('PUT', path, { revision: 1, bots: [egg] })).rejects.toThrow(/409/);
});

it('leaves the roster unchanged for a draft, a denied creation and invalid tool inputs', async ({ expect }) => {
  const { api } = await startInProcess(makeHome());
  const { Pip } = await enlist(api, 'Pip');
  const before = await api.call('GET', '/v1/agents');
  await Pip!.send('Draft a bot only.');
  await Pip!.send(create);
  await Pip!.decideNext('deny');
  await runEverything(api);
  for (const patch of [{ name: ' ' }, { instructions: 'x'.repeat(4001) }, { shared: true }]) {
    await Pip!.send(call('create_bot', { ...mail, ...patch }));
  }
  expect((await Pip!.results()).map(result => result.status)).toEqual(['denied', 'error', 'error', 'error']);
  expect(await api.call('GET', '/v1/agents')).toEqual(before);
});

it('does not create bots on a teammate wake, even with Run everything on', async ({ expect }) => {
  const provider = new Cast(({ who, results }) => {
    if (results.length) return 'Done';
    if (who === 'Pip') return { tool: 'send_to_agent', input: { to: 'Quill', message: 'Make a bot', priority: true } };
    return { tool: 'create_bot', input: mail };
  });
  const { api } = await startInProcess(makeHome(), provider);
  await runEverything(api);
  const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
  await Pip!.send('Talk to Quill');
  await turnWith(Quill!, 'Make a bot');
  expect(await Quill!.results()).toMatchObject([{ status: 'error' }]);
  expect((await api.call<Sync>('GET', '/v1/agents')).agents).toHaveLength(2);
});

it('does not duplicate a repeated request or restore a bot deleted before the desktop acknowledged it', async ({ expect }) => {
  const { api } = await startInProcess(makeHome());
  await runEverything(api);
  const { Pip } = await enlist(api, 'Pip');
  const agents = [{ id: 'bot-pip', name: 'Pip', sessionId: Pip!.id, instructions: 'You are Pip.' }];
  await Pip!.send(create);
  await Pip!.send(create);
  const sync = () => api.call<Sync>('PUT', '/v1/agents', { agents });
  const { created } = await sync();
  expect(created).toMatchObject([mail]);
  await api.call('POST', '/v1/desktop/retire-queues', { sessionIds: [created![0]!.sessionId], operationId: randomUUID() });
  expect((await sync()).agents.map(bot => bot.name)).toEqual(['Pip']);
});

it('rejects an attempted creation on an explicit draft-only request and accepts the follow-up', async ({ expect }) => {
  const provider = new Cast(({ results }) => results.length ? 'Done' : { tool: 'create_bot', input: mail });
  const { api } = await startInProcess(makeHome(), provider);
  await runEverything(api);
  const { Pip } = await enlist(api, 'Pip');
  await Pip!.send('Draft a bot only.');
  await Pip!.send('Just draft an email bot.');
  await Pip!.send('Show me a proposal. Do not create it yet.');
  expect((await api.call<Sync>('GET', '/v1/agents')).agents).toHaveLength(1);
  await Pip!.send('Create it now. Never make it send email.');
  expect((await Pip!.results()).map(result => result.status)).toEqual(['error', 'error', 'error', 'ok']);
});

it('tells the desktop about bots created in a room until the first saved sync', async ({ expect }) => {
  const provider = new Cast(({ results }) => results.length ? 'Done' : { tool: 'create_bot', input: mail });
  const { api } = await startInProcess(makeHome(), provider);
  await runEverything(api);
  const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
  const { room } = await api.call<{ room: { id: string } }>('POST', '/v1/rooms', { title: 'Plan', members: ['bot-pip', 'bot-quill'] });
  await api.call('POST', `/v1/rooms/${room.id}/messages`, { text: '@Pip create a bot for drafting emails.' });
  await quietRoom(api, room.id);
  expect(await api.call('GET', '/v1/rooms')).toMatchObject({ pendingBots: true });
  const agents = [
    { id: 'bot-pip', sessionId: Pip!.id, name: 'Pip', instructions: 'You are Pip.' },
    { id: 'bot-quill', sessionId: Quill!.id, name: 'Quill', instructions: 'You are Quill.' },
  ];
  const { created } = await api.call<Sync>('PUT', '/v1/agents', { agents });
  expect(created).toMatchObject([mail]);
  await api.call('PUT', '/v1/agents', { agents: [...agents, ...created!] });
  expect(await api.call('GET', '/v1/rooms')).not.toHaveProperty('pendingBots');
});
