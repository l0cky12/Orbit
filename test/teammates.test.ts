import { join } from 'node:path';
import { describe, it } from 'vitest';
import { openDatabase } from '../src/db.js';
import { FakeProvider } from '../src/fake.js';
import { Cast, enlist, gate, rejoin, syncBots, turnsOf, turnWith } from './cast.js';
import { call, makeHome, Session, startInProcess, type Home } from './helpers.js';

const send = (to: string, message: string, priority: boolean) => call('send_to_agent', { to, message, priority });

/** Ends the log of a session with a segment that an older agentd could have written. */
function forgetTools(home: Home, sessionId: string) {
  const db = openDatabase(join(home.path, 'agentd.sqlite'));
  const segment = { kind: 'segment_started', system: 'an older prompt', tools: [], summary: { text: 'an older summary', through: 0 } };
  db.prepare('INSERT INTO events (session_id, kind, body, created_at) VALUES (?, ?, ?, ?)').run(sessionId, segment.kind, JSON.stringify(segment), new Date().toISOString());
  db.close();
}

describe.concurrent('send_to_agent', () => {
  it('wakes the other Bot at once with priority, and says who wrote', async ({ expect }) => {
    const provider = new FakeProvider();
    const { api } = await startInProcess(makeHome(), provider);
    const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
    await Pip!.send(send('Quill', 'please draft the notes', true));

    const turn = await turnWith(Quill!, 'please draft the notes');
    expect(turn.from).toEqual({ kind: 'teammate', id: 'bot-pip', name: 'Pip' });
    expect(turn.context).toContain('from your teammate Pip (bot-pip)');
    expect(provider.requests.some(({ system }) => system.includes('You are Quill.'))).toBe(true);
    expect(await turnsOf(Quill!)).toHaveLength(1);
  });

  it('starts a priority message after the turn that is already running', async ({ expect }) => {
    const busy = gate();
    const provider = new Cast(async ({ who, heard, results }) => {
      if (who === 'Quill' && heard.includes('long job')) await busy.opened;
      if (who === 'Pip' && results.length === 0) return { tool: 'send_to_agent', input: { to: 'bot-quill', message: 'urgent', priority: true } };
      return 'done';
    });
    const { api } = await startInProcess(makeHome(), provider);
    const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
    await Quill!.post('long job');
    await Pip!.send('go');
    expect(await turnsOf(Quill!)).toHaveLength(1);
    busy.open();
    await turnWith(Quill!, 'urgent');
    expect((await turnsOf(Quill!)).map(({ text }) => text)).toEqual(['long job', 'urgent']);
  });

  it('holds a message without priority until the next turn of the other Bot, and gives it once', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
    expect((await Pip!.send(send('bot-quill', 'when you have time', false))).status).toBe('idle');
    expect((await Pip!.results())[0]?.output).toContain('Queued. Quill gets it at the start of its next turn.');
    expect(await turnsOf(Quill!)).toEqual([]);

    await Quill!.send('hello');
    await Quill!.send('again');
    const [first, second] = await turnsOf(Quill!);
    expect(first?.context).toContain('{"from":"Pip","text":"when you have time"}');
    expect(first?.from).toBeUndefined();
    expect(second?.context).not.toContain('when you have time');
  });

  it('keeps both kinds of message over a restart and delivers each once', async ({ expect }) => {
    const home = makeHome();
    const busy = gate();
    const first = await startInProcess(home, new Cast(async ({ who, heard, results, signal }) => {
      if (who === 'Quill') await Promise.race([busy.opened, new Promise((_, reject) => signal.addEventListener('abort', reject))]);
      if (who !== 'Pip' || results.length > 0) return 'done';
      return { tool: 'send_to_agent', input: { to: 'Quill', message: heard.includes('urgent') ? 'urgent' : 'queued', priority: heard.includes('urgent') } };
    }));
    const bots = await enlist(first.api, 'Pip', 'Quill');
    await bots.Quill!.post('long job');
    await bots.Pip!.send('urgent');
    await bots.Pip!.send('later');
    await first.daemon.stop();

    const second = await startInProcess(home);
    const { Quill } = rejoin(second.api, bots);
    await turnWith(Quill!, 'urgent');
    await second.daemon.stop();

    const third = await startInProcess(home);
    const again = rejoin(third.api, bots).Quill!;
    await again.send('hello');
    const turns = await turnsOf(again);
    expect(turns.map(({ text }) => text)).toEqual(['long job', 'urgent', 'hello']);
    expect(turns.filter(({ context }) => context.includes('"text":"queued"'))).toHaveLength(1);
  });

  it('refuses itself, an unknown Bot and a conversation without a Bot', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const { Pip } = await enlist(api, 'Pip', 'Quill');
    const loner = await Session.create(api);
    for (const [session, to, why] of [
      [Pip!, 'Pip', 'a Bot cannot send a message to itself'],
      [Pip!, 'bot-pip', 'a Bot cannot send a message to itself'],
      [Pip!, 'bot-nobody', 'there is no Bot "bot-nobody". The Bots are: Pip (bot-pip), Quill (bot-quill)'],
      [loner, 'Pip', 'does not belong to a Bot'],
    ] as const) {
      await session.send(send(to, 'hi', true));
      expect((await session.results()).at(-1)).toMatchObject({ status: 'error', output: expect.stringContaining(why) });
    }
    expect(await turnsOf(Pip!)).toHaveLength(3);
  });

  it('ends an exchange that two Bots would never end', async ({ expect }) => {
    const provider = new Cast(({ who, results }) => (results.length > 0 ? 'done' : { tool: 'send_to_agent', input: { to: who === 'Pip' ? 'Quill' : 'Pip', message: 'your turn', priority: true } }));
    const { api } = await startInProcess(makeHome(), provider);
    const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
    const refusals = async () => (await Promise.all([Pip!, Quill!].map((bot) => bot.results()))).flat().filter(({ status }) => status === 'error');
    const talk = async (count: number) => {
      await Pip!.post('start');
      await expect.poll(async () => (await refusals()).length, { timeout: 20_000 }).toBe(count);
      await Promise.all([Pip!.settled(), Quill!.settled()]);
    };
    await talk(1);
    expect((await refusals())[0]?.output).toContain('woke each other 6 times');
    expect([...(await turnsOf(Pip!)), ...(await turnsOf(Quill!))]).toHaveLength(7);
    await talk(2);
    expect([...(await turnsOf(Pip!)), ...(await turnsOf(Quill!))]).toHaveLength(14);
  });

  it('drops what waits for a Bot that is deleted', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
    await Pip!.send(send('Quill', 'too late', false));
    await syncBots(api, { Pip: Pip! });
    await syncBots(api, { Pip: Pip!, Quill: Quill! });
    await Quill!.send('hello');
    expect((await turnsOf(Quill!))[0]?.context).not.toContain('too late');
  });

  it('refuses a list that gives a Bot the conversation of another', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
    await Pip!.send('hello');
    await Quill!.send('hello');
    await expect(syncBots(api, { Pip: Quill!, Quill: Pip! })).rejects.toThrow('409: this conversation belongs to another Bot');
    await Pip!.send(send('Quill', 'still here', true));
    await turnWith(Quill!, 'still here');
  });

  it('refuses to swap two chats that are still empty, so what waits reaches the right Bot', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const { Pip, Quill, Marlow } = await enlist(api, 'Pip', 'Quill', 'Marlow');
    await Pip!.send(send('Quill', 'for Quill only', false));
    await expect(syncBots(api, { Pip: Pip!, Quill: Marlow!, Marlow: Quill! })).rejects.toThrow('409: this conversation belongs to another Bot');
    await Quill!.send('hello');
    expect((await turnsOf(Quill!))[0]?.context).toContain('for Quill only');
  });

  it('takes a forked chat as the chat of a new Bot, which its teammates can wake', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
    await Pip!.send(send('Quill', 'the first draft', true));
    const { seq } = await turnWith(Quill!, 'the first draft');
    await Quill!.settled();
    const fork = new Session(api, (await api.call<{ id: string }>('POST', `/v1/sessions/${Quill!.id}/fork`, { title: 'Marlow', at: { seq } })).id);
    await syncBots(api, { Pip: Pip!, Quill: Quill!, Marlow: fork });
    await Pip!.send(send('Marlow', 'the second draft', true));
    expect((await turnWith(fork, 'the second draft')).persona).toEqual({ id: 'bot-marlow', instructions: 'You are Marlow.' });
    expect((await turnsOf(Quill!)).map(({ text }) => text)).toEqual(['the first draft']);
  });

  it('answers as the Bot when the first message names none, as one from the iPhone does', async ({ expect }) => {
    const provider = new FakeProvider();
    const { api } = await startInProcess(makeHome(), provider);
    const { Pip } = await enlist(api, 'Pip', 'Quill');
    await Pip!.send('hello');
    expect(provider.requests[0]?.system).toContain('You are Pip.');
  });

  it('gives its tools to a conversation from before them, which keeps its summary and history', async ({ expect }) => {
    const provider = new FakeProvider();
    const home = makeHome();
    const first = await startInProcess(home, provider);
    const { Pip } = await enlist(first.api, 'Pip', 'Quill');
    await Pip!.send('the first message');
    await first.daemon.stop();
    forgetTools(home, Pip!.id);

    const { api } = await startInProcess(home, provider);
    const again = new Session(api, Pip!.id);
    await again.send('the second message');
    await again.send('the third message');
    const { tools, messages } = provider.requests.at(-1)!;
    expect(tools.map(({ name }) => name)).toContain('send_to_agent');
    expect(JSON.stringify(messages)).toContain('the first message');
    expect(JSON.stringify(messages)).toContain('an older summary');
    expect((await again.events()).filter(({ kind }) => kind === 'segment_started')).toHaveLength(3);
    expect(provider.requests.every(({ allowTools }) => allowTools)).toBe(true);
  });
});

describe.concurrent('read_transcript', () => {
  it('shows what was said and which tools ran, but no arguments, output or credentials', async ({ expect }) => {
    const provider = new FakeProvider();
    const home = makeHome({}, { SHOP_TOKEN: 'shop-value-123456' });
    const { api } = await startInProcess(home, provider);
    const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
    await Quill!.send('the launch is on Friday, the key is sk-ant-abcdefgh12345678 and shop-value-123456, the old one was sk-...wxyz or ********1234');
    await Quill!.send(call('write_file', { path: 'private.txt', content: 'inside-the-file' }));
    await Quill!.approveAll();
    await Quill!.send(call('read_file', { path: 'private.txt' }));

    await Pip!.send(call('read_transcript', { agent: 'Quill' }));
    const output = (await Pip!.results())[0]?.output ?? '';
    expect(output).toContain('the launch is on Friday');
    expect(output).toContain('used write_file: ok');
    for (const hidden of ['sk-ant-', 'shop-value', 'SHOP_TOKEN', 'wxyz', '1234', '****', '[redacted']) expect(output).not.toContain(hidden);
    expect(await turnsOf(Quill!)).toHaveLength(3);
  });

  it('leaves no part of a masked key, also in the name of a Bot', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const { Pip, Quill } = await enlist(api, 'Pip', 'sk-ant-api03...wxyz').then((bots) => ({ Pip: bots.Pip!, Quill: bots['sk-ant-api03...wxyz']! }));
    await Pip.send(call('read_transcript', { agent: 'sk-ant-api03...wxyz' }));
    await Quill.send('use sk-ant-api03-abcd...wxyz or sk-ant-****wxyz, xoxb-12...wxyz, ghp_ab…wxyz or github_pat_1...wxyz');
    await Pip.send(call('read_transcript', { agent: 'sk-ant-api03...wxyz' }));
    for (const { output } of await Pip.results()) expect(output).not.toMatch(/sk-ant|wxyz/);
  });

  it('drops older entries before cutting the newest at a UTF-8 byte boundary', async ({ expect }) => {
    const provider = new Cast(({ who, results }) => {
      if (who === 'Quill') return '😀'.repeat(200);
      return results.length ? 'done' : { tool: 'read_transcript', input: { agent: 'Quill', limit: 2 } };
    });
    const { api } = await startInProcess(makeHome({ outputLimitBytes: 300 }), provider);
    const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
    await Quill!.send('older');
    await Quill!.send('second prompt');
    await Pip!.send('read');
    const output = (await Pip!.results())[0]?.output ?? '';
    expect(Buffer.byteLength(output)).toBeLessThanOrEqual(300);
    expect(output).toMatch(/😀\n\[output cut\]$/);
    expect(output).not.toMatch(/older|second prompt|�/);
  });

  it('refuses an unknown Bot and returns only the newest entries', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
    for (const text of ['one', 'two', 'three']) await Quill!.send(text);
    await Pip!.send(call('read_transcript', { agent: 'Quill', limit: 2 }));
    await Pip!.send(call('read_transcript', { agent: 'Nobody' }));
    const [newest, unknown] = await Pip!.results();
    expect(newest?.output).toContain('three');
    expect(newest?.output).not.toContain('two');
    expect(unknown).toMatchObject({ status: 'error', output: expect.stringContaining('there is no Bot "Nobody"') });
  });
});
