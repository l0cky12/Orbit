import { join } from 'node:path';
import { it, vi } from 'vitest';
import type { ApiClient } from '../src/client.js';
import { openDatabase } from '../src/db.js';
import type { RoomView } from '../src/multi-agent/rooms.js';
import { Cast, enlist, gate, quietRoom, readRoom, type Scene } from './cast.js';
import { makeHome, startInProcess, until } from './helpers.js';
import { delta, sse, startServer } from './model-server.js';

const roles = { Writer: 'Draft announcements.', Weather: 'Check forecasts and rain.', Editor: 'Edit drafts for clarity.' };
const question = 'Will it rain in Austin tomorrow?';

async function specialists(api: ApiClient) {
  const bots = await enlist(api, ...Object.keys(roles));
  await api.call('PUT', '/v1/agents', {
    agents: Object.entries(roles).map(([name, role]) => ({
      id: 'bot-' + name.toLowerCase(), name, instructions: `You are ${name}. ${role}`, sessionId: bots[name]!.id,
    })),
  });
}

const create = async (api: ApiClient, members = ['writer', 'weather', 'editor']) =>
  (await api.call<{ room: RoomView }>('POST', '/v1/rooms', { title: 'Launch', members: members.map((id) => 'bot-' + id) })).room;
const post = (api: ApiClient, room: RoomView, text: string, id?: string) =>
  api.call<{ result: string }>('POST', `/v1/rooms/${room.id}/messages`, { text, id });

it('routes an unaddressed forecast request to the specialist regardless of room order', async ({ expect }) => {
  const model = new Cast(({ who, request, heard }) => {
    if (request.allowTools) return who + ' answered';
    const { bots } = JSON.parse(heard) as { bots: { id: number; role: string }[] };
    return JSON.stringify({ responders: bots.filter(({ role }) => role.includes('forecasts')).map(({ id }) => id) });
  });
  const { api } = await startInProcess(makeHome(), model);
  await specialists(api);
  for (const order of [['writer', 'weather', 'editor'], ['editor', 'writer', 'weather'], ['weather', 'editor', 'writer']]) {
    const room = await create(api, order);
    await post(api, room, question);
    const result = await quietRoom(api, room.id);
    expect(result.messages.filter(({ kind }) => kind === 'agent').map(({ authorName }) => authorName)).toEqual(['Weather']);
  }
  expect(model.scenes.filter(({ request }) => !request.allowTools)).toHaveLength(3);
});

type Input = {
  bots: { name: string; id: number; role: string }[];
  recent: { from: string; text: string }[];
  message: string;
};
const input = (scene: Scene) => JSON.parse(scene.heard) as Input;
const select = (scene: Scene, ...names: string[]) =>
  JSON.stringify({ responders: input(scene).bots.filter(({ name }) => names.includes(name)).map(({ id }) => id) });
const authors = (room: RoomView) => room.messages.filter(({ kind }) => kind === 'agent').map(({ authorName }) => authorName);
const routes = (model: Cast) => model.scenes.filter(({ request }) => !request.allowTools);

async function setup(decide: (scene: Scene) => string | Promise<string>, home = makeHome()) {
  const model = new Cast((scene) => scene.request.allowTools ? scene.who + ' answered' : decide(scene));
  const { api, daemon } = await startInProcess(home, model);
  await specialists(api);
  const room = await create(api);
  return { api, daemon, model, room, home };
}

it('defaults to Auto, switches reply modes and lets mentions override each mode for one message', async ({ expect }) => {
  const { api, room, model } = await setup((scene) => select(scene, 'Weather'));
  const change = async (body: unknown) => (await api.call<{ room: RoomView }>('PATCH', '/v1/rooms/' + room.id, body)).room;
  const replies = async (text: string, id: string) => {
    await post(api, room, text, id);
    const done = await quietRoom(api, room.id);
    return done.messages.filter((message) => message.kind === 'agent' && message.requestId === id).map(({ authorName }) => authorName).sort();
  };
  expect(room).toMatchObject({ replyMode: 'auto', speakerId: null });
  expect(await replies(question, 'auto')).toEqual(['Weather']);
  expect(await change({ speaker: null })).toMatchObject({ replyMode: 'everyone', speakerId: null });
  expect(await replies('@Editor review', 'named')).toEqual(['Editor']);
  expect(await replies(question, 'all')).toEqual(['Editor', 'Weather', 'Writer']);
  expect(await change({ replyMode: 'speaker', speaker: 'bot-writer' })).toMatchObject({ replyMode: 'speaker', speakerId: 'bot-writer' });
  expect(await replies('@Editor @Weather review', 'pair')).toEqual(['Editor', 'Weather']);
  expect(await replies(question, 'group')).toEqual(['Writer']);
  expect((await readRoom(api, room.id)).gathers).toMatchObject([{ requestId: 'group', speakerId: 'bot-writer', reports: [{}, {}] }]);
  expect(routes(model)).toHaveLength(1);
  expect(await change({ replyMode: 'auto' })).toMatchObject({ replyMode: 'auto', speakerId: null });
  expect(await replies('@Writer review', 'direct')).toEqual(['Writer']);
  expect(await replies(question, 'again')).toEqual(['Weather']);
  expect(routes(model)).toHaveLength(2);
  for (const invalid of [{ replyMode: 'speaker' }, { replyMode: 'everyone', speaker: 'bot-writer' }, { replyMode: 'other' }]) {
    await expect(change(invalid)).rejects.toThrow('400');
  }
  expect((await readRoom(api, room.id)).replyMode).toBe('auto');
});

it('lets the same Bot answer another Auto request while its first turn is running', async ({ expect, onTestFinished }) => {
  const first = gate();
  onTestFinished(first.open);
  const model = new Cast(async (scene) => {
    if (!scene.request.allowTools) return select(scene, 'Weather');
    if (scene.heard.endsWith(question)) await first.opened;
    return scene.who + ' answered';
  });
  const { api } = await startInProcess(makeHome(), model);
  await specialists(api);
  const room = await create(api);
  await post(api, room, question, 'austin');
  await until('Weather to start the first answer', () => model.heardBy('Weather').length === 1);
  await post(api, room, 'What about tomorrow in Dallas?', 'dallas');
  const early = await until('the second answer', async () => {
    const now = await readRoom(api, room.id);
    return now.messages.some((message) => message.requestId === 'dallas') && now;
  });
  expect(early.members.find(({ name }) => name === 'Weather')?.runs).toMatchObject([{ requestId: 'austin' }]);
  expect(authors(early)).toEqual(['Weather']);
  first.open();
  const done = await quietRoom(api, room.id);
  expect(done.messages.filter(({ kind }) => kind === 'agent').map(({ requestId }) => requestId)).toEqual(['dallas', 'austin']);
  expect(routes(model)).toHaveLength(2);
});

it('keeps a pending Auto decision and a later Speaker request separate when the mode changes', async ({ expect }) => {
  const release = gate();
  const { api, room, model } = await setup(async (scene) => {
    await release.opened;
    return select(scene, 'Weather');
  });
  await post(api, room, question, 'forecast');
  await until('choosing', () => routes(model).length === 1);
  await post(api, room, 'Only Writer respond to me');
  await post(api, room, 'Draft the announcement', 'draft');
  await api.call('PATCH', '/v1/rooms/' + room.id, { replyMode: 'auto' });
  expect(await readRoom(api, room.id)).toMatchObject({ routing: true, replyMode: 'auto', gathers: [{ requestId: 'draft' }] });
  release.open();
  const done = await quietRoom(api, room.id);
  expect(done.messages.filter(({ kind }) => kind === 'agent')).toMatchObject([
    { requestId: 'forecast', authorName: 'Weather' }, { requestId: 'draft', authorName: 'Writer' },
  ]);
  expect(done.gathers[0]?.reports.map(({ authorName }) => authorName).sort()).toEqual(['Editor', 'Weather']);
  expect(routes(model)).toHaveLength(1);
});

it('upgrades saved speakers and persists Everyone and Auto across restarts', async ({ expect }) => {
  const { home, daemon, room, api } = await setup(() => '');
  const other = await create(api);
  await daemon.stop();
  const db = openDatabase(join(home.path, 'agentd.sqlite'));
  try {
    db.exec('DROP TABLE room_speakers; CREATE TABLE room_speakers (room_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL) STRICT');
    db.prepare('INSERT INTO room_speakers VALUES (?, ?)').run(room.id, 'bot-writer');
  } finally {
    db.close();
  }
  const upgraded = await startInProcess(home);
  expect(await readRoom(upgraded.api, room.id)).toMatchObject({ replyMode: 'speaker', speakerId: 'bot-writer' });
  expect((await readRoom(upgraded.api, other.id)).replyMode).toBe('auto');
  await upgraded.api.call('PATCH', '/v1/rooms/' + room.id, { replyMode: 'auto' });
  await post(upgraded.api, other, 'Everyone respond');
  await upgraded.daemon.stop();
  const restarted = await startInProcess(home);
  expect(await readRoom(restarted.api, room.id)).toMatchObject({ replyMode: 'auto', speakerId: null });
  expect(await readRoom(restarted.api, other.id)).toMatchObject({ replyMode: 'everyone', speakerId: null });
});

it('bypasses selection for direct requests, including repeated, mixed, and multiple mentions', async ({ expect }) => {
  const { api, model, room } = await setup((scene) => select(scene, 'Weather'));
  await post(api, room, '@WRITER, @writer @bot-writer ' + question);
  expect(authors(await quietRoom(api, room.id))).toEqual(['Writer']);
  await post(api, room, '@Editor @Ghost @Writer @editor ' + question);
  expect(authors(await quietRoom(api, room.id)).slice(1).sort()).toEqual(['Editor', 'Writer']);
  expect(routes(model)).toHaveLength(0);
  await post(api, room, '@Ghost ' + question);
  expect(authors(await quietRoom(api, room.id)).at(-1)).toBe('Weather');
  expect(routes(model)).toHaveLength(1);
});

it('gives the selector only the roles and recent redacted conversation of this room, with no tools', async ({ expect }) => {
  const secret = 'secret-in-a-room-8273';
  const { api, model, room } = await setup((scene) => select(scene, 'Writer'), makeHome({}, { KEY: secret }));
  const other = await create(api);
  await post(api, other, '@Weather unrelated discussion');
  await quietRoom(api, other.id);
  const { agents } = await api.call<{ agents: { id: string; name: string; sessionId: string }[] }>('GET', '/v1/agents');
  await api.call('PUT', '/v1/agents', {
    agents: agents.map((agent) => ({ ...agent, instructions: `You are ${agent.name}. private details`, about: roles[agent.name as keyof typeof roles] })),
  });
  await api.call('PATCH', '/v1/rooms/' + room.id, { members: ['bot-writer', 'bot-editor'] });
  await post(api, room, '@Writer first draft ' + secret);
  await quietRoom(api, room.id);
  await post(api, room, 'Make that shorter. ' + secret);
  expect(authors(await quietRoom(api, room.id))).toEqual(['Writer', 'Writer']);
  const scene = routes(model)[0]!;
  expect(scene.request).toMatchObject({ tools: [], allowTools: false });
  expect(scene.request.messages).toHaveLength(1);
  expect(input(scene)).toEqual({
    bots: [{ name: 'Editor', id: 1, role: roles.Editor }, { name: 'Writer', id: 2, role: roles.Writer }],
    recent: [{ from: 'You', text: '@Writer first draft [redacted:KEY]' }, { from: 'Writer', text: 'Writer answered' }],
    message: 'Make that shorter. [redacted:KEY]',
  });
  const sent = JSON.stringify(scene.request);
  for (const value of [secret, 'private details', 'unrelated discussion', 'Weather', room.id, ...agents.flatMap(({ id, sessionId }) => [id, sessionId])]) {
    expect(sent).not.toContain(value);
  }
});

it('can continue a revision, change subject, and give separate work to two specialists', async ({ expect }) => {
  const { api, room, model } = await setup((scene) => {
    const { recent, message } = input(scene);
    if (message === 'Shorter please') return select(scene, recent.at(-1)!.from);
    if (message === question) return select(scene, 'Weather');
    return select(scene, 'Writer', 'Editor');
  });
  await post(api, room, '@Writer write a brief');
  await quietRoom(api, room.id);
  await post(api, room, 'Shorter please');
  await quietRoom(api, room.id);
  await post(api, room, question);
  expect(authors(await quietRoom(api, room.id))).toEqual(['Writer', 'Writer', 'Weather']);
  await post(api, room, 'Draft a press release and separately edit the invitation', 'both');
  const replies = (await quietRoom(api, room.id)).messages.filter(({ requestId }) => requestId === 'both');
  expect(replies.map(({ authorName }) => authorName).sort()).toEqual(['Editor', 'Writer']);
  expect(routes(model)).toHaveLength(3);
});

it('rejects malformed or untrusted selections as a whole and recovers with a direct mention', async ({ expect }) => {
  const invalid = ['extra text', '{}', '{"responders":[]}', '{"responders":[1,99]}', '{"responders":[2,2]}', '{"responders":["1"]}', '{"responders":[1],"reply":"bad"}'];
  let i = 0;
  const { api, room, model } = await setup(() => {
    if (i === invalid.length) throw new Error('unavailable, provider internals');
    return invalid[i]!;
  });
  for (; i <= invalid.length; i++) {
    await post(api, room, question, 'failed-' + i);
    const settled = await quietRoom(api, room.id);
    expect(settled.lastMessage).toMatchObject({ kind: 'note', requestId: 'failed-' + i, text: expect.stringContaining('@') });
    expect(settled.lastMessage?.text).not.toContain('provider internals');
  }
  expect(model.scenes.every(({ request }) => !request.allowTools)).toBe(true);
  await post(api, room, '@Weather ' + question);
  expect(authors(await quietRoom(api, room.id))).toEqual(['Weather']);
});

it('expires a stalled provider, releases capacity and ignores its eventual decision', async ({ expect, onTestFinished }) => {
  const release = gate();
  const { api, room, model } = await setup(async (scene) => {
    if (input(scene).message !== question) return select(scene, 'Editor');
    await release.opened;
    return select(scene, 'Weather');
  }, makeHome({ chatConcurrency: 1 }));
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout;
  const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => ms === 15_000 ? deadline.signal : timeout(ms));
  onTestFinished(() => {
    spy.mockRestore();
    release.open();
  });
  await post(api, room, question);
  await until('selector', () => routes(model).length === 1);
  deadline.abort();
  spy.mockRestore();
  expect((await quietRoom(api, room.id)).lastMessage?.kind).toBe('note');
  expect(routes(model)[0]?.signal.aborted).toBe(true);
  await post(api, room, 'Please edit this draft');
  expect(authors(await quietRoom(api, room.id))).toEqual(['Editor']);
  expect(routes(model).map((scene) => input(scene).message)).toEqual([question, 'Please edit this draft']);
  release.open();
  await post(api, room, '@Writer final');
  expect(authors(await quietRoom(api, room.id))).toEqual(['Editor', 'Writer']);
});

it('keeps each seat in order behind a single durable selection and lets another room proceed', async ({ expect }) => {
  const release = gate();
  const { api, room, model } = await setup(async (scene) => {
    if (input(scene).message === 'first') await release.opened;
    return select(scene, 'Writer');
  });
  const other = await create(api);
  const results = await Promise.all([post(api, room, 'first', 'one'), post(api, room, 'first', 'one')]);
  expect(results.map(({ result }) => result).sort()).toEqual(['duplicate', 'posted']);
  await post(api, room, '@Writer second', 'two');
  await post(api, room, 'third', 'three');
  const waiting = await readRoom(api, room.id);
  expect(waiting.routing).toBe(true);
  expect(waiting.members.every(({ status }) => status === 'idle')).toBe(true);
  expect(routes(model)).toHaveLength(1);
  await post(api, other, 'separate');
  expect(authors(await quietRoom(api, other.id))).toEqual(['Writer']);
  expect(authors(await readRoom(api, room.id))).toEqual([]);
  release.open();
  const done = await quietRoom(api, room.id);
  expect(done.messages.filter(({ kind }) => kind === 'agent').map(({ requestId }) => requestId)).toEqual(['one', 'two', 'three']);
  expect(routes(model).map((scene) => input(scene).message)).toEqual(['first', 'separate', 'third']);
  expect(input(routes(model)[2]!).recent.map(({ text }) => text)).toEqual(['first', '@Writer second']);
  expect(model.heardBy('Writer')[1]).not.toContain('second');
  expect(model.heardBy('Writer')[2]).not.toContain('third');
  expect((await post(api, room, 'duplicate', 'one')).result).toBe('duplicate');
  expect(routes(model)).toHaveLength(3);
});

it('cancels active and queued decisions on stop or deletion without waking any Bot', async ({ expect }) => {
  const release = gate();
  const { api, room, model } = await setup(async (scene) => {
    await release.opened;
    return select(scene, 'Weather');
  });
  await post(api, room, question);
  await post(api, room, 'also this');
  await post(api, room, '@Writer queued');
  await until('routing', () => routes(model).length > 0);
  await api.call('POST', '/v1/rooms/' + room.id + '/stop', {});
  expect(routes(model)[0]?.signal.aborted).toBe(true);
  expect((await readRoom(api, room.id)).routing).toBeUndefined();
  const second = await create(api);
  await post(api, second, question);
  await until('routing again', () => routes(model).length === 2);
  await api.call('DELETE', '/v1/rooms/' + second.id);
  expect(routes(model)[1]?.signal.aborted).toBe(true);
  release.open();
  await post(api, room, '@Editor after stop');
  expect(authors(await quietRoom(api, room.id))).toEqual(['Editor']);
  expect(model.scenes).toHaveLength(3);
});

it('never delivers a stale decision to a removed and re-added Bot', async ({ expect }) => {
  const release = gate();
  const { api, room, model } = await setup(async (scene) => {
    await release.opened;
    return select(scene, 'Weather');
  });
  await post(api, room, question);
  await until('routing', () => routes(model).length === 1);
  await api.call('PATCH', '/v1/rooms/' + room.id, { members: ['bot-writer', 'bot-editor'] });
  await api.call('PATCH', '/v1/rooms/' + room.id, { members: ['bot-weather', 'bot-writer', 'bot-editor'] });
  release.open();
  expect((await quietRoom(api, room.id)).lastMessage?.kind).toBe('note');
  await post(api, room, question);
  expect(authors(await quietRoom(api, room.id))).toEqual(['Weather']);
  expect(model.heardBy('Weather')).toHaveLength(1);
});

it('does not send history through a seat removed while waiting for model capacity', async ({ expect }) => {
  const release = gate();
  const { api, room, model } = await setup(async (scene) => {
    await release.opened;
    return select(scene, 'Weather');
  }, makeHome({ chatConcurrency: 1 }));
  await post(api, room, 'occupy the model slot');
  await until('routing', () => routes(model).length === 1);
  const other = await create(api);
  await post(api, other, question);
  expect((await readRoom(api, other.id)).routing).toBe(true);
  // Editor is the first stable ID and would provide the model for this decision.
  await api.call('PATCH', '/v1/rooms/' + other.id, { members: ['bot-weather', 'bot-writer'] });
  release.open();
  expect((await quietRoom(api, other.id)).lastMessage?.kind).toBe('note');
  expect(routes(model)).toHaveLength(1);
  await post(api, other, '@Weather ' + question);
  expect(authors(await quietRoom(api, other.id))).toEqual(['Weather']);
});

it('retries an interrupted decision after restart and delivers the request only once', async ({ expect }) => {
  const release = gate();
  const first = await setup(async (scene) => {
    await release.opened;
    return select(scene, 'Editor');
  });
  const { room, home } = first;
  await post(first.api, room, question, 'resumed');
  await until('routing', () => routes(first.model).length > 0);
  await first.daemon.stop();
  expect(routes(first.model)[0]?.signal.aborted).toBe(true);
  const second = new Cast((scene) => scene.request.allowTools ? 'Done' : select(scene, 'Weather'));
  const { api } = await startInProcess(home, second);
  release.open();
  expect((await post(api, room, question, 'resumed')).result).toBe('duplicate');
  const result = await quietRoom(api, room.id);
  expect(result.messages).toHaveLength(2);
  expect(authors(result)).toEqual(['Weather']);
  expect(routes(second)).toHaveLength(1);
  expect(second.heardBy('Weather')).toHaveLength(1);
});

it('upgrades existing Home descriptions without a roster edit and keeps legacy instructions usable', async ({ expect }) => {
  const first = await setup(() => '');
  const { home, room } = first;
  await first.daemon.stop();
  const db = openDatabase(join(home.path, 'agentd.sqlite'));
  try {
    db.exec('ALTER TABLE agents DROP COLUMN about');
    db.prepare('INSERT INTO home_profile (singleton, revision, preferences) VALUES (1, 1, ?)').run(JSON.stringify({
      'bot-weather': { about: 'Local radar reports', tasks: ['private'] }, 'bot-editor': null,
    }));
  } finally {
    db.close();
  }
  const model = new Cast((scene) => scene.request.allowTools ? 'Done' : select(scene, 'Weather'));
  const { api } = await startInProcess(home, model);
  await post(api, room, question);
  expect(authors(await quietRoom(api, room.id))).toEqual(['Weather']);
  const { bots } = input(routes(model)[0]!);
  expect(bots.find((bot) => bot.name === 'Weather')?.role).toBe('Local radar reports');
  expect(bots.find((bot) => bot.name === 'Editor')?.role).toContain(roles.Editor);
  expect(JSON.stringify(bots)).not.toContain('private');
});

it('keeps instructions from a different provider out of selection and uses the chosen Bot’s own model', async ({ expect }) => {
  const { api, model, room } = await setup((scene) => select(scene, 'Weather'));
  const { agents } = await api.call<{ agents: { id: string; name: string; sessionId: string }[] }>('GET', '/v1/agents');
  await api.call('PUT', '/v1/agents', {
    agents: agents.map((agent) => ({
      ...agent, instructions: 'You are ' + agent.name + '. private to ' + agent.name,
      ...(agent.name === 'Editor' && { selection: { provider: 'anthropic' } }),
      ...(agent.name === 'Weather' && { selection: { provider: 'fake' }, about: roles.Weather }),
    })),
  });
  await post(api, room, question);
  const done = await quietRoom(api, room.id);
  expect(done.lastMessage).toMatchObject({ authorName: 'Weather', text: 'ok' });
  expect(routes(model)).toHaveLength(1);
  expect(routes(model)[0]?.heard).not.toContain('private to Editor');
  expect(routes(model)[0]?.heard).toContain(roles.Weather);
  expect(model.heardBy('Weather')).toHaveLength(0);
});

it('uses instruction excerpts only for Bots with the same provider and account selection', async ({ expect }) => {
  const server = await startServer(sse(delta({ content: '{"responders":[1]}' }, 'stop')), sse(delta({ content: 'Done' }, 'stop')));
  const { api } = await startInProcess(makeHome({ providers: [{ kind: 'ollama', baseURL: server.url, model: 'local' }] }));
  const sessions = await enlist(api, 'Editor', 'Weather', 'Writer', 'Research');
  const accounts = { Editor: 'primary', Weather: crypto.randomUUID(), Writer: 'primary', Research: undefined };
  await api.call('PUT', '/v1/agents', {
    agents: Object.entries(accounts).map(([name, account]) => ({
      id: 'bot-' + name.toLowerCase(), name, sessionId: sessions[name]!.id,
      instructions: name + ' instructions', selection: { provider: 'ollama', account },
    })),
  });
  const room = await create(api, ['editor', 'weather', 'writer', 'research']);
  await post(api, room, 'Review this draft');
  expect(authors(await quietRoom(api, room.id))).toEqual(['Editor']);
  const sent = JSON.stringify(server.received[0]?.body);
  expect(sent).toContain('Editor instructions');
  expect(sent).toContain('Writer instructions');
  expect(sent).not.toContain('Weather instructions');
  expect(sent).not.toContain('Research instructions');
});

it('skips selection when only one member remains', async ({ expect }) => {
  const { api, room, model } = await setup(() => '');
  const { agents } = await api.call<{ agents: { id: string; name: string; sessionId: string }[] }>('GET', '/v1/agents');
  const weather = agents.find(({ name }) => name === 'Weather')!;
  await api.call('PUT', '/v1/agents', { agents: [{ ...weather, instructions: 'You are Weather.' }] });
  await post(api, room, question);
  expect(authors(await quietRoom(api, room.id))).toEqual(['Weather']);
  expect(routes(model)).toHaveLength(0);
});
