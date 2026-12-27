import { join } from 'node:path';
import { describe, it } from 'vitest';
import type { ApiClient } from '../src/client.js';
import { openDatabase } from '../src/db.js';
import type { SessionView } from '../src/engine.js';
import { EventLog, type AgentEvent } from '../src/events.js';
import { FakeProvider } from '../src/fake.js';
import { isToolUse, type ModelReply, type ModelRequest } from '../src/provider.js';
import { Secrets } from '../src/secrets.js';
import { call, closeLater, makeHome, Session, shell, spawnDaemon, startInProcess } from './helpers.js';

type Point = { seq: number } | { callId: string; started: boolean };
type Place = { label: string; at: Point };

const forkOf = async (api: ApiClient, source: string, at: Point, title = 'Ada (fork)') =>
  new Session(api, (await api.call<SessionView>('POST', `/v1/sessions/${source}/fork`, { title, at })).id);

const shown = (events: AgentEvent[]) =>
  events.flatMap((event) => {
    if (event.kind === 'turn_started') return [`user: ${event.text}`];
    if (event.kind === 'tool_result') return [`${event.status}: ${event.output}`];
    if (event.kind !== 'assistant_message') return [];
    return event.content.flatMap((block) => (block.type === 'text' ? [`bot: ${String(block.text)}`] : isToolUse(block) ? [`call: ${block.name}`] : []));
  });

const seqOf = (events: AgentEvent[], kind: 'turn_started' | 'assistant_message', index: number) => {
  const found = events.filter((event) => event.kind === kind).at(index);
  if (!found) throw new Error(`there is no ${kind} at ${index}`);
  return { seq: found.seq };
};

const placesIn = (events: AgentEvent[]): Place[] => {
  const calls = events.flatMap((event) => (event.kind === 'tool_call' ? [event.callId] : []));
  return events.flatMap((event): Place[] => {
    if (event.kind === 'turn_started') return [{ label: 'user', at: { seq: event.seq } }];
    if (event.kind === 'assistant_message') return [{ label: 'bot', at: { seq: event.seq } }];
    if (event.kind !== 'tool_call' && event.kind !== 'tool_started') return [];
    const started = event.kind === 'tool_started';
    return [{ label: `${started ? 'started' : 'asked'} ${calls.indexOf(event.callId) + 1}`, at: { callId: event.callId, started } }];
  });
};

class TwoCalls extends FakeProvider {
  override async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
    const reply = await super.complete(request, signal);
    const [first] = reply.content.filter(isToolUse);
    if (!first) return reply;
    return { ...reply, content: [{ type: 'thinking', thinking: 'hm', signature: 'signed' }, { type: 'text', text: 'Looking.' }, first, { ...first, id: `${first.id}_b` }] };
  }
}

describe.concurrent('forking a session', () => {
  it('copies the messages up to a reply and leaves the original as it was', async ({ expect }) => {
    const provider = new FakeProvider();
    const { api } = await startInProcess(makeHome(), provider);
    const source = await Session.create(api);
    await source.send('the code word is heron');
    await source.send('the code word is osprey');
    const before = await source.events();

    const fork = await forkOf(api, source.id, seqOf(before, 'assistant_message', 0));
    expect(shown(await fork.events())).toEqual(['user: the code word is heron', 'bot: ok']);
    expect(await fork.view()).toMatchObject({ title: 'Ada (fork)', origin: { kind: 'chat' }, status: 'idle' });

    await fork.send('recall code word');
    expect(await fork.reply()).toBe('the code word is heron');
    const sent = JSON.stringify(provider.requests.at(-1)?.messages);
    expect(sent).toContain('heron');
    expect(sent).not.toContain('osprey');
    expect(await source.events()).toEqual(before);
  });

  it('ends at a message of the user without the answer to it', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const source = await Session.create(api);
    await source.send('first');
    await source.send('second');
    const fork = await forkOf(api, source.id, seqOf(await source.events(), 'turn_started', 1));
    expect(shown(await fork.events())).toEqual(['user: first', 'bot: ok', 'user: second']);
    expect((await fork.send('third')).lastTurn).toMatchObject({ status: 'completed' });
  });

  it('drops signed thinking if a secret is redacted after the fork point', async ({ expect }) => {
    const secret = 'synthetic-secret-after-the-fork';
    const home = makeHome({}, { KEY: secret });
    const source = 'source';
    const writer = new EventLog(closeLater(openDatabase(join(home.path, 'agentd.sqlite'))), new Secrets({}));
    const content = [{ type: 'thinking', thinking: 'hm', signature: 'signed' }, { type: 'text', text: 'heron' }] as const;
    writer.append(source, [
      { kind: 'session_created', title: 'Source', origin: { kind: 'chat' }, selection: { provider: 'fake' } },
      { kind: 'segment_started', system: 'Speak plainly.', tools: [], summary: null },
      { kind: 'turn_started', turnId: 'first', text: 'remember the code word', context: '' },
      { kind: 'assistant_message', turnId: 'first', content: [...content], stopReason: 'end_turn', model: 'fake', usage: { contextTokens: 8, outputTokens: 4 } },
      { kind: 'turn_ended', turnId: 'first', status: 'completed', reason: '' },
      { kind: 'turn_started', turnId: 'second', text: secret, context: '' },
      { kind: 'turn_ended', turnId: 'second', status: 'completed', reason: '' },
    ]);
    const { api } = await startInProcess(home);
    const history = writer.read(source);
    const beforeThinking = await forkOf(api, source, seqOf(history, 'turn_started', 0));
    expect(shown(await beforeThinking.events())).toEqual(['user: remember the code word']);

    const fork = await forkOf(api, source, seqOf(history, 'assistant_message', 0));
    expect((await fork.events()).find((event) => event.kind === 'assistant_message')?.content).toEqual([content[1]]);
    expect((await fork.view()).selection).toEqual({ provider: 'fake' });
    const resumed = await fork.send('recall heron');
    expect(resumed.lastTurn?.status).toBe('completed');
    const events = await fork.events();
    expect(events.findLast((event) => event.kind === 'assistant_message')).toMatchObject({ turnId: resumed.lastTurn?.turnId, content: [content[1]] });
    expect(JSON.stringify(events)).not.toContain(secret);
  });

  it('keeps only the calls up to the chosen one, each with its result', async ({ expect }) => {
    const provider = new TwoCalls();
    const { api } = await startInProcess(makeHome(), provider);
    const source = await Session.create(api);
    await source.send(call('list_files', {}));
    const before = await source.events();
    const calls = before.flatMap((event) => (event.kind === 'tool_call' ? [event.callId] : []));
    expect(calls.length).toBeGreaterThan(1);

    const atCall = await forkOf(api, source.id, { callId: calls[0] ?? '', started: false });
    expect(shown(await atCall.events())).toEqual(['user: call list_files {}', 'bot: Looking.', 'call: list_files', expect.stringMatching(/^ok: /)]);
    const atText = await forkOf(api, source.id, seqOf(before, 'assistant_message', 0));
    expect(shown(await atText.events())).toEqual(['user: call list_files {}', 'bot: Looking.']);

    for (const fork of [atCall, atText]) {
      expect((await fork.send('go on')).lastTurn).toMatchObject({ status: 'completed' });
      const messages = provider.requests.at(-1)?.messages ?? [];
      const asked = messages.flatMap(({ role, content }) => (role === 'assistant' ? content.filter(isToolUse).map((block) => block.id) : []));
      const answered = messages.flatMap(({ role, content }) => (role === 'user' ? content.flatMap((block) => (block.type === 'tool_result' ? [block.tool_use_id] : [])) : []));
      expect(asked).toEqual(fork === atCall ? calls.slice(0, 1) : []);
      expect(answered).toEqual(asked);
      expect(JSON.stringify(messages)).not.toContain('signed');
    }
  });

  it('ends at each card of a call that needed approval, as the app shows them', async ({ expect }) => {
    const provider = new TwoCalls();
    const { api } = await startInProcess(makeHome(), provider);
    const source = await Session.create(api);
    await source.post(shell('echo told-by-the-command | tr a-z A-Z'));
    await source.approveAll();

    const places = placesIn(await source.events());
    expect(places.map(({ label }) => label)).toEqual(['user', 'bot', 'asked 1', 'asked 2', 'started 1', 'started 2', 'bot']);
    for (const [index, { at }] of places.entries()) {
      const fork = await forkOf(api, source.id, at);
      const events = await fork.events();
      const labels = placesIn(events).map(({ label }) => label);
      expect(labels).toEqual(places.slice(0, index + 1).map(({ label }) => label));
      const count = (kind: AgentEvent['kind']) => events.filter((event) => event.kind === kind).length;
      expect(count('tool_result')).toBe(count('tool_call'));

      await fork.send('go on');
      const outputs = JSON.stringify(provider.requests.at(-1)?.messages).split('TOLD-BY-THE-COMMAND').length - 1;
      expect(outputs).toBe(labels.filter((label) => label.startsWith('started')).length);
    }
  });

  it('belongs to a new Bot, with the instructions of that Bot', async ({ expect }) => {
    const provider = new FakeProvider();
    const { api } = await startInProcess(makeHome(), provider);
    const source = await Session.create(api);
    const sendAs = (session: Session, id: string, instructions: string) =>
      api.call('POST', `/v1/sessions/${session.id}/messages`, { text: 'hello', persona: { id, instructions } }).then(() => session.settled());
    await sendAs(source, 'ada', 'You are Ada.');
    const fork = await forkOf(api, source.id, seqOf(await source.events(), 'assistant_message', 0));

    expect((await sendAs(fork, 'ada-fork', 'You are the fork.')).lastTurn).toMatchObject({ status: 'completed' });
    expect(provider.requests.at(-1)?.system).toContain('You are the fork.');
    expect(provider.requests.at(-1)?.system).not.toContain('You are Ada.');
    expect((await sendAs(source, 'ada', 'You are Ada.')).lastTurn).toMatchObject({ status: 'completed' });
  });

  it('keeps the summary of a long conversation in place of what it replaced', async ({ expect }) => {
    const provider = new FakeProvider();
    const { api } = await startInProcess(makeHome({ compactAtTokens: 10_000 }), provider);
    await Session.create(api);
    const source = await Session.create(api);
    await source.send(`the launch code word is heron ${'filler '.repeat(6_000)}END-OF-FIRST`);
    await source.send('second');
    const fork = await forkOf(api, source.id, seqOf(await source.events(), 'assistant_message', -1));
    await fork.send('recall heron');
    expect(await fork.reply()).toContain('the launch code word is heron');
    const sent = JSON.stringify(provider.requests.at(-1)?.messages);
    expect(sent).toContain('Summary of the conversation so far');
    expect(sent).toContain('second');
    expect(sent).not.toContain('END-OF-FIRST');
  });

  it('refuses while a turn is open, and an unknown session or message', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const source = await Session.create(api);
    await source.send('first');
    const other = await Session.create(api);
    await other.send('elsewhere');
    await source.post(shell('echo hi'));
    const waiting = await source.settled();
    expect(waiting.status).toBe('waiting_approval');
    const first = seqOf(await source.events(), 'turn_started', 0);
    await expect(forkOf(api, source.id, first)).rejects.toThrow('the session is still working on the last message');
    await expect(forkOf(api, source.id, { seq: 1_000_000 })).rejects.toThrow('the session is still working on the last message');
    await source.approveAll();

    await expect(forkOf(api, 'nowhere', first)).rejects.toThrow('there is no such session');
    const { lastSeq } = await source.view();
    for (const at of [{ seq: lastSeq }, { seq: lastSeq + 1_000 }, seqOf(await other.events(), 'turn_started', 0), { callId: 'nothing', started: false }]) {
      await expect(forkOf(api, source.id, at)).rejects.toThrow('there is no such message in this session');
    }
    expect((await api.call<{ sessions: SessionView[] }>('GET', '/v1/sessions')).sessions).toHaveLength(2);
  });

  it('refuses trigger sessions before checking their active turn or fork point', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    const writer = new EventLog(closeLater(openDatabase(join(home.path, 'agentd.sqlite'))), new Secrets({}));
    const source = 'trigger';
    const finished = { kind: 'turn_ended', turnId: 'first', status: 'completed', reason: '' } as const;
    writer.append(source, [
      { kind: 'session_created', title: 'Trigger', origin: { kind: 'trigger', jobId: 'job', source: 'test', receivedAt: '2026-12-20T12:00:00Z' } },
      { kind: 'turn_started', turnId: 'first', text: 'first', context: '' },
      finished,
      { kind: 'turn_started', turnId: 'active', text: 'active', context: '' },
    ]);
    await expect(forkOf(api, source, { seq: 1_000_000 })).rejects.toThrow('a run that an event started cannot be forked');
    writer.append(source, [{ ...finished, turnId: 'active' }]);
    await expect(forkOf(api, source, { seq: 1_000_000 })).rejects.toThrow('a run that an event started cannot be forked');
  });

  it('is still there after the daemon restarts, and goes on with its history', async ({ expect }) => {
    const home = makeHome();
    const first = await spawnDaemon(home);
    const source = await Session.create(first.api);
    await source.send('the code word is heron');
    const { id } = await forkOf(first.api, source.id, seqOf(await source.events(), 'assistant_message', 0));
    const saved = await new Session(first.api, id).events();
    await first.kill();

    const { api } = await spawnDaemon(home);
    const fork = new Session(api, id);
    expect(await fork.events()).toEqual(saved);
    await fork.send('recall code word');
    expect(await fork.reply()).toBe('the code word is heron');
  });
});
