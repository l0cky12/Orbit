import { join } from 'node:path';
import { describe, it } from 'vitest';
import type { ApiClient } from '../src/client.js';
import { openDatabase } from '../src/db.js';
import { EventLog } from '../src/events.js';
import { mentioned } from '../src/multi-agent/mentions.js';
import type { RoomSummary, RoomView } from '../src/multi-agent/rooms.js';
import type { Provider } from '../src/provider.js';
import { Secrets } from '../src/secrets.js';
import { Cast, enlist, gate, quietRoom, readRoom, syncBots } from './cast.js';
import { closeLater, makeHome, Session, startInProcess, until, type Home } from './helpers.js';

const say = (api: ApiClient, room: RoomView, text: string, id?: string) => api.call<{ result: string }>('POST', `/v1/rooms/${room.id}/messages`, { text, ...(id && { id }) });
const lines = ({ messages }: RoomView) => messages.map(({ kind, authorName, text }) => (kind === 'note' ? `* ${text}` : `${authorName}: ${text}`));

const question = { questions: [{ id: 'way', prompt: 'Which way?', options: [{ id: 'train', label: 'Train' }, { id: 'bus', label: 'Bus' }] }] };

async function openRoom(provider: Provider, home: Home = makeHome()) {
  const { api, daemon } = await startInProcess(home, provider);
  const bots = await enlist(api, 'Pip', 'Quill', 'Marlow');
  const { room } = await api.call<{ room: RoomView }>('POST', '/v1/rooms', { title: 'Launch', members: ['bot-pip', 'bot-quill', 'bot-marlow'] });
  return { api, daemon, bots, room, home };
}

describe('mentioned', () => {
  const bots = [{ id: 'bot-1', name: 'Pip' }, { id: 'bot-2', name: 'Pip Two' }, { id: 'bot-3', name: 'Chief of Staff' }, { id: 'bot-4', name: 'Zoë' }];
  it.for([
    ['@Pip look', ['bot-1']],
    ['ask @pip two, please', ['bot-2']],
    ['@Chief of Staff and @Pip', ['bot-1', 'bot-3']],
    ['(@bot-4) or @zoë?', ['bot-4']],
    ['mail me@Pip.example or @Pipeline', []],
    ['Pip without a sign', []],
  ] as const)('finds the Bots in %s', ([text, ids], { expect }) => expect(mentioned(text, bots).map(({ id }) => id)).toEqual(ids));
});

describe.concurrent('a group room', () => {
  it('rejects ambiguous names and routes an explicit selection to just that member', async ({ expect }) => {
    const { api, room, bots } = await openRoom(new Cast(() => 'Here'));
    await api.call('PUT', '/v1/agents', { agents: Object.entries(bots).map(([name, { id }]) => ({
      id: `bot-${name.toLowerCase()}`, name: name === 'Quill' ? 'PIP' : name, instructions: 'Respond', sessionId: id,
    })) });
    await expect(say(api, room, '@Pip hello')).rejects.toThrow(/More than one Bot/);
    await expect(say(api, room, 'only @pip respond')).rejects.toThrow(/More than one Bot/);
    await expect(say(api, room, 'Only Pip respond')).rejects.toThrow(/More than one Bot/);
    await say(api, room, '@bot-quill hello');
    const result = await quietRoom(api, room.id);
    expect(result.messages.map(({ authorId }) => authorId)).toEqual([null, 'bot-quill']);
    expect(mentioned('@bot-pip @bot-quill', result.members).map(({ id }) => id)).toEqual(['bot-pip', 'bot-quill']);
  });

  it('refuses a removed recipient instead of asking everyone left in the room', async ({ expect }) => {
    const { api, room } = await openRoom(new Cast(() => 'Here'));
    await api.call('PATCH', `/v1/rooms/${room.id}`, { members: ['bot-quill', 'bot-marlow'], replyMode: 'everyone' });
    const before = await readRoom(api, room.id);
    for (const text of ['@Pip please review', '@bot-pip hello', '@Quill and @Pip please review', '@bot-00000000-0000-4000-8000-000000000001 hello']) {
      await expect(say(api, room, text)).rejects.toThrow(/not in this room/);
    }
    expect((await readRoom(api, room.id)).messages).toEqual(before.messages);
  });

  it('keeps the selected ID when the next word completes another name', async ({ expect }) => {
    const { api, room, bots } = await openRoom(new Cast(() => 'Here'));
    await api.call('PUT', '/v1/agents', { agents: Object.entries(bots).map(([name, { id }]) => ({
      id: `bot-${name.toLowerCase()}`, name: name === 'Quill' ? 'Pip May' : name, instructions: 'Respond', sessionId: id,
    })) });
    await say(api, room, '@bot-pip May I get the report?');
    expect((await quietRoom(api, room.id)).messages.map(({ authorId }) => authorId)).toEqual([null, 'bot-pip']);
  });

  it('lists current seats, last messages and request IDs in room order', async ({ expect }) => {
    const secret = 'room-secret-for-test';
    const { api, room, home } = await openRoom(new Cast(() => 'fine'), makeHome({}, { KEY: secret }));
    const list = () => api.call<{ rooms: RoomSummary[] }>('GET', '/v1/rooms').then(({ rooms }) => rooms);
    expect(await list()).toEqual([{ id: room.id, title: room.title, createdAt: room.createdAt, replyMode: 'auto', speakerId: null, members: room.members, lastMessage: null }]);

    const { room: second } = await api.call<{ room: RoomView }>('POST', '/v1/rooms', { title: 'Second', members: ['bot-quill', 'bot-pip'] });
    await api.call('PATCH', `/v1/rooms/${room.id}`, { members: ['bot-marlow', 'bot-quill', 'bot-pip'] });
    const [pip, quill, marlow] = room.members;
    if (!pip || !quill || !marlow) throw new Error('expected three room seats');
    const db = closeLater(openDatabase(join(home.path, 'agentd.sqlite')));
    const log = new EventLog(db, new Secrets({}));

    // Write a snapshot from before the secret was known, without waking the seats.
    db.transaction(() => {
      db.prepare('UPDATE rooms SET created_at = ?').run(room.createdAt);
      db.prepare('UPDATE rooms SET title = ? WHERE id = ?').run(`Launch ${secret}`, room.id);
      db.prepare('UPDATE agents SET name = ? WHERE id = ?').run(`Pip ${secret}`, pip.id);
      db.prepare('INSERT INTO room_members (room_id, agent_id, session_id, position) VALUES (?, ?, ?, ?)').run(room.id, 'missing-bot', 'missing-seat', -1);
      const started = { kind: 'turn_started', turnId: 'turn', text: 'work', context: '' } as const;
      log.append(pip.sessionId, [started]);
      log.append(quill.sessionId, [started, { kind: 'tool_call', turnId: 'turn', callId: 'write', tool: 'write_file', input: {}, access: 'needs_approval' }]);
      log.append(marlow.sessionId, [{ ...started, voiceCall: 'offline' }, { kind: 'turn_ended', turnId: 'turn', status: 'completed', reason: '' }]);
      db.prepare(`INSERT INTO agent_inbox (id, dedupe_key, session_id, kind, text, wakes, chain_id, created_at)
        VALUES ('queued', 'queued', ?, 'room', 'work', 1, 'request', ?)`).run(marlow.sessionId, room.createdAt);
      const message = db.prepare('INSERT INTO room_messages (id, room_id, kind, author_id, author_name, text, chain_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      message.run('previous', room.id, 'user', null, 'You', 'work', 'previous', room.createdAt);
      message.run('reply', room.id, 'agent', pip.id, `Pip ${secret}`, secret, `request-${secret}`, room.createdAt);
      message.run('latest', second.id, 'user', null, 'You', 'hello', 'latest', room.createdAt);
    })();

    const [firstSummary, secondSummary] = await list();
    expect(firstSummary).toEqual({
      id: room.id, title: 'Launch [redacted:KEY]', createdAt: room.createdAt, replyMode: 'auto', speakerId: null,
      members: [
        { ...marlow, status: 'running' },
        { ...quill, status: 'waiting_approval', turnId: 'turn', runs: [{ sessionId: quill.sessionId, turnId: 'turn', requestId: 'turn', status: 'waiting_approval' }] },
        { ...pip, name: 'Pip [redacted:KEY]', status: 'running', turnId: 'turn', runs: [{ sessionId: pip.sessionId, turnId: 'turn', requestId: 'turn', status: 'running' }] },
      ],
      lastMessage: { seq: 2, id: 'reply', kind: 'agent', authorId: pip.id, authorName: 'Pip [redacted:KEY]', text: '[redacted:KEY]', requestId: 'request-[redacted:KEY]', at: room.createdAt },
    });
    expect(secondSummary).toEqual({
      id: second.id, title: second.title, createdAt: room.createdAt, replyMode: 'auto', speakerId: null,
      members: second.members.map((member) => member.id === pip.id ? { ...member, name: 'Pip [redacted:KEY]' } : member),
      lastMessage: { seq: 3, id: 'latest', kind: 'user', authorId: null, authorName: 'You', text: 'hello', at: room.createdAt },
    });
    const detail = await readRoom(api, room.id);
    expect(detail.members).toEqual(firstSummary?.members);
    expect(detail.lastMessage).toEqual(firstSummary?.lastMessage);
  });

  it('sends a message to each Bot it names, with what it missed', async ({ expect }) => {
    const provider = new Cast(({ who }) => `${who} here`);
    const { api, room } = await openRoom(provider);
    await say(api, room, '@Pip hello all');
    expect(lines(await quietRoom(api, room.id))).toEqual(['You: @Pip hello all', 'Pip: Pip here']);
    await say(api, room, '@Quill and @marlow, report');
    const after = await until('both answers', async () => {
      const now = await readRoom(api, room.id);
      return now.messages.length === 5 && now;
    });
    expect(lines(after).slice(3).sort()).toEqual(['Marlow: Marlow here', 'Quill: Quill here']);
    expect(provider.heardBy('Pip')).toHaveLength(1);
    const heard = provider.heardBy('Quill')[0];
    expect(heard).toContain('{"from":"the user","text":"@Pip hello all"}');
    expect(heard).toContain('{"from":"Pip","text":"Pip here"}');
    expect(heard).toContain('You are Quill in the group room "Launch" with the user and @Pip, @Marlow.');
  });

  it('passes the turn between Bots by name, and stops when nobody is named', async ({ expect }) => {
    const { api, room } = await openRoom(new Cast(({ who }) => (who === 'Pip' ? '@Quill please check this' : 'Checked, all good')));
    await say(api, room, '@Pip prepare the launch');
    await until('the second Bot', async () => (await readRoom(api, room.id)).messages.length === 3);
    expect(lines(await quietRoom(api, room.id))).toEqual(['You: @Pip prepare the launch', 'Pip: @Quill please check this', 'Quill: Checked, all good']);
  });

  it('ends an endless exchange after the hop budget, survives a restart, and still answers the user', async ({ expect }) => {
    const home = makeHome();
    const endless = () => new Cast(({ who, heard }) => (heard.includes('calm down') ? 'Quiet now' : who === 'Pip' ? '@Quill your turn' : '@Pip your turn'));
    const { api, room, daemon } = await openRoom(endless(), home);
    await say(api, room, '@Pip talk');
    const full = await until('the guard', async () => {
      const now = await readRoom(api, room.id);
      return now.messages.at(-1)?.kind === 'note' && now;
    });
    expect(full.messages.filter(({ kind }) => kind === 'agent')).toHaveLength(7);
    expect(lines(full).at(-1)).toContain('answered each other 6 times');
    await daemon.stop();

    const { api: again } = await startInProcess(home, endless());
    const restored = await readRoom(again, room.id);
    expect(lines(restored)).toEqual(lines(full));
    expect(restored.members.map(({ name }) => name)).toEqual(['Pip', 'Quill', 'Marlow']);
    await say(again, restored, '@Pip calm down');
    expect(lines(await until('an answer', async () => {
      const now = await readRoom(again, room.id);
      return now.messages.at(-1)?.text === 'Quiet now' && now;
    })).at(-1)).toBe('Pip: Quiet now');
  });

  it('counts the hops of a chain that a restart interrupts', async ({ expect }) => {
    const home = makeHome();
    const third = gate();
    let turns = 0;
    const first = await openRoom(new Cast(async ({ who, signal }) => {
      if (++turns === 3) {
        third.open();
        await new Promise((_, reject) => signal.addEventListener('abort', reject));
      }
      return who === 'Pip' ? '@Quill your turn' : '@Pip your turn';
    }), home);
    await say(first.api, first.room, '@Pip talk');
    await third.opened;
    await first.daemon.stop();
    const { api } = await startInProcess(home, new Cast(({ who }) => (who === 'Pip' ? '@Quill your turn' : '@Pip your turn')));
    const full = await until('the guard', async () => {
      const now = await readRoom(api, first.room.id);
      return now.messages.at(-1)?.kind === 'note' && now;
    });
    expect(full.messages.filter(({ kind }) => kind === 'agent')).toHaveLength(7);
  });

  it('takes a repeated message once', async ({ expect }) => {
    const provider = new Cast(() => 'fine');
    const { api, room } = await openRoom(provider);
    const results = await Promise.all([say(api, room, '@Pip hello', 'm1'), say(api, room, '@Pip hello', 'm1')]);
    expect(results.map(({ result }) => result).sort()).toEqual(['duplicate', 'posted']);
    expect(lines(await quietRoom(api, room.id))).toEqual(['You: @Pip hello', 'Pip: fine']);
    expect(provider.scenes).toHaveLength(1);
  });

  it('refuses the id of a message in another room', async ({ expect }) => {
    const { api, room } = await openRoom(new Cast(() => 'fine'));
    const { room: other } = await api.call<{ room: RoomView }>('POST', '/v1/rooms', { title: 'Other', members: ['bot-quill', 'bot-pip'] });
    await say(api, room, '@Pip hello', 'm1');
    await expect(say(api, other, 'hello', 'm1')).rejects.toThrow('409: this id belongs to another message');
  });

  it('answers a second mention before the first Bot is released', async ({ expect }) => {
    const release = gate();
    const provider = new Cast(async ({ who }) => {
      if (who === 'Pip') await release.opened;
      return who === 'Pip' ? 'Sunny' : 'Three sources';
    });
    const { api, room } = await openRoom(provider);
    try {
      await say(api, room, '@Pip weather', 'weather');
      await until('Pip started', () => provider.heardBy('Pip').length === 1);
      await say(api, room, '@Quill research', 'research');
      const early = await until('Quill answered', async () => {
        const now = await readRoom(api, room.id);
        return now.messages.at(-1)?.text === 'Three sources' && now;
      });
      expect(early.members[0]?.status).toBe('running');
      expect(early.messages.at(-1)?.requestId).toBe('research');
      expect(lines(early)).toEqual(['You: @Pip weather', 'You: @Quill research', 'Quill: Three sources']);
    } finally {
      release.open();
    }
    const done = await quietRoom(api, room.id);
    expect(lines(done).at(-1)).toBe('Pip: Sunny');
    expect(done.messages.at(-1)?.requestId).toBe('weather');
    expect(provider.scenes).toHaveLength(2);
  });

  it('keeps a failed request separate from a successful reply', async ({ expect }) => {
    const { api, room } = await openRoom(new Cast(({ who }) => {
      if (who === 'Pip') throw new Error('weather unavailable');
      return 'found sources';
    }));
    await Promise.all([say(api, room, '@Pip weather', 'weather'), say(api, room, '@Quill research', 'research')]);
    const done = await quietRoom(api, room.id);
    expect(done.messages.find(({ kind }) => kind === 'note')).toMatchObject({ authorName: 'Pip', requestId: 'weather' });
    expect(done.messages.find(({ kind }) => kind === 'agent')).toMatchObject({ text: 'found sources', requestId: 'research' });
  });

  it('stops one approval without interrupting another Bot or its own next turn', async ({ expect }) => {
    const { api, room } = await openRoom(new Cast(({ who }) => ({ tool: 'write_file', input: { path: who, content: 'a' } })));
    await say(api, room, '@Pip write', 'first');
    await say(api, room, '@Quill write', 'second');
    const waiting = await until('both approvals', async () => {
      const now = await readRoom(api, room.id);
      return now.approvals.length === 2 && now;
    });
    const pip = waiting.members[0]!;
    expect(pip.turnId).toBeTruthy();
    const stop = () => api.call('POST', `/v1/sessions/${pip.sessionId}/stop`, { turnId: pip.turnId });
    await say(api, room, '@Pip next');
    await stop();
    const after = await until('next approval', async () => {
      const now = await readRoom(api, room.id);
      return now.approvals.length === 2 && now.members[0]?.turnId !== pip.turnId && now;
    });
    expect(after.messages.at(-1)).toMatchObject({ kind: 'note', requestId: 'first', text: 'Pip was stopped.' });
    expect(after.approvals.find(({ agentId }) => agentId === 'bot-quill')).toEqual(waiting.approvals.find(({ agentId }) => agentId === 'bot-quill'));
    expect(await stop()).toEqual({ result: 'not_running' });
    expect((await readRoom(api, room.id)).approvals).toHaveLength(2);
    await api.call('POST', `/v1/rooms/${room.id}/stop`, {});
  });

  it.for([0, 1, 2, 3, 4])('delivers concurrent posts once in room order to both busy Bots with %i early replies', async (early, { expect }) => {
    const release = gate();
    let replies = 0;
    const provider = new Cast(async ({ heard }) => {
      if (heard.endsWith('hold') || replies++ >= early) await release.opened;
      return 'ok';
    });
    const { api, room } = await openRoom(provider);
    await say(api, room, '@Quill @Pip hold');
    await until('both busy', () => provider.scenes.length === 2);
    await Promise.all(['one', 'two'].map((text) => say(api, room, '@Quill @Pip ' + text)));
    const messages = await until('early replies', async () => {
      const { messages } = await readRoom(api, room.id);
      return messages.filter(({ kind }) => kind === 'agent').length === early && messages;
    }).finally(release.open);
    const posted = messages.filter(({ kind }) => kind === 'user').map(({ text }) => text);
    await quietRoom(api, room.id);
    for (const name of ['Quill', 'Pip']) {
      expect(provider.heardBy(name).map((heard) => heard.split('\n').at(-1))).toEqual(posted);
    }
  });

  it('gives a Bot each message once when the end of a worker comes first', async ({ expect }) => {
    const [answering, researching] = [gate(), gate()];
    const provider = new Cast(async ({ heard, results, request }) => {
      if (JSON.stringify(request.messages[0]).includes('You are a background worker')) return researching.opened.then(() => 'worker result');
      if (results.length === 0 && heard.endsWith('begin')) return { tool: 'spawn_subagent', input: { title: 'Job', task: 'work' } };
      if (heard.endsWith('wait')) await answering.opened;
      return 'fine';
    });
    const { api, room } = await openRoom(provider);
    await say(api, room, '@Pip begin');
    await quietRoom(api, room.id);
    await say(api, room, '@Pip wait');
    await until('the busy Bot', () => provider.heardBy('Pip').some((heard) => heard.endsWith('wait')));
    researching.open();
    await until('the end of the worker', async () => (await readRoom(api, room.id)).subagents[0]?.status === 'completed');
    await say(api, room, '@Pip the last question');
    answering.open();
    await until('all answers', async () => (await readRoom(api, room.id)).messages.length === 7);
    expect(provider.heardBy('Pip').filter((heard) => heard.endsWith('the last question'))).toHaveLength(1);
  });

  it('shows an approval, stops on request and stays usable', async ({ expect }) => {
    const { api, room } = await openRoom(new Cast(({ heard }) => (heard.includes('write') ? { tool: 'write_file', input: { path: 'a.txt', content: 'a' } } : 'fine')));
    await say(api, room, '@Pip write it');
    const asking = await until('the approval', async () => {
      const now = await readRoom(api, room.id);
      return now.approvals.length === 1 && now;
    });
    expect(asking.approvals[0]).toMatchObject({ agentId: 'bot-pip', tool: 'write_file' });
    expect(asking.members[0]?.status).toBe('waiting_approval');
    await api.call('POST', `/v1/rooms/${room.id}/stop`, {});
    await until('the note', async () => lines(await readRoom(api, room.id)).at(-1) === '* Pip was stopped.');
    await say(api, room, '@Pip hello');
    await until('an answer', async () => lines(await readRoom(api, room.id)).at(-1) === 'Pip: fine');
  });

  it('shows a question, and posts what the Bot says after the answer', async ({ expect }) => {
    const { api, room } = await openRoom(new Cast(({ who, heard }) => {
      if (heard.includes('I picked')) return who === 'Pip' ? '@Quill book the train' : 'fine';
      return who === 'Pip' ? { tool: 'ask_question', input: question } : 'booked';
    }));
    await say(api, room, '@Pip plan the trip');
    const asking = await until('the question', async () => {
      const now = await readRoom(api, room.id);
      return now.messages.at(-1)?.kind === 'note' && now;
    });
    expect(lines(asking).at(-1)).toBe('* Pip asked you a question.');
    expect(asking.cards).toMatchObject([{ kind: 'question', agentId: 'bot-pip', sessionId: asking.members[0]!.sessionId, questions: [{ prompt: 'Which way?' }] }]);
    expect(asking.members.map(({ asks }) => asks)).toEqual([true, undefined, undefined]);
    const { rooms } = await api.call<{ rooms: RoomSummary[] }>('GET', '/v1/rooms');
    expect(rooms[0]?.members[0]?.asks).toBe(true);

    const [card] = asking.cards;
    const answer = { state: 'answered', answers: [{ questionId: 'way', optionIds: ['train'] }] };
    const path = `/v1/sessions/${card!.sessionId}/question-cards/${card!.callId}`;
    await api.call('POST', path, answer);
    await until('the exchange to end', async () => lines(await readRoom(api, room.id)).at(-1) === 'Quill: booked');
    expect(await api.call('POST', path, answer)).toMatchObject({ result: 'already_settled' });
    const done = await quietRoom(api, room.id);
    expect(done && lines(done).slice(-2)).toEqual(['Pip: @Quill book the train', 'Quill: booked']);
    expect(done && done.cards).toEqual([]);
    const asked = asking.messages.find(({ kind }) => kind === 'user');
    expect(done && done.messages.at(-1)?.requestId).toBe(asked?.id);
  });

  it('shows a message draft until somebody discards it', async ({ expect }) => {
    const { api, room } = await openRoom(new Cast(({ results }) => (results.length === 0 ? { tool: 'draft_external_message', input: { slack: { target: '#trip', body: 'We leave at nine' } } } : '')));
    await say(api, room, '@Pip tell the others');
    const { cards } = await until('the draft', async () => {
      const now = await readRoom(api, room.id);
      return now.cards.length === 1 && now.members.every(({ status }) => status === 'idle') && now;
    });
    expect(cards).toMatchObject([{ kind: 'draft', agentId: 'bot-pip', draftId: expect.any(String) }]);
    const draftId = cards[0]!.kind === 'draft' ? cards[0]!.draftId : '';
    await api.call('POST', `/v1/draft-cards/${draftId}/discard`, { revision: 0 });
    expect((await readRoom(api, room.id)).cards).toEqual([]);
  });

  it('stops the workers of its Bots too, which report at the next turn and wake nobody', async ({ expect }) => {
    const provider = new Cast(({ heard, results, request }) => {
      if (JSON.stringify(request.messages[0]).includes('You are a background worker')) return { tool: 'write_file', input: { path: 'a.txt', content: 'a' } };
      return results.length === 0 && heard.endsWith('begin') ? { tool: 'spawn_subagent', input: { title: 'Job', task: 'work' } } : 'fine';
    });
    const { api, room } = await openRoom(provider);
    await say(api, room, '@Pip begin');
    await until('the worker', async () => (await readRoom(api, room.id)).subagents[0]?.approvals.length === 1);
    await quietRoom(api, room.id);
    await api.call('POST', `/v1/rooms/${room.id}/stop`, {});
    const stopped = await until('the worker to stop', async () => {
      const now = await readRoom(api, room.id);
      return now.subagents[0]?.status === 'stopped' && now;
    });
    expect(stopped.members.every(({ status }) => status === 'idle')).toBe(true);
    await say(api, room, '@Pip what happened?');
    await until('an answer', async () => (await readRoom(api, room.id)).messages.length === stopped.messages.length + 2);
    expect(provider.heardBy('Pip').at(-1)).toContain('background worker Job');
  });

  it('shows every worker that runs, however many there are', async ({ expect }) => {
    const names = ['Ada', 'Ben', 'Cam', 'Dot', 'Eve'];
    const provider = new Cast(({ request }) => {
      if (JSON.stringify(request.messages[0]).includes('You are a background worker')) return { tool: 'write_file', input: { path: 'a.txt', content: 'a' } };
      const start = request.messages.findLastIndex(({ role, content }) => role === 'user' && content.some((block) => block.type === 'text' && /begin (three|two)$/.test(block.text)));
      if (start < 0) throw new Error('Missing worker batch request');
      const wanted = request.messages[start]!.content.some((block) => block.type === 'text' && block.text.endsWith('begin three')) ? 3 : 2;
      const made = request.messages.slice(start).filter(({ role }) => role === 'assistant').length;
      return made < wanted ? { tool: 'spawn_subagent', input: { title: 'Job', task: 'work' } } : 'fine';
    });
    const { api } = await startInProcess(makeHome(), provider);
    await enlist(api, ...names);
    const { room } = await api.call<{ room: RoomView }>('POST', '/v1/rooms', { title: 'Busy', members: names.map((name) => `bot-${name.toLowerCase()}`) });
    const all = names.map((name) => `@${name}`).join(' ');
    const parents = room.members.map(({ sessionId }) => new Session(api, sessionId));
    expect(parents).toHaveLength(names.length);
    for (const [batch, count] of [['three', 3], ['two', 5]] as const) {
      await say(api, room, `${all} begin ${batch}`);
      const busy = await quietRoom(api, room.id);
      const spawned: string[] = [];
      for (const parent of parents) {
        const results = await parent.results();
        expect(results).toHaveLength(count);
        for (const { status, output } of results) {
          expect(status).toBe('ok');
          expect(output).toMatch(/^started worker \S+$/);
          spawned.push(output.slice('started worker '.length));
        }
      }
      const listed = busy.subagents.map(({ id }) => id);
      expect(new Set(listed).size).toBe(names.length * count);
      expect(listed.sort()).toEqual(spawned.sort());
      expect(busy.subagents.every(({ status }) => status === 'running')).toBe(true);
    }
  });

  it('checks its members, loses a deleted Bot, and can be deleted', async ({ expect }) => {
    const { api, room, bots } = await openRoom(new Cast(({ who }) => `${who} here`));
    const create = (members: string[]) => api.call('POST', '/v1/rooms', { title: 'x', members });
    await expect(create(['bot-pip'])).rejects.toThrow('400: a room needs at least two Bots');
    await expect(create(['bot-pip', 'bot-nobody'])).rejects.toThrow('404: there is no Bot bot-nobody');
    await syncBots(api, { Quill: bots.Quill!, Marlow: bots.Marlow! });
    expect((await readRoom(api, room.id)).members.map(({ name }) => name)).toEqual(['Quill', 'Marlow']);
    await api.call('PATCH', '/v1/rooms/' + room.id, { replyMode: 'everyone' });
    await say(api, room, 'who is left?');
    expect(lines(await quietRoom(api, room.id)).slice(-2).sort()).toEqual(['Marlow: Marlow here', 'Quill: Quill here']);
    await api.call('DELETE', `/v1/rooms/${room.id}`);
    await expect(readRoom(api, room.id)).rejects.toThrow('404: there is no such room');
  });

  it('keeps the sessions of its Bots out of the list of chats', async ({ expect }) => {
    const { api, bots } = await openRoom(new Cast(() => 'fine'));
    const { sessions } = await api.call<{ sessions: { id: string }[] }>('GET', '/v1/sessions');
    expect(sessions.map(({ id }) => id).sort()).toEqual(Object.values(bots).map(({ id }) => id).sort());
  });
});
