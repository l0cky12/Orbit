import { describe, it } from 'vitest';
import type { ApiClient } from '../src/client.js';
import type { RoomView } from '../src/multi-agent/rooms.js';
import type { Provider } from '../src/provider.js';
import { Cast, enlist, gate, quietRoom, readRoom, syncBots } from './cast.js';
import { makeHome, startInProcess, until, type Home } from './helpers.js';

const say = (api: ApiClient, room: { id: string }, text: string, id?: string) => api.call<{ result: string }>('POST', `/v1/rooms/${room.id}/messages`, { text, ...(id && { id }) });
const change = (api: ApiClient, room: { id: string }, body: unknown) => api.call<{ room: RoomView }>('PATCH', `/v1/rooms/${room.id}`, body);
const linesOf = ({ messages }: Pick<RoomView, 'messages'>) => messages.map(({ kind, authorName, text }) => (kind === 'note' ? `* ${text}` : `${authorName}: ${text}`));
const answersOf = (room: RoomView, requestId: string) => room.messages.filter((message) => message.kind === 'agent' && message.requestId === requestId).map(({ authorName, text }) => `${authorName}: ${text}`);

async function openRoom(provider: Provider, home: Home = makeHome()) {
  const { api, daemon } = await startInProcess(home, provider);
  const bots = await enlist(api, 'Pip', 'Quill', 'Marlow');
  const { room } = await api.call<{ room: RoomView }>('POST', '/v1/rooms', { title: 'Launch', members: ['bot-pip', 'bot-quill', 'bot-marlow'] });
  return { api, daemon, bots, room, home };
}
const seen = <T>(api: ApiClient, room: { id: string }, what: string, check: (now: RoomView) => T | false) =>
  until(what, async () => {
    const now = await readRoom(api, room.id);
    return check(now) && now;
  });
const lastLine = (heard: string) => heard.split('\n').at(-1);

describe.concurrent('who replies in a room', () => {
  it('sends a message without a mention to every Bot, and none waits for another', async ({ expect }) => {
    const slow = gate();
    const { api, room } = await openRoom(new Cast(async ({ who }) => {
      if (who === 'Pip') await slow.opened;
      return `${who} here`;
    }));
    await change(api, room, { replyMode: 'everyone' });
    await say(api, room, 'hello', 'm1');
    const early = await seen(api, room, 'the quick Bots', (now) => answersOf(now, 'm1').length === 2);
    expect(answersOf(early, 'm1').sort()).toEqual(['Marlow: Marlow here', 'Quill: Quill here']);
    slow.open();
    expect(answersOf(await quietRoom(api, room.id), 'm1').at(-1)).toBe('Pip: Pip here');
  });

  it('starts on a second message while every Bot still works on the first', async ({ expect }) => {
    const first = gate();
    const provider = new Cast(async ({ who, heard }) => {
      if (lastLine(heard) === 'weather here?') await first.opened;
      return `${who}: ${lastLine(heard)}`;
    });
    const { api, room } = await openRoom(provider);
    await change(api, room, { replyMode: 'everyone' });
    await say(api, room, 'weather here?', 'here');
    await until('three Bots at work', () => provider.scenes.length === 3);
    await say(api, room, 'weather in New York?', 'york');
    const early = await seen(api, room, 'the second answers', (now) => answersOf(now, 'york').length === 3);
    expect(answersOf(early, 'here')).toEqual([]);
    const pip = early.members[0]!;
    expect(pip.status).toBe('running');
    expect(pip.runs).toMatchObject([{ requestId: 'here', status: 'running' }]);
    const second = provider.heardBy('Pip').find((heard) => lastLine(heard) === 'weather in New York?');
    expect(second).toContain('"text":"weather here?","status":"you are answering this in another turn"');
    first.open();
    const done = await quietRoom(api, room.id);
    expect(answersOf(done, 'here')).toHaveLength(3);
    expect(provider.scenes).toHaveLength(6);
  });

  it('remembers its own answers from another turn, and uses its first chat again when that is free', async ({ expect }) => {
    const first = gate();
    const provider = new Cast(async ({ heard }) => {
      if (lastLine(heard) === '@Pip one') await first.opened;
      return `did ${lastLine(heard)}`;
    });
    const { api, room } = await openRoom(provider);
    await say(api, room, '@Pip one', 'one');
    await until('the first turn', () => provider.scenes.length === 1);
    await say(api, room, '@Pip two', 'two');
    await seen(api, room, 'the second answer', (now) => answersOf(now, 'two').length === 1);
    first.open();
    await quietRoom(api, room.id);
    await say(api, room, '@Pip three', 'three');
    await seen(api, room, 'the third answer', (now) => answersOf(now, 'three').length === 1);
    const third = provider.scenes.at(-1)!;
    expect(third.heard).toContain('{"from":"Pip","text":"did @Pip two"}');
    expect(JSON.stringify(third.request.messages)).toContain('did @Pip one');
    expect(third.heard).not.toContain('did @Pip one');
  });

  it('makes a fourth message wait for one of three open turns, and stops them all together', async ({ expect }) => {
    const provider = new Cast(({ heard }) => (heard.endsWith('hold') ? { tool: 'write_file', input: { path: 'a', content: 'a' } } : 'fine'));
    const { api, room } = await openRoom(provider);
    for (const id of ['a', 'b', 'c', 'd']) await say(api, room, '@Pip hold', id);
    const full = await seen(api, room, 'three approvals', (now) => now.approvals.length === 3);
    expect(full.members[0]?.runs.map(({ requestId }) => requestId).sort()).toEqual(['a', 'b', 'c']);
    await api.call('POST', `/v1/rooms/${room.id}/stop`, {});
    const stopped = await seen(api, room, 'an idle room', (now) => now.members.every(({ status }) => status === 'idle') && now.messages.filter(({ kind }) => kind === 'note').length === 3);
    expect(stopped.approvals).toEqual([]);
    await say(api, room, '@Pip hello', 'e');
    await seen(api, room, 'an answer', (now) => answersOf(now, 'e').length === 1);
  });

  it('answers overlapping messages after a restart, once each', async ({ expect }) => {
    const home = makeHome();
    const stuck = new Cast(({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')))));
    const first = await openRoom(stuck, home);
    await say(first.api, first.room, '@Pip one', 'one');
    await say(first.api, first.room, '@Pip two', 'two');
    await until('both turns', () => stuck.scenes.length === 2);
    await first.daemon.stop();
    const { api } = await startInProcess(home, new Cast(({ heard }) => `did ${lastLine(heard)}`));
    const done = await seen(api, first.room, 'both answers', (now) => answersOf(now, 'one').length + answersOf(now, 'two').length === 2);
    expect([...answersOf(done, 'one'), ...answersOf(done, 'two')]).toEqual(['Pip: did @Pip one', 'Pip: did @Pip two']);
  });
});

describe.concurrent('a room where one Bot replies', () => {
  const combining = (heard: string) => heard.includes('Combine');
  const cast = (play?: (scene: { who: string; heard: string }) => string | undefined | Promise<string | undefined>) =>
    new Cast(async (scene) => (await play?.(scene)) ?? (combining(scene.heard) ? `combined ${lastLine(scene.heard)}` : `${scene.who} on ${lastLine(scene.heard)}`));

  it('turns on with a typed command, which no Bot has to answer', async ({ expect }) => {
    const provider = cast();
    const { api, room } = await openRoom(provider);
    expect(room.speakerId).toBeNull();
    await say(api, room, 'only Pip respond to me');
    const now = await readRoom(api, room.id);
    expect(now).toMatchObject({ replyMode: 'speaker', speakerId: 'bot-pip' });
    expect(linesOf(now)).toEqual(['You: only Pip respond to me', '* Only Pip replies now.']);
    await say(api, room, 'everyone respond');
    const back = await readRoom(api, room.id);
    expect(back).toMatchObject({ replyMode: 'everyone', speakerId: null });
    expect(linesOf(back).at(-1)).toBe('* Every Bot replies now.');
    expect(provider.scenes).toHaveLength(0);
  });

  it('collects the answers of the others and posts one answer', async ({ expect }) => {
    const slow = gate();
    const provider = cast(async ({ who }) => {
      if (who === 'Marlow') await slow.opened;
      return undefined;
    });
    const { api, room } = await openRoom(provider);
    await change(api, room, { speaker: 'bot-pip' });
    await say(api, room, 'weather?', 'w');
    const waiting = await seen(api, room, 'the first report', (now) => now.gathers[0]?.reports.length === 1);
    expect(waiting.gathers).toMatchObject([{ requestId: 'w', speakerId: 'bot-pip', waitingFor: ['bot-marlow'], reports: [{ authorName: 'Quill', text: 'Quill on weather?' }] }]);
    expect(answersOf(waiting, 'w')).toEqual([]);
    expect(provider.heardBy('Pip')).toEqual([]);
    slow.open();
    const done = await seen(api, room, 'one answer', (now) => answersOf(now, 'w').length > 0);
    expect(answersOf(await quietRoom(api, room.id), 'w')).toEqual(['Pip: combined weather?']);
    expect(done.gathers[0]?.reports).toHaveLength(2);
    expect(provider.heardBy('Pip')).toHaveLength(1);
    expect(provider.heardBy('Pip')[0]).toContain('{"from":"Quill","text":"Quill on weather?"}');
    expect(provider.heardBy('Pip')[0]).toContain('{"from":"Marlow","text":"Marlow on weather?"}');
    expect(provider.heardBy('Quill')[0]).toContain('Only Pip replies to the user');
  });

  it('answers the rest of the message that turns it on', async ({ expect }) => {
    const { api, room } = await openRoom(cast());
    await say(api, room, 'Only Pip respond to me. weather?', 'w');
    const done = await seen(api, room, 'an answer', (now) => answersOf(now, 'w').length > 0);
    expect(answersOf(done, 'w')).toHaveLength(1);
    expect(done.gathers[0]?.reports).toHaveLength(2);
  });

  it('keeps the answers to overlapping messages apart', async ({ expect }) => {
    const first = gate();
    const provider = cast(async ({ who, heard }) => {
      if (who === 'Quill' && lastLine(heard) === 'one') await first.opened;
      return undefined;
    });
    const { api, room } = await openRoom(provider);
    await change(api, room, { speaker: 'bot-pip' });
    await say(api, room, 'one', 'one');
    await until('the first helpers', () => provider.scenes.length === 2);
    await say(api, room, 'two', 'two');
    const early = await seen(api, room, 'the second answer', (now) => answersOf(now, 'two').length === 1);
    expect(answersOf(early, 'one')).toEqual([]);
    first.open();
    const done = await seen(api, room, 'the first answer', (now) => answersOf(now, 'one').length === 1);
    expect(done.gathers.map(({ requestId, reports }) => [requestId, reports.map(({ text }) => text).sort()])).toEqual([
      ['one', ['Marlow on one', 'Quill on one']], ['two', ['Marlow on two', 'Quill on two']],
    ]);
    const about = provider.heardBy('Pip').find((heard) => lastLine(heard) === 'one');
    expect(about).toContain('Quill on one');
    expect(about).not.toContain('Quill on two');
  });

  it('lets an @ reach another Bot for one message only', async ({ expect }) => {
    const provider = cast();
    const { api, room } = await openRoom(provider);
    await change(api, room, { speaker: 'bot-pip' });
    await say(api, room, '@Quill direct', 'd');
    const done = await seen(api, room, 'a direct answer', (now) => answersOf(now, 'd').length === 1);
    expect(answersOf(done, 'd')).toEqual(['Quill: Quill on @Quill direct']);
    expect(done.gathers).toEqual([]);
    expect(done.speakerId).toBe('bot-pip');
    expect(provider.scenes).toHaveLength(1);
  });

  it('answers without a Bot that failed or was stopped, and tells the speaker who is missing', async ({ expect }) => {
    const provider = new Cast(({ who, heard }) => {
      if (who === 'Quill') throw new Error('no signal');
      if (who === 'Marlow') return { tool: 'write_file', input: { path: 'a', content: 'a' } };
      return `combined ${lastLine(heard)}`;
    });
    const { api, room } = await openRoom(provider);
    await change(api, room, { speaker: 'bot-pip' });
    await say(api, room, 'go', 'g');
    const asking = await seen(api, room, 'an approval', (now) => now.approvals.length === 1 && now.gathers[0]?.waitingFor.length === 1);
    expect(asking.gathers[0]?.waitingFor).toEqual(['bot-marlow']);
    const [run] = asking.members[2]!.runs;
    await api.call('POST', `/v1/sessions/${run!.sessionId}/stop`, { turnId: run!.turnId });
    const done = await seen(api, room, 'an answer', (now) => answersOf(now, 'g').length === 1);
    expect(answersOf(done, 'g')).toEqual(['Pip: combined go']);
    const heard = provider.heardBy('Pip')[0];
    expect(heard).toMatch(/"from":"Quill","missing":"Quill could not answer/);
    expect(heard).toMatch(/"from":"Marlow","missing":"Marlow was stopped/);
  });

  it('waits for the answer to a question that another Bot asks the user', async ({ expect }) => {
    const provider = new Cast(({ who, heard }) => {
      if (who === 'Pip') return `combined ${lastLine(heard)}`;
      if (who === 'Quill' && !heard.includes('I picked')) return { tool: 'ask_question', input: { questions: [{ id: 'way', prompt: 'Which way?', options: [{ id: 'train', label: 'Train' }, { id: 'bus', label: 'Bus' }] }] } };
      return `${who} done`;
    });
    const { api, room } = await openRoom(provider);
    await change(api, room, { speaker: 'bot-pip' });
    await say(api, room, 'plan', 'p');
    const asking = await seen(api, room, 'the question', (now) => now.cards.length === 1 && now.members.every(({ status }) => status === 'idle'));
    expect(asking.gathers[0]?.waitingFor).toEqual(['bot-quill']);
    expect(provider.heardBy('Pip')).toEqual([]);
    const [card] = asking.cards;
    await api.call('POST', `/v1/sessions/${card!.sessionId}/question-cards/${card!.callId}`, { state: 'answered', answers: [{ questionId: 'way', optionIds: ['train'] }] });
    const done = await seen(api, room, 'an answer', (now) => answersOf(now, 'p').length === 1);
    expect(done.gathers[0]?.reports.filter(({ kind }) => kind === 'agent').map(({ text }) => text).sort()).toEqual(['Marlow done', 'Quill done']);
  });

  it('does not count what the others send to the speaker as Bots that answer each other', async ({ expect }) => {
    const names = ['Ada', 'Ben', 'Cam', 'Dot', 'Eve', 'Fay', 'Gus', 'Hal', 'Ivy'];
    const { api } = await startInProcess(makeHome(), cast());
    await enlist(api, ...names);
    const { room } = await api.call<{ room: RoomView }>('POST', '/v1/rooms', { title: 'Big', members: names.map((name) => `bot-${name.toLowerCase()}`) });
    await change(api, room, { speaker: 'bot-ada' });
    await say(api, room, 'go', 'g');
    const done = await seen(api, room, 'an answer', (now) => answersOf(now, 'g').length === 1);
    expect(done.gathers[0]?.reports).toHaveLength(8);
    expect(done.messages.filter(({ kind }) => kind === 'note')).toHaveLength(1);
  });

  it('collects again when the speaker hands work to another Bot', async ({ expect }) => {
    const provider = cast(({ who, heard }) => (who === 'Pip' && !heard.includes('checked') ? '@Quill please check' : who === 'Quill' && lastLine(heard) === '@Quill please check' ? 'checked' : undefined));
    const { api, room } = await openRoom(provider);
    await change(api, room, { speaker: 'bot-pip' });
    await say(api, room, 'go', 'g');
    const done = await seen(api, room, 'the final answer', (now) => answersOf(now, 'g').length === 2);
    expect(answersOf(done, 'g')).toEqual(['Pip: @Quill please check', 'Pip: combined go']);
    expect(done.gathers[0]?.reports.map(({ text }) => text)).toContain('checked');
  });

  it('survives a restart in the middle, and answers once', async ({ expect }) => {
    const home = makeHome();
    const quill = gate();
    const first = await openRoom(new Cast(async ({ who, signal }) => {
      if (who === 'Marlow') return 'Marlow done';
      quill.open();
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('stopped'))));
    }), home);
    await change(first.api, first.room, { speaker: 'bot-pip' });
    await say(first.api, first.room, 'go', 'g');
    await quill.opened;
    await seen(first.api, first.room, 'one report', (now) => now.gathers[0]?.reports.length === 1);
    await first.daemon.stop();
    const { api } = await startInProcess(home, cast());
    expect((await readRoom(api, first.room.id)).speakerId).toBe('bot-pip');
    await seen(api, first.room, 'an answer', (now) => answersOf(now, 'g').length === 1);
    const done = await quietRoom(api, first.room.id);
    expect(answersOf(done, 'g')).toEqual(['Pip: combined go']);
    expect(done.gathers[0]?.reports.map(({ text }) => text).sort()).toEqual(['Marlow done', 'Quill on go']);
  });

  it('stops the whole room without waking the speaker', async ({ expect }) => {
    const provider = new Cast(({ who }) => (who === 'Pip' ? 'combined' : { tool: 'write_file', input: { path: who, content: 'a' } }));
    const { api, room } = await openRoom(provider);
    await change(api, room, { speaker: 'bot-pip' });
    await say(api, room, 'go', 'g');
    await seen(api, room, 'two approvals', (now) => now.approvals.length === 2);
    await api.call('POST', `/v1/rooms/${room.id}/stop`, {});
    await seen(api, room, 'both notes', (now) => now.messages.filter(({ text }) => text.endsWith('was stopped.')).length === 2);
    await say(api, room, '@Pip hello', 'h');
    await seen(api, room, 'an answer', (now) => answersOf(now, 'h').length === 1);
    expect(provider.heardBy('Pip')).toHaveLength(1);
  });

  it('goes back to every Bot when the speaker leaves, and shows what was collected', async ({ expect }) => {
    const slow = gate();
    const provider = cast(async ({ who }) => {
      if (who === 'Marlow') await slow.opened;
      return undefined;
    });
    const { api, room, bots } = await openRoom(provider);
    await change(api, room, { speaker: 'bot-pip' });
    await say(api, room, 'go', 'g');
    await seen(api, room, 'one report', (now) => now.gathers[0]?.reports.length === 1);
    await syncBots(api, { Quill: bots.Quill!, Marlow: bots.Marlow! });
    const left = await readRoom(api, room.id);
    expect(left).toMatchObject({ replyMode: 'everyone', speakerId: null });
    expect(left.gathers).toEqual([]);
    expect(linesOf(left)).toEqual(expect.arrayContaining(['Quill: Quill on go', '* Pip left the room, so every Bot replies now.']));
    slow.open();
    const done = await seen(api, room, 'the late answer', (now) => answersOf(now, 'g').length === 2);
    expect(answersOf(done, 'g').sort()).toEqual(['Marlow: Marlow on go', 'Quill: Quill on go']);
  });

  const ask = (prompt: string) => ({ tool: 'ask_question', input: { questions: [{ id: 'q', prompt, options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] }] } });
  const answer = (api: ApiClient, card: { sessionId: string; callId: string }) =>
    api.call('POST', `/v1/sessions/${card.sessionId}/question-cards/${card.callId}`, { state: 'answered', answers: [{ questionId: 'q', optionIds: ['yes'] }] });

  it('waits for each open question on its own message, also when the Bot has no free session', async ({ expect }) => {
    const provider = new Cast(({ who, heard }) => {
      if (who === 'Pip') return `combined ${lastLine(heard)}`;
      if (who === 'Quill' && !heard.includes('I picked') && lastLine(heard) !== 'd') return ask(lastLine(heard)!);
      return `${who} done`;
    });
    const { api, room } = await openRoom(provider);
    await change(api, room, { speaker: 'bot-pip' });
    for (const id of ['a', 'b', 'c']) await say(api, room, id, id);
    const asking = await seen(api, room, 'three questions', (now) => now.cards.length === 3 && now.members.every(({ status }) => status === 'idle'));
    await say(api, room, 'd', 'd');
    const later = await seen(api, room, 'the answer to the fourth', (now) => answersOf(now, 'd').length === 1);
    expect(answersOf(later, 'a')).toEqual([]);
    expect(later.gathers.map(({ requestId, waitingFor }) => [requestId, waitingFor])).toEqual([['a', ['bot-quill']], ['b', ['bot-quill']], ['c', ['bot-quill']], ['d', []]]);
    await answer(api, asking.cards.find((card) => card.kind === 'question' && card.questions[0]?.prompt === 'a')!);
    const done = await seen(api, room, 'the answer to the first', (now) => answersOf(now, 'a').length === 1);
    expect(answersOf(done, 'a')).toEqual(['Pip: combined a']);
  });

  it('waits for the question of a background worker', async ({ expect }) => {
    const provider = new Cast(({ who, heard, results, request }) => {
      if (JSON.stringify(request.messages[0]).includes('You are a background worker')) return heard.includes('I picked') ? 'worker done' : ask('worker?');
      if (who === 'Pip') return `combined ${lastLine(heard)}`;
      if (who === 'Quill' && lastLine(heard) === 'go' && results.length === 0) return { tool: 'spawn_subagent', input: { title: 'Job', task: 'work' } };
      return `${who} done`;
    });
    const { api, room } = await openRoom(provider);
    await change(api, room, { speaker: 'bot-pip' });
    await say(api, room, 'go', 'g');
    const asking = await seen(api, room, 'the question', (now) => now.subagents[0]?.cards.length === 1 && now.subagents[0].status === 'completed' && now.members.every(({ status }) => status === 'idle'));
    expect(asking.gathers[0]?.waitingFor).toEqual(['bot-quill']);
    expect(answersOf(asking, 'g')).toEqual([]);
    await answer(api, asking.subagents[0]!.cards[0]!);
    await seen(api, room, 'one answer', (now) => answersOf(now, 'g').length > 0);
    expect(answersOf(await quietRoom(api, room.id), 'g')).toEqual(['Pip: combined go']);
  });

  it('tells the speaker about a Bot that leaves before it answered', async ({ expect }) => {
    const provider = cast(({ who }) => (who === 'Quill' ? new Promise<string>(() => {}) : undefined));
    const { api, room } = await openRoom(provider);
    await change(api, room, { speaker: 'bot-pip' });
    await say(api, room, 'go', 'g');
    await seen(api, room, 'one report', (now) => now.gathers[0]?.reports.length === 1);
    await change(api, room, { members: ['bot-pip', 'bot-marlow'] });
    await seen(api, room, 'an answer', (now) => answersOf(now, 'g').length === 1);
    expect(provider.heardBy('Pip')[0]).toContain('{"from":"Quill","missing":"Quill left the room."}');
  });

  it('shows a Bot what it sent to the speaker from another turn', async ({ expect }) => {
    const first = gate();
    const provider = cast(async ({ who, heard }) => {
      if (who === 'Quill' && lastLine(heard) === 'one') await first.opened;
      return undefined;
    });
    const { api, room } = await openRoom(provider);
    await change(api, room, { speaker: 'bot-pip' });
    await say(api, room, 'one', 'one');
    await until('the first helpers', () => provider.heardBy('Quill').length === 1);
    await say(api, room, 'two', 'two');
    await seen(api, room, 'the second answer', (now) => answersOf(now, 'two').length === 1);
    first.open();
    await seen(api, room, 'the first answer', (now) => answersOf(now, 'one').length === 1);
    await say(api, room, '@Quill three', 'three');
    await seen(api, room, 'the third answer', (now) => answersOf(now, 'three').length === 1);
    expect(provider.heardBy('Quill').at(-1)).toContain('{"from":"Quill","text":"Quill on two"}');
  });

  it('refuses a speaker that is not in the room', async ({ expect }) => {
    const { api, room } = await openRoom(cast());
    await change(api, room, { members: ['bot-pip', 'bot-quill'] });
    await expect(change(api, room, { speaker: 'bot-marlow' })).rejects.toThrow('400: this Bot is not in the room');
  });
});
