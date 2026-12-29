import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mcpFolder } from '../src/config.js';
import { RateLimited } from '../src/provider.js';
import { it, expect, vi } from 'vitest';
import { ChatTasks } from '../src/chat-tasks.js';
import { Cast, enlist, gate } from './cast.js';
import { call, makeHome, Session, startInProcess, until } from './helpers.js';
import type { ApiClient } from '../src/client.js';
import type { AgentEvent } from '../src/events.js';

function client(api: ApiClient, root: Session) {
  const path = '/v1/sessions/' + root.id;
  const send = (turnId: string, text: string, reply?: number) =>
    api.call<{ result: string }>('POST', path + '/messages?concurrent=1' + (reply ? '&replyTo=t' + reply : ''), { turnId, text });
  const done = async (turnId: string) =>
    until(turnId, async () => (await root.events()).find((e) => e.kind === 'turn_ended' && e.turnId === turnId));
  return { send, done };
}

it('merges by arrival, binds quoted and natural replies, and never mixes model histories', async () => {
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
    expect(input).not.toMatch(/T3|weather/);
    expect(cast.scenes.every((s) => s.who === 'Ember')).toBe(true);
    const events = await root!.events();
    const seq = events.find((e) => e.kind === 'assistant_message' && e.turnId === 'forecast')!.seq;
    await send('friday', 'What about Friday?', seq);
    await done('friday');
    expect(JSON.stringify(cast.scenes.at(-1)?.request.messages)).toContain('Tomorrow weather');
    await send('ambiguous', 'Do that again');
    expect(await root!.events()).toContainEqual(
      expect.objectContaining({ kind: 'chat_pending', notice: expect.stringContaining('Which request') }),
    );
    const start = events.find((e) => e.kind === 'turn_started' && e.turnId === 'thread')!;
    await send('later', 'Add a note', start.seq);
    expect(cast.scenes).toHaveLength(5);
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
  await send('queued', '> apples\n\nContinue editing', first.seq);
  expect(lookup).not.toHaveBeenCalled();

  await send('ambiguous', 'Stop');
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(await root.events()).toContainEqual(expect.objectContaining({ kind: 'chat_pending', turnId: 'ambiguous', clarify: expect.anything() }));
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

it('resolves a clarification by name and keeps Stop scoped to the original request and its queue', async () => {
  const { api } = await startInProcess(makeHome());
  const root = (await enlist(api, 'Ember')).Ember!;
  const { send, done } = client(api, root);
  await send('first', write('apples', 'red'));
  await send('second', write('pears', 'green'));
  await until('two cards', async () => (await root.view()).approvals.length === 2);
  const start = (await root.events()).find((e) => e.kind === 'turn_started' && e.turnId === 'first')!;
  await send('later', 'Do more', start.seq);
  await send('stop', 'Stop');
  await send('choice', 'apples');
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
