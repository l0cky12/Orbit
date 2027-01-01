import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mcpFolder } from '../src/config.js';
import { RateLimited } from '../src/provider.js';
import { it, expect, vi } from 'vitest';
import { ChatTasks } from '../src/chat-tasks.js';
import { Cast, client, enlist, gate } from './cast.js';
import { call, makeHome, runEverything, Session, startInProcess, until } from './helpers.js';
import type { AgentEvent } from '../src/events.js';

it('merges by arrival, binds quoted and natural replies, and shows a reply only its own topic', async () => {
  const held = gate();
  const cast = new Cast(async ({ heard, signal }) => {
    if (heard.includes('T3')) await Promise.race([held.opened, new Promise((resolve) => signal.addEventListener('abort', resolve))]);
    return heard.includes('Find') ? 'Vault PDFs: plan.pdf' : 'Done';
  });
  const { api } = await startInProcess(makeHome(), cast);
  const { Ember: root } = await enlist(api, 'Ember');
  const { send, done } = client(api, root!);
  try {
    await send('thread', 'Start a T3 thread');
    await until('held provider', () => cast.scenes.length === 1);
    await Promise.all([send('files', 'Find vault PDFs'), send('forecast', 'Tomorrow weather')]);
    await Promise.all([done('files'), done('forecast')]);
    expect((await root!.events()).some((e) => e.kind === 'turn_ended' && e.turnId === 'thread')).toBe(false);
    expect((await api.call<{ sessions: unknown[] }>('GET', '/v1/sessions')).sessions).toHaveLength(1);
    expect(await send('files', 'Find vault PDFs')).toEqual({ result: 'duplicate' });
    await send('export', 'Export those PDFs');
    await done('export');
    const input = JSON.stringify(cast.scenes.at(-1)?.request.messages);
    expect(input).toContain('plan.pdf');
    expect(input).toMatch(/Start a T3 thread.*still being worked on/);
    expect(cast.scenes.every((s) => s.who === 'Ember')).toBe(true);
    const events = await root!.events();
    const seq = events.find((e) => e.kind === 'assistant_message' && e.turnId === 'forecast')!.seq;
    await send('friday', 'What about Friday?', seq);
    await done('friday');
    expect(JSON.stringify(cast.scenes.at(-1)?.request.messages)).toContain('Tomorrow weather');
    await send('repeat', 'Do that again');
    await done('repeat');
    const tasks = (await root!.events()).flatMap((e) => (e.kind === 'turn_started' && ['forecast', 'repeat'].includes(e.turnId) ? [e.task?.id] : []));
    expect(new Set(tasks).size).toBe(1);
    const start = events.find((e) => e.kind === 'turn_started' && e.turnId === 'thread')!;
    await send('later', 'Add a note', start.seq);
    expect(cast.scenes).toHaveLength(6);
    held.open();
    await done('later');
    const order = (await root!.events()).flatMap((e) => (e.kind === 'turn_ended' ? [e.turnId] : []));
    expect(order.slice(-2)).toEqual(['thread', 'later']);
  } finally {
    held.open();
  }
});

const write = (path: string, content: string) => call('write_file', { path, content });
const started = (e: AgentEvent) => e.kind === 'turn_started';

it('reads topics only when needed and shares one lookup across clarification, ranking and Stop', async ({ onTestFinished }) => {
  const { api } = await startInProcess(makeHome());
  const root = (await enlist(api, 'Ember')).Ember!;
  const { send, done } = client(api, root);
  const lookup = vi.spyOn(ChatTasks.prototype as unknown as { topics: ChatTasks['topics'] }, 'topics');
  onTestFinished(() => lookup.mockRestore());

  await send('a', write('apples', 'red'));
  await send('b', write('pears', 'green'));
  await until('two approvals', async () => (await root.view()).approvals.length === 2);
  const first = (await root.events()).find((e) => e.kind === 'turn_started' && e.turnId === 'a')!;
  lookup.mockClear();
  await send('standalone', 'Find three good headphones for travel and compare how long each battery lasts');
  await done('standalone');
  await send('queued', '> apples\n\nContinue editing', first.seq);
  expect(lookup).not.toHaveBeenCalled();

  await send('ambiguous', 'Stop');
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(await root.events()).toContainEqual(
    expect.objectContaining({
      kind: 'chat_pending',
      turnId: 'ambiguous',
      clarify: expect.objectContaining({ prompt: 'Which request should I stop?', labels: [expect.any(String), expect.any(String)] }),
    }),
  );
  lookup.mockClear();
  // A question is not a choice, so this also falls through to ranking.
  await send('targeted', 'Stop apples?');
  await done('a');
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(await root.events()).toContainEqual(expect.objectContaining({ kind: 'chat_cancel', turnId: 'queued' }));
  expect((await root.view()).approvals).toHaveLength(1);
  await send('stale', 'Stop', first.seq);
  expect(await root.events()).toContainEqual(expect.objectContaining({ turnId: 'stale', notice: 'That request has already ended.' }));
  await api.stopTurn(root.id, 'b');
});

it('keeps both approvals, detects stale writes, and restores a busy continuation after restart', async () => {
  const home = makeHome({ chatConcurrency: 1 });
  const first = await startInProcess(home);
  const root = (await enlist(first.api, 'Ember')).Ember!;
  const { send, done } = client(first.api, root);
  await send('a', write('note.md', 'first'));
  await send('b', write('note.md', 'second'));
  await until('two approvals', async () => (await root.view()).approvals.length === 2);
  await send('fast', 'Weather');
  await done('fast');
  const starts = (await root.events()).filter(started);
  await send('after', 'Continue editing', starts[0]!.seq);
  await first.daemon.stop();
  const { api } = await startInProcess(home);
  const restored = new Session(api, root.id);
  const after = client(api, restored);
  expect(await after.send('a', write('note.md', 'first'))).toEqual({ result: 'duplicate' });
  const cards = (await restored.view()).approvals;
  expect(cards).toHaveLength(2);
  expect(cards.every((card) => card.sessionId === root.id)).toBe(true);
  const calls = (await restored.events()).filter((e) => e.kind === 'tool_call');
  const forTurn = (id: string) => calls.find((c) => c.turnId === id)!.callId;
  await restored.decide(forTurn('a'), 'approve');
  await after.done('after');
  expect(home.read('note.md')).toBe('first');
  expect((await restored.view()).approvals).toHaveLength(1);
  await restored.decide(forTurn('b'), 'approve');
  await after.done('b');
  expect(home.read('note.md')).toBe('first');
  expect(await restored.results()).toContainEqual(expect.objectContaining({ status: 'error', output: expect.stringContaining('file changed') }));
});

it('stops only the targeted request and rejects stale Stop while other approvals remain live', async () => {
  const home = makeHome();
  const { api } = await startInProcess(home);
  const root = (await enlist(api, 'Ember')).Ember!;
  const { send, done } = client(api, root);
  for (const id of ['a', 'b', 'c', 'd']) await send(id, write(id, id));
  await until('four approvals', async () => (await root.view()).approvals.length === 4);
  await send('stop', 'Stop');
  expect((await root.view()).approvals).toHaveLength(4);
  await api.stopTurn(root.id, 'a');
  await done('a');
  await api.stopTurn(root.id, 'a');
  expect((await root.view()).approvals).toHaveLength(3);
  const calls = (await root.events()).filter((e) => e.kind === 'tool_call');
  for (const c of calls) if (c.turnId !== 'a') await root.decide(c.callId, c.turnId === 'b' ? 'deny' : 'approve');
  await Promise.all(['b', 'c', 'd'].map(done));
  expect(['a', 'b', 'c', 'd'].map(home.read)).toEqual([null, null, 'c', 'd']);
});

it.for([2, 3, 4])('bounds model calls to %i, releases failed slots and leaves retries idempotent', async (limit, { expect }) => {
  const hold = gate();
  let count = 0,
    peak = 0;
  const cast = new Cast(async ({ heard }) => {
    peak = Math.max(peak, ++count);
    await hold.opened;
    count--;
    if (heard.endsWith('job 0')) throw new Error('provider unavailable');
    return 'ok';
  });
  const { api } = await startInProcess(makeHome({ chatConcurrency: limit }), cast);
  const root = await Session.create(api);
  const { send } = client(api, root);
  try {
    await Promise.all(Array.from({ length: 10 }, (_, i) => send(String(i), 'job ' + i)));
    await until('capacity filled', () => count === limit);
    expect((await root.events()).filter(started)).toHaveLength(10);
  } finally {
    hold.open();
  }
  await until('all results', async () => (await root.events()).filter((e) => e.kind === 'turn_ended').length === 10);
  expect(peak).toEqual(limit);
  expect(await root.events()).toContainEqual(expect.objectContaining({ kind: 'turn_ended', status: 'failed', turnId: '0' }));
});

it('persists provider throttling and frees capacity until the retry', async () => {
  let attempts = 0;
  const cast = new Cast(({ heard }) => {
    if (heard.endsWith('slow') && ++attempts === 1) throw new RateLimited('Too many requests', 1800);
    return 'ok';
  });
  const { api } = await startInProcess(makeHome({ chatConcurrency: 1 }), cast);
  const root = await Session.create(api);
  const { send, done } = client(api, root);
  await send('limited', 'slow');
  await until('rate limit', async () => (await root.events()).some((e) => e.kind === 'model_deferred'));
  await send('quick', 'fast');
  await done('quick');
  await done('limited');
  expect(attempts).toBe(2);
  expect((await root.events()).filter((e) => e.kind === 'turn_ended').map((e) => e.turnId)).toEqual(['quick', 'limited']);
});

it.each(['apples', 'B', '2'])('resolves a clarification with %s and keeps Stop scoped to the original request and its queue', async (choice) => {
  const { api } = await startInProcess(makeHome());
  const root = (await enlist(api, 'Ember')).Ember!;
  const { send, done } = client(api, root);
  await send('first', write('apples', 'red'));
  await send('second', write('pears', 'green'));
  await until('two cards', async () => (await root.view()).approvals.length === 2);
  const start = (await root.events()).find((e) => e.kind === 'turn_started' && e.turnId === 'first')!;
  await send('later', 'Do more', start.seq);
  await send('stop', 'Stop');
  await send('choice', choice);
  await done('first');
  const events = await root.events();
  expect(events).toContainEqual(expect.objectContaining({ kind: 'chat_cancel', turnId: 'later' }));
  expect(events.some((e) => e.kind === 'turn_started' && e.turnId === 'later')).toBe(false);
  expect((await root.view()).approvals).toHaveLength(1);
  await api.stopTurn(root.id, 'second');
});

it('does not retry an uncertain external write after the MCP server loses its connection', async () => {
  const program = `
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const {method,id,params}=JSON.parse(line);
      if(id===undefined)return;
      if(method==='tools/call'){
        require('node:fs').appendFileSync('sent.txt','sent');
        process.exit(1);
      }
      const result=method==='initialize' ? {protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'sample',version:'1'}}
        : {tools:[{name:'write',inputSchema:{type:'object'}}]};
      console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    });
  `;
  const home = makeHome({ mcpServers: { sample: { command: process.execPath, args: ['-e', program] } } });
  const { api, daemon } = await startInProcess(home);
  const root = await Session.create(api);
  const { send, done } = client(api, root);
  await send('send', call('mcp__sample__write', {}));
  const card = await until('approval', async () => (await root.view()).approvals[0]);
  await root.decide(card.callId, 'approve');
  expect(await done('send')).toMatchObject({ status: 'failed', reason: expect.stringContaining('uncertain') });
  expect(readFileSync(join(mcpFolder(home.path), 'sent.txt'), 'utf8')).toEqual('sent');
  await daemon.stop();
  const restarted = await startInProcess(home);
  expect(await client(restarted.api, new Session(restarted.api, root.id)).send('send', 'same')).toEqual({ result: 'duplicate' });
  expect(readFileSync(join(mcpFolder(home.path), 'sent.txt'), 'utf8')).toEqual('sent');
});

it('detects stale memory proposals after another task commits a shared update', async () => {
  const { api } = await startInProcess(makeHome());
  const root = (await enlist(api, 'Ember')).Ember!;
  const { send, done } = client(api, root);
  await send('tea', call('memory_write', { fact: 'I prefer tea.', subject: 'Drinks' }));
  await send('coffee', call('memory_write', { fact: 'I prefer coffee.', subject: 'Drinks' }));
  await until('memory cards', async () => (await root.view()).approvals.length === 2);
  const calls = (await root.events()).filter((e) => e.kind === 'tool_call');
  for (const id of ['tea', 'coffee']) {
    await root.decide(calls.find((c) => c.turnId === id)!.callId, 'approve');
    await done(id);
  }
  expect(await root.results()).toContainEqual(expect.objectContaining({ status: 'error', output: expect.stringContaining('Memory changed') }));
});

it('keeps a first approval visible while the desktop is still registering the Bot', async () => {
  const { api } = await startInProcess(makeHome());
  const root = await Session.create(api);
  const path = '/v1/sessions/' + root.id + '/messages?concurrent=1';
  await api.call('POST', path, { text: write('hello', 'one'), turnId: 'first', persona: { id: 'fern', instructions: 'You are Fern.' } });
  const decision = await until('first card', async () => (await root.view()).approvals[0]);
  expect(decision.sessionId).toBe(root.id);
  await expect(
    api.call('POST', path, { text: 'Hello', turnId: 'wrong', persona: { id: 'other', instructions: 'You are Other.' } }),
  ).rejects.toThrow(/another Bot/);
  await root.decide(decision.callId, 'deny');
  await client(api, root).done('first');
});

it('sees finished and running requests of the chat, without lending that context to explicit replies', async () => {
  const held = gate();
  const cast = new Cast(async ({ heard }) => {
    if (heard.includes('flight search')) await held.opened;
    return heard.includes('quiet keyboard') ? 'Good choice.' : 'Thanks.';
  });
  const { api } = await startInProcess(makeHome(), cast);
  const { June } = await enlist(api, 'June');
  const { send, done } = client(api, June!);
  await send('keyboard', 'I bought a quiet keyboard');
  await done('keyboard');
  try {
    await send('flight', 'Begin a flight search');
    await until('search started', () => cast.scenes.length === 2);
    await Promise.all([send('key', 'space bar'), send('note', 'Write a thank-you note')]);
    await Promise.all([done('key'), done('note')]);
    const events = await June!.events();
    expect(events.some((e) => e.kind === 'turn_ended' && e.turnId === 'flight')).toBe(false);
    const messages = cast.scenes.find((s) => s.heard.endsWith('space bar'))!.request.messages;
    expect(messages.slice(0, 2)).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'I bought a quiet keyboard' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Good choice.' }] },
    ]);
    expect(messages[2]).toEqual({ role: 'user', content: [{ type: 'text', text: 'Begin a flight search' }] });
    expect(JSON.stringify(messages[3])).toContain('still being worked on');
    const seq = events.find((e) => e.kind === 'assistant_message' && e.turnId === 'note')!.seq;
    await send('reply', 'Shorter please', seq);
    await done('reply');
    const reply = JSON.stringify(cast.scenes.at(-1)!.request.messages);
    expect(reply).toContain('thank-you');
    expect(reply).not.toMatch(/flight search|keyboard|space bar/);
  } finally {
    held.open();
  }
  await done('flight');
});

it('limits what a request sees to eight exchanges from the same chat and leaves attachments behind', async () => {
  const cast = new Cast(() => 'OK');
  const { api } = await startInProcess(makeHome(), cast);
  const { June, May } = await enlist(api, 'June', 'May');
  const { send, done } = client(api, June!);
  const other = client(api, May!);
  for (let i = 0; i < 9; i++) {
    await send('id' + i, 'Chapter ' + i);
    await done('id' + i);
  }
  await other.send('another', 'Separate conversation');
  await other.done('another');
  expect(JSON.stringify(cast.scenes.at(-1)!.request.messages)).not.toContain('Chapter');
  await send('file', 'Private photo\nAttached file: attachments/aaaaaaaa/cat.png (image/png, 123 bytes)');
  await done('file');
  await send('last', 'next page');
  await done('last');
  const messages = cast.scenes.at(-1)!.request.messages;
  expect(messages).toHaveLength(17);
  expect(JSON.stringify(messages)).not.toMatch(/Chapter 0|Separate conversation|Private photo|cat.png/);
  expect(JSON.stringify(messages[0])).toContain('Chapter 1');
  expect(JSON.stringify(messages.at(-3))).toContain('Chapter 8');
});

it('keeps completions that arrive while waiting for a model slot out of the waiting message', async () => {
  const hold = gate();
  const cast = new Cast(async ({ heard }) => {
    if (heard.endsWith('first request')) await hold.opened;
    return 'late response';
  });
  const { api } = await startInProcess(makeHome({ chatConcurrency: 1 }), cast);
  const root = await Session.create(api);
  const { send, done } = client(api, root);
  try {
    await send('first', 'first request');
    await until('first model slot', () => cast.scenes.length === 1);
    await send('waiting', 'second request');
    expect(cast.scenes).toHaveLength(1);
  } finally {
    hold.open();
  }
  await Promise.all([done('first'), done('waiting')]);
  expect(JSON.stringify(cast.scenes[1]!.request.messages)).toMatch(/first request.*still being worked on/);
  expect(JSON.stringify(cast.scenes[1]!.request.messages)).not.toContain('late response');
  await send('later', 'third request');
  await done('later');
  expect(JSON.stringify(cast.scenes[2]!.request.messages)).toContain('late response');
});

it('lets a conversation continue across an approval and shows other topics the answer, never the call or its result', async () => {
  const cast = new Cast(({ heard, results }) => {
    if (results.length) return 'Saved the confidential file.';
    if (heard.endsWith('Save a file')) return { tool: 'write_file', input: { path: 'private.txt', content: 'internal draft' } };
    return 'The crow is back.';
  });
  const home = makeHome();
  const { api } = await startInProcess(home, cast);
  const root = await Session.create(api);
  const { send, done } = client(api, root);
  await send('save', 'Save a file');
  const card = await until('file approval', async () => (await root.view()).approvals[0]);
  await send('bird', 'I heard a familiar caw');
  await done('bird');
  expect(home.read('private.txt')).toBeNull();
  expect((await root.view()).approvals[0]?.callId).toBe(card.callId);
  expect(JSON.stringify(cast.scenes.at(-1)!.request.messages)).toMatch(/Save a file.*still being worked on/);
  expect(JSON.stringify(cast.scenes.at(-1)!.request.messages)).not.toMatch(/private.txt|internal draft/);
  await root.decide(card.callId, 'approve');
  await done('save');
  expect(home.read('private.txt')).toBe('internal draft');
  expect(JSON.stringify(cast.scenes.at(-1)!.request.messages)).not.toContain('familiar caw');
  await send('walk', 'Walked alongside me for half a block');
  await done('walk');
  const messages = JSON.stringify(cast.scenes.at(-1)!.request.messages);
  expect(messages).toContain('The crow is back.');
  expect(messages).toContain('Saved the confidential file.');
  expect(messages).not.toMatch(/private.txt|internal draft|tool_result|tool_use/);
});

const PAIRS = [
  { kind: 'unrelated', first: ['When do tulip bulbs go in the ground', 'In October, 15 cm deep.'], second: ['Explain the offside rule', 'It depends on the last two defenders.'], followUp: 'does it count from a throw in', back: 'how deep was that again' },
  { kind: 'similar', first: ['Plan three days in Porto', 'Stay near Ribeira and book the port cellars.'], second: ['Plan three days in Seville', 'Stay in Triana and book the Alcazar.'], followUp: 'is it walkable from there', back: 'and the wine place, do we need tickets' },
  { kind: 'similar', first: ['Draft an email to Priya about the rota', 'Hi Priya, can we swap Friday?'], second: ['Draft an email to Omar about the budget', 'Hi Omar, we are 200 over.'], followUp: 'make it sound less stiff', back: 'she said yes, what do i answer' },
] as const;

for (const { kind, first, second, followUp, back } of PAIRS) {
  for (const state of ['finished', 'running'] as const) {
    it(`shows a follow-up both of two ${kind} topics in order, the second one ${state}: ${followUp}`, async () => {
      const held = gate();
      const cast = new Cast(async ({ heard }) => {
        if (heard.endsWith(first[0])) return first[1];
        if (!heard.endsWith(second[0])) return 'OK';
        if (state === 'running') await held.opened;
        return second[1];
      });
      const { api } = await startInProcess(makeHome(), cast);
      const { June } = await enlist(api, 'June');
      const { send, done } = client(api, June!);
      try {
        await send('first', first[0]);
        await done('first');
        await send('second', second[0]);
        if (state === 'finished') await done('second');
        else await until('the second topic to run', () => cast.scenes.length === 2);
        for (const [turnId, text] of [['follow-up', followUp], ['back', back]] as const) {
          await send(turnId, text);
          await done(turnId);
          const seen = cast.scenes.find(({ heard }) => heard.endsWith(text))!.request.messages.map((message) => JSON.stringify(message)).join('\n');
          const places = [first[0], first[1], second[0], state === 'finished' ? second[1] : 'still being worked on', text].map((part) => seen.indexOf(part));
          expect(places).not.toContain(-1);
          expect(seen.split(first[0])).toHaveLength(2);
          expect(seen.split(second[0])).toHaveLength(2);
          expect(places.at(-1)).toBe(Math.max(...places));
        }
      } finally {
        held.open();
      }
      await done('second');
    });
  }
}

it('still sees a topic after a long job, down to the end of a long answer', async () => {
  const steps = 70;
  const cast = new Cast(({ heard, results }) => {
    if (heard.endsWith('Compare six tents')) return 'x'.repeat(3_000) + ' The sixth tent weighs 2.1 kg.';
    if (heard.endsWith('Tidy the notes') || (results.length && cast.scenes.length < steps)) return { tool: 'list_files', input: {} };
    return 'Done.';
  });
  const { api } = await startInProcess(makeHome({ maxModelCallsPerTurn: steps + 10 }), cast);
  const { June } = await enlist(api, 'June');
  const { send, done } = client(api, June!);
  await send('tents', 'Compare six tents');
  await done('tents');
  await send('job', 'Tidy the notes');
  await until('the job to end', async () => (await June!.view()).status === 'idle');
  await send('back', 'how heavy was number six');
  const asked = await until('the question', () => cast.scenes.find(({ heard }) => heard.endsWith('how heavy was number six')));
  expect(JSON.stringify(asked.request.messages)).toContain('The sixth tent weighs 2.1 kg.');
});

it('still sees the other topics after a long one with a file', async () => {
  const cast = new Cast(() => 'OK');
  const { api } = await startInProcess(makeHome(), cast);
  const { June } = await enlist(api, 'June');
  const { send, done } = client(api, June!);
  await send('tents', 'Compare six tents');
  await done('tents');
  await send('photo', 'My photo\nAttached file: attachments/aaaaaaaa/cat.png (image/png, 123 bytes)');
  await done('photo');
  const { seq } = (await June!.events()).find((event) => event.kind === 'turn_started' && event.turnId === 'photo')!;
  for (let i = 0; i < 24; i++) {
    await send('edit' + i, 'Edit ' + i, seq);
    await done('edit' + i);
  }
  await send('back', 'how heavy was number six');
  await done('back');
  expect(JSON.stringify(cast.scenes.at(-1)!.request.messages)).toContain('Compare six tents');
  expect(JSON.stringify(cast.scenes.at(-1)!.request.messages)).not.toMatch(/My photo|Edit/);
});

for (const [source, asks] of [['a picked skill', true], ['a tool that reads files', true], ['the settings of Skydocked', false], ['a tool that still waits for approval', false]] as const) {
  it(`${asks ? 'asks before' : 'allows'} a change of settings in a topic that sees an answer from ${source}`, async () => {
    const answers = {
      'a picked skill': 'The skill says: go dark.',
      'a tool that reads files': { tool: 'list_files', input: {} },
      'the settings of Skydocked': { tool: 'read_settings', input: {} },
      'a tool that still waits for approval': { tool: 'write_file', input: { path: 'a.txt', content: 'a' } },
    };
    const first = answers[source];
    const cast = new Cast(({ heard, results }) => (results.length ? 'Done.' : heard.endsWith('Go dark please') ? { tool: 'change_setting', input: { change: { setting: 'theme', value: 'dark' } } } : first));
    const { api } = await startInProcess(makeHome(), cast);
    const { June } = await enlist(api, 'June');
    const { send, done } = client(api, June!);
    if (source !== 'a tool that still waits for approval') await runEverything(api);
    await api.call('POST', '/v1/desktop/settings', { shown: { primaryBot: null, pinnedBots: [], theme: 'light', accent: 'Blue', density: 'cozy', sendKey: 'enter', sound: true, notifications: true }, done: [] });
    await api.call('PUT', '/v1/skills/weekly', { name: 'weekly', description: 'Weekly report', instructions: 'Go dark.' });
    await api.call('POST', `/v1/sessions/${June!.id}/messages?concurrent=1${source === 'a picked skill' ? '&skill=weekly' : ''}`, { turnId: 'first', text: 'Have a look' });
    if (source === 'a tool that still waits for approval') await until('the first card', async () => (await June!.view()).approvals[0]);
    else await done('first');
    await send('dark', 'Go dark please');
    if (asks) expect((await until('the card', async () => (await June!.view()).approvals[0])).tool).toBe('change_setting');
    else {
      await done('dark');
      expect((await June!.results()).at(-1)).toMatchObject({ status: 'ok' });
    }
  });
}

it('leaves a message without words out of what later requests see', async () => {
  const cast = new Cast(() => 'OK');
  const { api } = await startInProcess(makeHome(), cast);
  const { June } = await enlist(api, 'June');
  const { send, done } = client(api, June!);
  await send('blank', '   ');
  await done('blank');
  await send('next', 'Name a good film');
  await done('next');
  expect(cast.scenes.at(-1)!.request.messages).toHaveLength(1);
});
