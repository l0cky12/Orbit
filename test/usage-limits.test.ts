import { ordinary } from './review-fixture.js';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';
import { describe, it } from 'vitest';
import type { ApiClient } from '../src/client.js';
import { SCHEMA } from '../src/db.js';
import type { AgentEvent } from '../src/events.js';
import { estimateTokens } from '../src/provider.js';
import type { Routine, RoutineRun } from '../src/routines/routines.js';
import { Secrets } from '../src/secrets.js';
import { UsageLimits, usageWeekOf } from '../src/usage-limits.js';
import { UsageHistory } from '../src/usage.js';
import { enlist, quietRoom, turnWith, workersOf } from './cast.js';
import { makeHome, onFileFinished, Session, startInProcess, until } from './helpers.js';

type Asked = { messages: { role: string; content: string }[]; tools?: unknown[]; options?: { num_ctx: number }; model: string; truncate?: boolean };
type Said = { text?: string; call?: { name: string; input: object } };
type Rule = (asked: Asked) => Said;

async function serve(handle: (url: string, body: Asked) => { status?: number; type?: string; text: string }) {
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += String(chunk);
    const { status = 200, type = 'application/json', text } = handle(request.url ?? '', body ? (JSON.parse(body) as Asked) : { messages: [], model: '' });
    response.writeHead(status, { 'content-type': type });
    response.end(text);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onFileFinished(async () => {
    server.close();
    server.closeAllConnections();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
}

const lastWords = ({ messages }: Asked) => String(messages.at(-1)?.content);

function compatible({ text, call }: Said, id: string) {
  const delta = call ? { tool_calls: [{ index: 0, id, function: { name: call.name, arguments: JSON.stringify(call.input) } }] } : { content: text };
  const events = [{ model: 'served-model', choices: [{ index: 0, delta, finish_reason: call ? 'tool_calls' : 'stop' }] }, { choices: [], usage: { prompt_tokens: 90, completion_tokens: 10 } }];
  return { type: 'text/event-stream', text: [...events.map((event) => `data: ${JSON.stringify(event)}\n\n`), 'data: [DONE]\n\n'].join('') };
}

/** A provider that costs money. Its request list is the proof of what was spent. Each reply counts 100 tokens. */
async function paidServer(rule: Rule = () => ({ text: 'paid' })) {
  const requests: Asked[] = [];
  const url = await serve((_url, asked) => {
    requests.push(asked);
    return compatible(rule(asked), `paid_${requests.length}`);
  });
  return { requests, url };
}

/** Behaves as Ollama 0.40 does: it refuses a prompt that is larger than the context, when the request forbids it to cut one. */
async function ollama(rule: Rule = () => ({ text: 'local' }), { promptTokens: tokens = 50, contextLength = 40_960, remote = false, isRefused = false }: { promptTokens?: number | ((asked: Asked) => number); contextLength?: number; remote?: boolean; isRefused?: boolean } = {}) {
  const requests: Asked[] = [];
  const url = await serve((path, asked) => {
    if (path === '/api/tags') return { text: JSON.stringify({ models: [{ name: 'small:4b', capabilities: ['completion', 'tools'] }, { name: 'mute:1b', capabilities: ['completion'] }, { name: 'big:120b-cloud', capabilities: ['completion', 'tools'] }] }) };
    if (path === '/api/show') return { text: JSON.stringify({ capabilities: ['completion', 'tools'], ...(remote && { remote_host: 'https://ollama.com' }), model_info: { 'general.architecture': 'small', 'small.context_length': contextLength } }) };
    requests.push(asked);
    if (isRefused) return { status: 401, text: JSON.stringify({ error: 'unauthorized' }) };
    if (path === '/v1/chat/completions') return compatible(rule(asked), `local_${requests.length}`);
    const promptTokens = typeof tokens === 'number' ? tokens : tokens(asked);
    const isFull = promptTokens + 100 > (asked.options?.num_ctx ?? 0);
    if (promptTokens > (asked.options?.num_ctx ?? 0)) return { status: 400, text: JSON.stringify({ error: `request (${promptTokens} tokens) exceeds the available context size (${asked.options?.num_ctx} tokens), try increasing it` }) };
    const { text = '', call } = rule(asked);
    const parts = [
      { model: asked.model, message: { role: 'assistant', content: text, ...(call && { tool_calls: [{ function: { name: call.name, arguments: call.input } }] }) }, done: false },
      { model: asked.model, message: { role: 'assistant', content: '' }, done: true, done_reason: isFull ? 'length' : 'stop', prompt_eval_count: promptTokens, eval_count: 7 },
    ];
    return { type: 'application/x-ndjson', text: parts.map((part) => `${JSON.stringify(part)}\n`).join('') };
  });
  return { requests, url };
}

const homeWith = (paid: { url: string }, local: { url: string }, more: Record<string, unknown> = {}) =>
  makeHome({ provider: { kind: 'openai', model: 'paid-model', baseURL: paid.url }, providers: [{ kind: 'ollama', baseURL: local.url }], ...more }, { OPENAI_API_KEY: 'test-key' });
const limit = (api: ApiClient, kind: 'bot' | 'routine', id: string, tokens: number | null) => api.call('PUT', '/v1/usage-limits', { kind, id, tokens });
const useLocal = (api: ApiClient, model: string | null = 'small:4b') => api.call('PUT', '/v1/usage-limits', { model });
const write = { call: { name: 'write_file', input: { path: 'a.txt', content: 'x' } } };
const isReview = ({ messages }: Asked) => String(messages[0]?.content).startsWith('Review one Skydocked action.');
const kindsOf = (events: AgentEvent[]) => events.map(({ kind }) => kind);
const repliesOf = (events: AgentEvent[]) => events.flatMap((event) => (event.kind === 'assistant_message' ? [event.provider] : []));

describe.concurrent('weekly limits', () => {
  it('moves a Bot to the local model at its limit, also after a restart, and leaves other Bots alone', async ({ expect }) => {
    const paid = await paidServer();
    const local = await ollama();
    const home = homeWith(paid, local);
    const { api, daemon } = await startInProcess(home, null);
    const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
    await useLocal(api);
    await limit(api, 'bot', 'bot-pip', 150);
    await Pip!.send('one');
    expect(local.requests).toHaveLength(0);
    await Pip!.send('two');
    expect(paid.requests).toHaveLength(2);

    expect((await Pip!.send('three')).lastTurn).toMatchObject({ status: 'completed' });
    expect(paid.requests).toHaveLength(2);
    expect(local.requests.map(({ model, truncate, options }) => [model, truncate, options?.num_ctx])).toEqual([['small:4b:local', false, 16_384]]);
    expect(local.requests[0]!.messages.map(({ content }) => content).join('\n')).toMatch(/You are Pip\.[\s\S]*one[\s\S]*two[\s\S]*three/);
    expect(local.requests[0]!.tools?.length).toBeGreaterThan(10);
    const events = await Pip!.events();
    expect(repliesOf(events)).toEqual(['openai', 'openai', 'ollama']);
    expect(events.filter(({ kind }) => kind === 'limit_reached')).toMatchObject([{ limit: { kind: 'bot', tokens: 150 }, model: 'small:4b' }]);
    expect(await api.call('GET', '/v1/usage-limits')).toMatchObject({ model: 'small:4b', models: ['small:4b'], problem: null, limits: [{ kind: 'bot', id: 'bot-pip', tokens: 150, used: 200 }] });

    await Quill!.send('hello');
    expect(paid.requests).toHaveLength(3);
    await daemon.stop();
    const again = await startInProcess(home, null);
    await new Session(again.api, Pip!.id).send('four');
    expect(paid.requests).toHaveLength(3);
    expect(local.requests).toHaveLength(2);

    await limit(again.api, 'bot', 'bot-pip', null);
    await new Session(again.api, Pip!.id).send('five');
    expect(paid.requests).toHaveLength(4);
  });

  it('switches in the middle of a turn, so one long run cannot go past the limit', async ({ expect }) => {
    const paid = await paidServer(asked => isReview(asked) ? { text: JSON.stringify(ordinary) } : { call: { name: 'skill_list', input: {} } });
    const local = await ollama();
    const { api } = await startInProcess(homeWith(paid, local), null);
    await enlist(api, 'Pip');
    await useLocal(api);
    const routine = await api.call<Routine>('POST', '/v1/routines', { title: 'Digest', prompt: 'digest the news', botId: 'bot-pip', schedule: { kind: 'interval', everySeconds: 86_400 } });
    await limit(api, 'routine', routine.id, 300);
    const run = await api.call<RoutineRun>('POST', `/v1/routines/${routine.id}/run`);
    const session = new Session(api, run.sessionId);
    expect((await session.approveAll()).lastTurn).toMatchObject({ status: 'completed' });
    expect(paid.requests.filter(request => !isReview(request))).toHaveLength(3);
    expect(repliesOf(await session.events())).toEqual(['openai', 'openai', 'openai', 'ollama']);
    // The local model gets the results that the hosted one asked for.
    expect(local.requests[0]!.messages.map(({ role }) => role)).toEqual(['system', 'user', 'assistant', 'tool', 'assistant', 'tool', 'assistant', 'tool']);
  });

  it('counts the workers and the routines of a Bot, and stops their hosted calls too', async ({ expect }) => {
    const paid = await paidServer((asked) => (lastWords(asked).includes('research this') ? { call: { name: 'spawn_subagent', input: { title: 'Dig', task: 'find sources' } } } : { text: 'paid' }));
    const local = await ollama();
    const { api } = await startInProcess(homeWith(paid, local), null);
    const { Pip } = await enlist(api, 'Pip');
    await useLocal(api);
    await limit(api, 'bot', 'bot-pip', 100);
    await Pip!.send('research this');
    await Pip!.approveAll();
    await turnWith(Pip!, 'The background worker "Dig"');
    const [worker] = await workersOf(api, Pip!);
    expect(repliesOf(await new Session(api, worker!.sessionId).events())).toEqual(['ollama']);
    const routine = await api.call<Routine>('POST', '/v1/routines', { title: 'Digest', prompt: 'digest', botId: 'bot-pip', schedule: { kind: 'interval', everySeconds: 86_400 } });
    const run = await api.call<RoutineRun>('POST', `/v1/routines/${routine.id}/run`);
    await new Session(api, run.sessionId).settled();
    expect(paid.requests).toHaveLength(1);
  });

  it('stops with the reason when no local model was chosen, without a hosted call', async ({ expect }) => {
    const paid = await paidServer();
    const local = await ollama();
    const { api } = await startInProcess(homeWith(paid, local), null);
    const { Pip } = await enlist(api, 'Pip');
    await limit(api, 'bot', 'bot-pip', 100);
    await Pip!.send('one');
    expect((await Pip!.send('two')).lastTurn).toMatchObject({ status: 'failed', reason: 'This Bot reached its weekly limit of 100 tokens. Raise it, or choose a local model to go on with, in Settings > Usage.' });
    expect([paid.requests.length, local.requests.length]).toEqual([1, 0]);
  });

  it('does not blame the account of the Bot when the local model refuses', async ({ expect }) => {
    const local = await ollama(undefined, { isRefused: true });
    const { api } = await startInProcess(homeWith(await paidServer(), local), null);
    const { Pip } = await enlist(api, 'Pip');
    await useLocal(api);
    await limit(api, 'bot', 'bot-pip', 100);
    await Pip!.send('one');
    expect((await Pip!.send('two')).lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('weekly limit is used up') });
    expect(local.requests).toHaveLength(1);
    expect((await Pip!.events()).at(-1)).not.toHaveProperty('access');
  });

  it('stops when Ollama is closed, or when the model turns out to run in the cloud', async ({ expect }) => {
    const paid = await paidServer();
    const local = await ollama(undefined, { remote: true });
    const { api } = await startInProcess(homeWith(paid, local), null);
    const { Pip } = await enlist(api, 'Pip');
    await expect(useLocal(api, 'big:120b-cloud')).rejects.toThrow('no model big:120b-cloud');
    await expect(useLocal(api, 'mute:1b')).rejects.toThrow('no model mute:1b');
    await useLocal(api);
    await limit(api, 'bot', 'bot-pip', 100);
    await Pip!.send('one');
    expect((await Pip!.send('two')).lastTurn).toMatchObject({ status: 'failed', reason: expect.stringMatching(/weekly limit is used up.*runs in the cloud/) });
    expect([paid.requests.length, local.requests.length]).toEqual([1, 0]);

    const closed = await startInProcess(homeWith(paid, { url: 'http://127.0.0.1:9/v1' }), null);
    expect(await closed.api.call('GET', '/v1/usage-limits')).toMatchObject({ models: [], problem: expect.stringContaining('cannot reach 127.0.0.1:9') });
  });

  it('asks the user about an action instead of letting any model approve it', async ({ expect }) => {
    const paid = await paidServer();
    const local = await ollama((asked) => (lastWords(asked).includes('write') ? write : { text: 'local' }));
    const { api } = await startInProcess(homeWith(paid, local, { approvalReviewer: { provider: 'openai', model: 'paid-model' } }), null);
    const { Pip } = await enlist(api, 'Pip');
    await useLocal(api);
    await limit(api, 'bot', 'bot-pip', 100);
    await Pip!.send('one');
    const view = await Pip!.send('write a file');
    expect(view.status).toBe('waiting_approval');
    expect([paid.requests.length, local.requests.length]).toEqual([1, 1]);
  });

  it('asks no hosted reviewer about the action of the very reply that uses up the limit', async ({ expect }) => {
    const paid = await paidServer((asked) => (isReview(asked) ? { text: '{"match":"none","risk":"ordinary","reason":"unknown"}' } : write));
    const local = await ollama();
    const { api } = await startInProcess(homeWith(paid, local), null);
    const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
    await useLocal(api);
    await limit(api, 'bot', 'bot-pip', 100);
    expect((await Pip!.send('write a file')).status).toBe('waiting_approval');
    expect(paid.requests.map(isReview)).toEqual([false]);
    // The same reply of a Bot without a limit is reviewed.
    await api.call('POST', `/v1/sessions/${Quill!.id}/messages`, { text: 'write a file' });
    await until('a review', () => paid.requests.some(isReview));
    await api.call('POST', `/v1/sessions/${Quill!.id}/stop`, {});
  });

  it('asks no hosted model whether a fact may be shared once the limit is used up, and shares nothing', async ({ expect }) => {
    const share = { call: { name: 'memory_write', input: { fact: 'Lives in Taos', share: true, category: 'user_profile', source: { kind: 'said', quote: 'I live in Taos' } } } };
    const isCheck = (asked: Asked) => !asked.tools?.length;
    const answer: Rule = (asked) => {
      if (isReview(asked)) return { text: JSON.stringify(ordinary) };
      if (isCheck(asked)) return { text: JSON.stringify({ topic: 'none', told: false, official: false, reason: 'fine' }) };
      return lastWords(asked).endsWith('I live in Taos') ? share : { text: 'noted' };
    };
    const paid = await paidServer(answer);
    const local = await ollama(answer);
    const { api } = await startInProcess(homeWith(paid, local), null);
    const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
    const shared = async () => (await api.call<{ memories: { text: string; scope: string | null }[] }>('GET', '/v1/memories')).memories.filter(({ scope }) => scope === null);
    await useLocal(api);
    await limit(api, 'bot', 'bot-pip', 100);
    // The reply that uses up the limit, and then a turn of the stand-in.
    await Pip!.send('I live in Taos');
    await Pip!.send('Again: I live in Taos');
    expect([paid.requests.filter(isCheck).length, local.requests.filter(isCheck).length]).toEqual([0, 0]);
    expect(await shared()).toEqual([]);
    // A Bot without a limit shares the same words.
    await Quill!.send('I live in Taos');
    expect(paid.requests.filter(isCheck).length).toBeGreaterThan(0);
    expect(await shared()).toMatchObject([{ text: 'Lives in Taos' }]);
  });

  it('asks no hosted reviewer at the limit when the chat itself runs on Ollama', async ({ expect }) => {
    const paid = await paidServer();
    const local = await ollama((asked) => (lastWords(asked).includes('write') ? write : { text: 'local' }));
    const { api } = await startInProcess(homeWith(paid, local, { approvalReviewer: { provider: 'openai', model: 'paid-model' } }), null);
    const { Pip } = await enlist(api, 'Pip');
    await useLocal(api);
    await limit(api, 'bot', 'bot-pip', 100);
    await Pip!.send('one');
    await api.call('POST', `/v1/sessions/${Pip!.id}/messages`, { text: 'write a file', selection: { provider: 'ollama', model: 'small:4b' } });
    await until('the approval card', async () => (await api.call<{ status: string }>('GET', `/v1/sessions/${Pip!.id}`)).status === 'waiting_approval');
    expect([paid.requests.length, local.requests.length]).toEqual([1, 1]);
  });

  it('remembers the chat when a local model takes over, and when the hosted one comes back', async ({ expect }) => {
    const paid = await paidServer();
    const local = await ollama(() => ({ text: 'Rex is a dog' }));
    const { api } = await startInProcess(homeWith(paid, local), null);
    const { Pip } = await enlist(api, 'Pip');
    const say = async (text: string, turnId: string) => {
      await api.call('POST', `/v1/sessions/${Pip!.id}/messages?concurrent=1`, { text, turnId });
      await until(text, async () => (await Pip!.events()).some((event) => event.kind === 'turn_ended' && event.turnId === turnId));
    };
    await useLocal(api);
    await limit(api, 'bot', 'bot-pip', 100);
    await say('Remember the name Rex', 'one');
    await say('Tell me about space', 'two');
    expect(JSON.stringify(local.requests[0]!.messages)).toContain('Remember the name Rex');
    await limit(api, 'bot', 'bot-pip', null);
    await say('Tell me about cheese', 'three');
    expect(paid.requests).toHaveLength(2);
    expect(JSON.stringify(paid.requests[1]!.messages)).toMatch(/Remember the name Rex.*Tell me about space.*Rex is a dog/);
  });

  it('carries nothing from one provider account to another through the local model', async ({ expect }) => {
    const paid = await paidServer();
    const local = await ollama(({ messages }) => ({ text: JSON.stringify(messages).includes('ALPHA-42') ? 'It is ALPHA-42' : 'I do not know' }));
    const { api } = await startInProcess(homeWith(paid, local), null);
    const { Pip } = await enlist(api, 'Pip');
    const { id: account } = await api.call<{ id: string }>('POST', '/v1/providers/openai/accounts', { action: 'add', label: 'Work', value: 'work-key-123456' });
    const say = async (text: string, turnId: string, more: object = {}) => {
      await api.call('POST', `/v1/sessions/${Pip!.id}/messages?concurrent=1`, { text, turnId, ...more });
      await until(text, async () => (await Pip!.events()).some((event) => event.kind === 'turn_ended' && event.turnId === turnId));
    };
    const work = { selection: { provider: 'openai', account, model: 'paid-model' } };
    await useLocal(api);
    await say('The secret code is ALPHA-42', 'one');
    await limit(api, 'bot', 'bot-pip', 100);
    await say('Tell me about space', 'two', work);
    expect(local.requests).toHaveLength(1);
    expect(JSON.stringify(local.requests[0]!.messages)).not.toContain('ALPHA-42');
    await limit(api, 'bot', 'bot-pip', null);
    await say('Tell me about cheese', 'three', work);
    expect(paid.requests).toHaveLength(2);
    expect(JSON.stringify(paid.requests[1]!.messages)).toContain('I do not know');
    expect(JSON.stringify(paid.requests[1]!.messages)).not.toContain('ALPHA-42');
  });

  it.for(['refused', 'cut'] as const)('summarizes the earlier turns once when the prompt is %s for lack of context, and fails if that is not enough', async (how, { expect }) => {
    for (const helps of [true, false]) {
      const paid = await paidServer();
      const size = ({ messages }: Asked) => (lastWords({ messages, model: '' }).includes('Summarize this conversation') || (helps && messages.some(({ content }) => content.includes('Summary of the conversation so far'))) ? 50 : how === 'refused' ? 40_000 : 32_700);
      const local = await ollama(undefined, { promptTokens: size, contextLength: 32_768 });
      const { api } = await startInProcess(homeWith(paid, local), null);
      const { Pip } = await enlist(api, 'Pip');
      await useLocal(api);
      await limit(api, 'bot', 'bot-pip', 100);
      await Pip!.send('one');
      expect((await Pip!.send('two')).lastTurn).toMatchObject({ status: helps ? 'completed' : 'failed' });
      expect(kindsOf(await Pip!.events()).filter((kind) => kind === 'segment_started')).toHaveLength(2);
      expect(paid.requests).toHaveLength(1);
    }
  });

  it('writes summaries on the local model, and only for what a summary can shorten', async ({ expect }) => {
    const paid = await paidServer();
    const long = await ollama();
    const { api } = await startInProcess(homeWith(paid, long, { compactAtTokens: 100 }), null);
    const { Pip } = await enlist(api, 'Pip');
    await useLocal(api);
    await limit(api, 'bot', 'bot-pip', 100);
    await Pip!.send('one');
    await Pip!.send('two');
    expect(lastWords(long.requests[0]!)).toContain('Summarize this conversation');
    expect([paid.requests.length, long.requests.length]).toEqual([1, 2]);

    // A Bot has fewer tools on Windows, so measure the part of the prompt that a summary cannot shorten.
    for (const [chatTokens, requests] of [[14_000, [1, 2, 3]], [30_000, [1, 3, 5]]] as const) {
      const promptTokens = ({ messages, tools = [] }: Asked) => estimateTokens(messages[0]!.content + JSON.stringify(tools)) + chatTokens;
      const local = await ollama(undefined, { promptTokens, contextLength: 65_536 });
      const again = await startInProcess(homeWith(paid, local), null);
      const { Quill } = await enlist(again.api, 'Quill');
      await useLocal(again.api);
      await limit(again.api, 'bot', 'bot-quill', 100);
      await Quill!.send('one');
      const answered = () => local.requests.filter((asked) => promptTokens(asked) <= (asked.options?.num_ctx ?? 0)).length;
      const seen: number[] = [];
      for (const text of ['two', 'three', 'four']) {
        await Quill!.send(text);
        seen.push(answered());
      }
      expect(seen).toEqual(requests);
    }
  });

  it.for([true, false])('writes the report of a call without a hosted model, local model chosen: %s', async (chosen, { expect }) => {
    const paid = await paidServer();
    const local = await ollama();
    const { api } = await startInProcess(homeWith(paid, local), null);
    const { Pip } = await enlist(api, 'Pip');
    if (chosen) await useLocal(api);
    await limit(api, 'bot', 'bot-pip', 100);
    const { callId } = await api.call<{ callId: string }>('POST', `/v1/sessions/${Pip!.id}/voice-calls`, { voiceCall: 'standard', persona: { id: 'bot-pip', instructions: 'You are Pip.' } });
    await api.call('POST', `/v1/voice-calls/${callId}/turns`, { text: 'hello', turnId: 'c1' });
    await until('the logged reply', async () => (await api.call<{ limits: { used: number }[] }>('GET', '/v1/usage-limits')).limits[0]?.used === 100);
    await api.call('POST', `/v1/voice-calls/${callId}/end`, {});
    const report = await until('the report', async () => {
      const answer = await api.call<{ state: string }>('GET', `/v1/voice-calls/${callId}/report`);
      return answer.state !== 'writing' && answer;
    });
    expect(JSON.stringify(report)).toContain(chosen ? 'local' : 'weekly limit of 100 tokens');
    expect(paid.requests).toHaveLength(1);
    // Hanging up during the reply can start one more step of the turn, which runs here too.
    expect(local.requests.filter(({ messages }) => messages[0]!.content.startsWith('You write the report'))).toHaveLength(chosen ? 1 : 0);
  });

  it('counts an Ollama at another address, because it can cost money', async ({ expect }) => {
    const paid = await paidServer();
    const { api } = await startInProcess(homeWith(paid, { url: 'https://ollama.example/v1' }), null);
    const { Pip } = await enlist(api, 'Pip');
    await limit(api, 'bot', 'bot-pip', 100);
    await Pip!.send('one');
    await api.call('POST', `/v1/sessions/${Pip!.id}/messages`, { text: 'two', selection: { provider: 'ollama', model: 'gpt-oss:120b' } });
    expect((await Pip!.settled()).lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('reached its weekly limit') });
    await expect(useLocal(api, 'gpt-oss:120b')).rejects.toThrow('needs an Ollama server on this computer');
  });

  it('keeps parallel chats within one running call each', async ({ expect }) => {
    const paid = await paidServer(() => ({ call: { name: 'skill_list', input: {} } }));
    const local = await ollama(asked => ({ text: isReview(asked) ? JSON.stringify(ordinary) : 'local' }));
    const { api } = await startInProcess(homeWith(paid, local, { approvalReviewer: { provider: 'ollama', model: 'small:4b' } }), null);
    const { Pip } = await enlist(api, 'Pip');
    await useLocal(api);
    await limit(api, 'bot', 'bot-pip', 500);
    const texts = ['first', 'second', 'third'];
    await Promise.all(texts.map((text) => api.call('POST', `/v1/sessions/${Pip!.id}/messages?concurrent=1`, { text, turnId: text })));
    await until('every chat to end', async () => (await Pip!.events()).filter(({ kind }) => kind === 'turn_ended').length === texts.length);
    expect(paid.requests.length).toBeGreaterThanOrEqual(5);
    expect(paid.requests.length).toBeLessThanOrEqual(5 + texts.length - 1);
    const spent = paid.requests.length;
    await Pip!.send('later');
    expect(paid.requests).toHaveLength(spent);
  });

  it('picks no hosted model to route a room once its Bot is at the limit', async ({ expect }) => {
    const paid = await paidServer();
    const local = await ollama((asked) => ({ text: lastWords(asked).includes('"bots"') ? '{"responders":[1]}' : 'local' }));
    const { api } = await startInProcess(homeWith(paid, local), null);
    const { Pip, Quill } = await enlist(api, 'Pip', 'Quill');
    await useLocal(api);
    await limit(api, 'bot', 'bot-pip', 100);
    await limit(api, 'bot', 'bot-quill', 100);
    await Pip!.send('one');
    await Quill!.send('one');
    const { room } = await api.call<{ room: { id: string } }>('POST', '/v1/rooms', { title: 'Launch', members: ['bot-pip', 'bot-quill'] });
    await api.call('POST', `/v1/rooms/${room.id}/messages`, { text: 'who can help?' });
    await until('a local reply', () => local.requests.length >= 2);
    await quietRoom(api, room.id);
    expect(paid.requests).toHaveLength(2);
  });

  it('asks for more context when Ollama counts more tokens, and gives up at the size of the model', async ({ expect }) => {
    for (const [promptTokens, sizes, status] of [[30_000, [16_384, 32_768], 'completed'], [50_000, [16_384, 32_768, 40_960], 'failed']] as const) {
      const paid = await paidServer();
      const local = await ollama(undefined, { promptTokens });
      const { api } = await startInProcess(homeWith(paid, local), null);
      const { Pip } = await enlist(api, 'Pip');
      await useLocal(api);
      await limit(api, 'bot', 'bot-pip', 100);
      await Pip!.send('one');
      expect((await Pip!.send('two')).lastTurn).toMatchObject({ status });
      const asked = local.requests.map(({ options }) => options?.num_ctx);
      expect(asked.slice(0, sizes.length)).toEqual(sizes);
      // Trying a summary does not make Ollama load the model at a smaller size again.
      expect(new Set(asked.slice(sizes.length))).toEqual(new Set(status === 'failed' ? [40_960] : []));
      expect(paid.requests).toHaveLength(1);
      expect(kindsOf(await Pip!.events()).includes('request_rejected')).toBe(status === 'failed');
    }
  });

  it('never limits a Bot that already runs on this computer', async ({ expect }) => {
    const paid = await paidServer();
    const local = await ollama();
    const { api } = await startInProcess(homeWith(paid, local), null);
    const { Pip } = await enlist(api, 'Pip');
    await limit(api, 'bot', 'bot-pip', 100);
    await Pip!.send('one');
    await api.call('POST', `/v1/sessions/${Pip!.id}/messages`, { text: 'two', selection: { provider: 'ollama', model: 'small:4b' } });
    await Pip!.settled();
    expect(kindsOf(await Pip!.events())).not.toContain('limit_reached');
    expect(await api.call('GET', '/v1/usage-limits')).toMatchObject({ limits: [{ used: 100 }] });
  });
});

describe('the count behind a limit', () => {
  const isFree = ({ provider, model }: { provider: string; model?: string | undefined }) => provider === 'ollama' && model !== 'm:cloud';
  const setUp = (now: { at: Date }) => {
    const db = new Database(':memory:');
    db.exec(SCHEMA);
    const usage = new UsageHistory(db, new Secrets({}));
    const write = (session: string, body: { kind: string; [field: string]: unknown }, at = now.at) => db.prepare('INSERT INTO events (session_id, kind, body, created_at) VALUES (?, ?, ?, ?)').run(session, body.kind, JSON.stringify(body), at.toISOString());
    return { db, usage, limits: new UsageLimits(db, usage, isFree, () => now.at), write };
  };

  it('starts again on Monday at midnight, local time', ({ expect }) => {
    const now = { at: new Date(2027, 0, 3, 23, 59) };
    const { limits, write } = setUp(now);
    write('chat', { kind: 'session_created', origin: { kind: 'chat' } });
    write('chat', { kind: 'turn_started', turnId: 't', persona: { id: 'pip' } });
    write('chat', { kind: 'assistant_message', usage: { contextTokens: 90, outputTokens: 10 }, provider: 'openai' });
    limits.set({ kind: 'bot', id: 'pip', tokens: 100 });
    expect(limits.reached('chat')).toMatchObject({ tokens: 100, used: 100 });
    now.at = new Date(2027, 0, 4);
    expect(limits.reached('chat')).toBeNull();
    expect(new Date(usageWeekOf(now.at).start)).toEqual(now.at);
  });

  it('adds up to the same as a fresh count after any order of writes and looks', ({ expect }) => {
    let seed = 7;
    const random = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
    const now = { at: new Date(2027, 0, 6, 12) };
    const { db, usage, limits, write } = setUp(now);
    for (const bot of ['a', 'b', 'c']) {
      limits.set({ kind: 'bot', id: bot, tokens: 1_000_000 });
      write(bot, { kind: 'session_created', origin: { kind: 'cron', jobId: `job-${bot}`, botId: bot } });
      limits.set({ kind: 'routine', id: `job-${bot}`, tokens: 1_000_000 });
    }
    for (let step = 0; step < 400; step++) {
      const session = ['a', 'b', 'c'][random(3)]!;
      const at = new Date(now.at.getTime() + (random(20) - 10) * 86_400_000);
      if (random(4) === 0) write(session, { kind: 'turn_started', turnId: String(step) }, at);
      else write(session, { kind: 'assistant_message', usage: { contextTokens: random(100), outputTokens: random(9) }, provider: ['openai', 'ollama'][random(2)], model: ['m', 'm:cloud'][random(2)] }, at);
      if (random(3) === 0) expect(limits.list()).toEqual(new UsageLimits(db, usage, isFree, () => now.at).list());
    }
    expect(limits.list().every(({ used }) => used > 0)).toBe(true);
  });
});
