import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { get } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { ApiClient } from '../src/client.js';
import { startDaemon, type Daemon } from '../src/daemon.js';
import type { AgentEvent } from '../src/events.js';
import { initHome } from '../src/home/account.js';
import { reviewerPrompt } from '../src/permissions.js';
import { Secrets } from '../src/secrets.js';
import type { CallUpdate, ReportView } from '../src/voice-calls/calls.js';
import { Sentences } from '../src/voice-calls/sentences.js';
import { Cast, enlist, gate, type Scene } from './cast.js';
import { makeHome, Session, startInProcess, until, type Home } from './helpers.js';
import { Workspace } from '../src/workspace.js';
import { MockHttpMcp } from './mock-http-mcp.js';
import { delta, failing, sse, startServer } from './model-server.js';

const PHRASE = 'purple walrus lantern';
const messagesIn = ({ request }: Scene) => JSON.stringify(request.messages);
const isReport = ({ request }: Scene) => request.system.startsWith('You write the report of a voice call');

type Update = CallUpdate & { n: number };

async function readUpdates(chunks: AsyncIterable<string> | Iterable<string>, updates: Update[]) {
  let pending = '';
  for await (const chunk of chunks) {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop()!;
    for (const line of lines) {
      if (line.startsWith('data: ')) updates.push(JSON.parse(line.slice(6)) as Update);
    }
  }
  if (pending) throw new Error('Incomplete voice update');
}

it('reads the same voice updates across every split in a stream', async () => {
  const expected: Update[] = [
    { n: 1, kind: 'say', text: 'Hello, Zoë!', turnId: 'first' },
    { n: 2, kind: 'ended', status: 'completed', turnId: 'first' },
  ];
  const stream = expected.map((update) => `data: ${JSON.stringify(update)}\r\n\r\n`).join('');
  for (let split = 0; split < stream.length; split++) {
    const updates: Update[] = [];
    await readUpdates([stream.slice(0, split), stream.slice(split)], updates);
    expect(updates).toEqual(expected);
  }
  await expect(readUpdates(['data: {\n'], [])).rejects.toThrow(SyntaxError);
  await expect(readUpdates(['data: {'], [])).rejects.toThrow('Incomplete voice update');
  const failure = new Error('connection lost');
  async function* interrupted() {
    yield 'data: ';
    throw failure;
  }
  await expect(readUpdates(interrupted(), [])).rejects.toBe(failure);
});

/** Listens to a call the way the desktop app does. */
function listen(daemon: Pick<Daemon, 'url' | 'token'>, callId: string, after = 0) {
  const received: Update[] = [];
  let connected = false;
  let failure: unknown;
  const failed = (error: unknown) => { failure = error; };
  const updates = () => {
    if (failure) throw failure;
    return received;
  };
  const request = get(`${daemon.url}/v1/voice-calls/${callId}/stream?after=${after}`, { headers: { authorization: `Bearer ${daemon.token}` } }, (response) => {
    if (response.statusCode !== 200) {
      failed(new Error(`Voice stream returned HTTP ${response.statusCode}`));
      response.resume();
      return;
    }
    connected = true;
    void readUpdates(response.setEncoding('utf8'), received).catch(failed);
  });
  request.on('error', failed);
  const said = () => updates().flatMap((update) => (update.kind === 'say' ? [update.text] : [])).join('');
  return {
    connected() {
      if (failure) throw failure;
      return connected;
    },
    get updates() { return updates(); },
    said,
    hangUp: () => request.destroy(),
  };
}

async function begin(api: ApiClient, chat: Session, more: Record<string, unknown> = {}) {
  const { callId } = await api.call<{ callId: string }>('POST', `/v1/sessions/${chat.id}/voice-calls`, { voiceCall: 'standard', persona: { id: 'bot-ember', instructions: 'You are Ember.' }, ...more });
  const path = `/v1/voice-calls/${callId}`;
  return {
    callId,
    say: (text: string, heard?: string, turnId: string = randomUUID()) => api.call('POST', `${path}/turns`, { turnId, text, ...(heard !== undefined && { heard }) }),
    aside: (text: string, turnId: string) => api.call('POST', `${path}/turns`, { turnId, text, aside: true }),
    end: () => api.call('POST', `${path}/end`, {}),
    report: () => api.call<ReportView>('GET', `${path}/report`),
    written: () => until('the report', async () => (await api.call<ReportView>('GET', `${path}/report`)).state === 'ready'),
    done: (listener: ReturnType<typeof listen>, turns = 1) => until(`${turns} finished turns`, () => listener.updates.filter(({ kind }) => kind === 'ended').length >= turns),
  };
}

/** A file that takes until `release` to read. */
function heldRead(fails: boolean) {
  const held = gate();
  const original = Workspace.prototype.read;
  const read = vi.spyOn(Workspace.prototype, 'read').mockImplementation(async function (this: Workspace, path, limit) {
    if (path !== 'notes') return original.call(this, path, limit);
    await held.opened;
    if (fails) throw new Error('read failed');
    return { bytes: Buffer.from('blue heron'), truncated: false };
  });
  onTestFinished(() => {
    held.open();
    read.mockRestore();
  });
  return { release: held.open, reads: () => read.mock.calls.filter(([path]) => path === 'notes').length };
}

const everywhere = (home: Home) => readdirSync(home.path).filter((name) => /sqlite|log/.test(name) && statSync(join(home.path, name)).isFile());
const filesWith = (home: Home, text: string) => everywhere(home).filter((name) => readFileSync(join(home.path, name)).includes(text));
const typed = async (api: ApiClient, chat: Session, text: string) => {
  const turnId = randomUUID();
  await api.call('POST', `/v1/sessions/${chat.id}/messages?concurrent=1`, { turnId, text });
  await until('the typed answer', async () => (await chat.events()).some((event) => event.kind === 'turn_ended' && event.turnId === turnId));
};

describe('voice calls', () => {
  it('streams replies and reports through Home when the caller hangs up and calls again', async () => {
    const home = makeHome();
    const credentials = { email: 'owner@example.net', password: 'a test password for home' };
    await initHome(home.path, credentials.email, credentials.password, 0);
    const { daemon } = await startInProcess(home, new Cast(async () => 'Hello there.'));
    const url = daemon.homeUrl!;
    const { token } = await ApiClient.at(url, '').call<{ token: string }>('POST', '/v1/home/login', credentials);
    const api = ApiClient.at(url, token);
    const chat = await Session.create(api);
    for (const greeting of ['Hello', 'Hello again']) {
      const call = await begin(api, chat);
      const ear = listen({ url, token }, call.callId);
      try {
        await until('Home to open the call stream', ear.connected);
        await call.say(greeting);
        await call.done(ear);
        expect(ear.said()).toBe('Hello there.');
        await call.end();
        await call.written();
      } finally {
        ear.hangUp();
      }
    }
  });

  it('answers a call and hangs up while the same Bot is still working on a typed request', async () => {
    const calendar = gate();
    const cast = new Cast(async (scene) => {
      if (isReport(scene)) return 'Facts\n- New York is sunny.';
      if (scene.heard.includes('weather')) return 'New York is sunny.';
      await calendar.opened;
      return 'Your next meeting is at noon.';
    });
    const { api, daemon } = await startInProcess(makeHome(), cast);
    onTestFinished(calendar.open);
    const chat = (await enlist(api, 'Ember')).Ember!;
    await api.call('POST', `/v1/sessions/${chat.id}/messages?concurrent=1`, { turnId: 'calendar', text: 'Check my calendar' });
    await until('the calendar request to start', () => cast.scenes.length === 1);
    const call = await begin(api, chat);
    const ear = listen(daemon, call.callId);
    onTestFinished(() => { ear.hangUp(); });
    await call.say("What's the weather in New York?");
    await call.done(ear);
    expect(ear.said()).toBe('New York is sunny.');
    await call.end();
    expect((await chat.view()).status).toBe('running');

    calendar.open();
    await chat.settled();
    expect(await chat.reply()).toBe('Your next meeting is at noon.');
    const events = await chat.events();
    expect(events.filter((event) => event.kind === 'turn_ended')).toMatchObject([{ turnId: 'calendar', status: 'completed' }]);
    expect(events.filter((event) => event.kind === 'assistant_message')).toHaveLength(1);
  });

  it('speaks each sentence while the model still writes, and shows only a line in the chat', async () => {
    const held = gate();
    const cast = new Cast(async (scene) => {
      if (isReport(scene)) return `Facts\n- The phrase is ${PHRASE}.`;
      scene.write('Yes, I can hear you. What do');
      await held.opened;
      scene.write(' you need?');
      return 'Yes, I can hear you. What do you need?';
    });
    const home = makeHome();
    const { api, daemon } = await startInProcess(home, cast);
    const { Ember } = await enlist(api, 'Ember');
    const chat = Ember!;
    const push = `/v1/notifications/devices/${randomUUID()}`;
    await api.call('PUT', push, { showPreview: true });
    const call = await begin(api, chat);
    const ear = listen(daemon, call.callId);
    await call.say(`Can you hear me? ${PHRASE}`);
    await until('the first sentence', () => ear.said() !== '');
    expect(ear.updates).toMatchObject([{ kind: 'say', text: 'Yes, I can hear you. ' }]);
    held.open();
    await call.done(ear);
    expect(ear.said()).toBe('Yes, I can hear you. What do you need?');
    expect(cast.scenes[0]?.request.system).toContain('This is a live voice call');

    expect(await chat.events()).toMatchObject([{ kind: 'session_created' }]);
    expect(filesWith(home, PHRASE)).toEqual(['call-words.sqlite']);
    expect(await api.call('GET', '/v1/search?query=walrus')).toEqual({ hits: [], total: 0 });
    expect((await chat.view()).status).toBe('idle');
    await call.end();
    await call.written();
    expect((await chat.events()).slice(1)).toMatchObject([{ kind: 'call_ended', callId: call.callId }, { kind: 'call_report', callId: call.callId, text: '' }]);
    expect(await call.report()).toEqual({ state: 'ready', text: `Facts\n- The phrase is ${PHRASE}.` });

    expect(filesWith(home, 'Can you hear me?')).toEqual([]);
    expect(readFileSync(join(home.path, 'call-words.sqlite')).includes(PHRASE)).toBe(false);
    expect(await api.call('GET', '/v1/search?query=walrus')).toEqual({ hits: [], total: 0 });
    expect(await api.call('POST', `${push}/collect`, {})).toEqual({ waiting: [] });
    expect((await api.call<{ sessions: unknown[] }>('GET', '/v1/sessions')).sessions).toHaveLength(1);
    ear.hangUp();
  });

  it('holds a secret split across sentences without delaying the safe sentence before it', async () => {
    const cast = new Cast((scene) => {
      scene.write('Ready. Purple lantern. Next');
      return 'Ready. Purple lantern. Next word.';
    });
    const { api, daemon } = await startInProcess(makeHome({}, { PHRASE: 'Purple lantern. Next word' }), cast);
    const call = await begin(api, await Session.create(api));
    const ear = listen(daemon, call.callId);
    await call.say('What is the phrase?');
    await call.done(ear);
    expect(ear.updates[0]).toMatchObject({ kind: 'say', text: 'Ready. ' });
    expect(ear.said()).toBe('Ready. [redacted:PHRASE].');
    ear.hangUp();
  });

  it('knows the chat during a call, and the call in later messages and calls', async () => {
    const REPORT = 'Facts\n- The party is on Friday.\nCorrections\n- Friday replaced Thursday.\nOpen questions\n- Order the cake.';
    const cast = new Cast((scene) => (isReport(scene) ? REPORT : 'Noted.'));
    const { api, daemon } = await startInProcess(makeHome(), cast);
    const { Ember } = await enlist(api, 'Ember');
    const chat = Ember!;
    await typed(api, chat, 'My sister is called Marisol');
    const call = await begin(api, chat);
    const ear = listen(daemon, call.callId);
    for (const [at, text] of ['The gate code is 4719.', "Let's hold the party on Thursday.", 'Actually, make that Friday.', 'We still have to order the cake.'].entries()) {
      await call.say(text);
      await call.done(ear, at + 1);
    }
    const during = messagesIn(cast.scenes.at(-1)!);
    expect(during).toContain('My sister is called Marisol');
    expect(during).toContain('The gate code is 4719.');
    await call.end();
    await call.written();
    const source = messagesIn(cast.scenes.find(isReport)!);
    for (const fact of ['4719', 'Thursday', 'Friday', 'cake']) expect(source).toContain(fact);
    expect(source).not.toContain('Marisol');

    await typed(api, chat, 'When is the party?');
    expect(messagesIn(cast.scenes.at(-1)!)).toContain('The party is on Friday.');
    const next = await begin(api, chat);
    const again = listen(daemon, next.callId);
    await next.say('What did we still have to do?');
    await next.done(again);
    const second = messagesIn(cast.scenes.at(-1)!);
    expect(second).toContain('Order the cake.');
    expect(second).toContain('My sister is called Marisol');
    await next.end();
  });

  it('gives a typed message the words of the call while the report is missing, and writes the report later', async () => {
    let refusing = true;
    const cast = new Cast((scene) => {
      if (isReport(scene) && refusing) throw new Error('the model is away');
      return isReport(scene) ? 'Facts\n- The code is 4719.' : 'Noted.';
    });
    const home = makeHome();
    const { api, daemon } = await startInProcess(home, cast, { calls: { retryMs: [150] } });
    const { Ember } = await enlist(api, 'Ember');
    const call = await begin(api, Ember!);
    const ear = listen(daemon, call.callId);
    await call.say('The gate code is 4719.');
    await call.done(ear);
    await call.end();
    await typed(api, Ember!, 'What was the code?');
    expect(messagesIn(cast.scenes.findLast((scene) => !isReport(scene))!)).toContain('User: The gate code is 4719.');
    await until('the failure', async () => (await call.report()).state === 'failed');
    expect(filesWith(home, 'gate code is 4719')).toEqual(['call-words.sqlite']);
    refusing = false;
    await call.written();
    expect(filesWith(home, 'gate code is 4719')).toEqual([]);
  });

  it('reports a call that a crash cut off, and never takes it up as a call again', async () => {
    const home = makeHome();
    const never = gate();
    const before = new Cast(async ({ heard }) => {
      if (heard.includes('second')) await never.opened;
      return 'Noted.';
    });
    const { api, daemon } = await startInProcess(home, before);
    const { Ember } = await enlist(api, 'Ember');
    const call = await begin(api, Ember!);
    const ear = listen(daemon, call.callId);
    await call.say('The gate code is 4719.');
    await call.done(ear);
    await call.say('And a second thing.');
    await until('the second request', () => before.scenes.length === 2);
    await daemon.stop();

    const after = new Cast((scene) => (isReport(scene) ? 'Facts\n- The code is 4719.' : 'Noted, in writing.'));
    const next = await startInProcess(home, after);
    const report = () => next.api.call<ReportView>('GET', `/v1/voice-calls/${call.callId}/report`);
    await until('the report', async () => (await report()).state === 'ready');
    // The request that was open is answered in the chat, and then the report is written.
    expect(after.scenes.map(isReport)).toEqual([false, true]);
    expect(messagesIn(after.scenes[1]!)).toContain('And a second thing.');
    const events = await new Session(next.api, Ember!.id).events();
    expect(events.filter(({ kind }) => kind === 'call_ended')).toHaveLength(1);
    expect(events.filter(({ kind }) => kind === 'call_result')).toMatchObject([{ status: 'completed', text: 'Noted, in writing.' }]);
    await expect(next.api.call('POST', `/v1/voice-calls/${call.callId}/turns`, { turnId: 'late', text: 'Hello?' })).rejects.toThrow('This call has ended.');
  });

  it('never answers a turn whose words are missing, as after a restored backup', async () => {
    const home = makeHome();
    const never = gate();
    const { api, daemon } = await startInProcess(home, new Cast(async () => {
      await never.opened;
      return 'never';
    }));
    const { Ember } = await enlist(api, 'Ember');
    const call = await begin(api, Ember!);
    await call.say('The gate code is 4719.');
    await until('the words', () => filesWith(home, '4719').length > 0);
    await daemon.stop();
    rmSync(join(home.path, 'call-words.sqlite'));
    const after = new Cast(() => 'Hello.');
    const next = await startInProcess(home, after);
    expect((await next.api.call<{ status: string }>('GET', `/v1/sessions/${call.callId}`)).status).toBe('idle');
    await typed(next.api, new Session(next.api, Ember!.id), 'Hello');
    expect(after.scenes).toHaveLength(1);
  });

  it('shows the approval card in the chat, ignores a spoken yes, and keeps the record of the action', async () => {
    const cast = new Cast((scene) => {
      if (isReport(scene)) return 'Actions taken\n- Wrote walk.txt.';
      if (scene.results.length > 0) return 'It is written.';
      return { tool: 'write_file', input: { path: 'walk.txt', content: 'leash' } };
    });
    const home = makeHome();
    const { api, daemon } = await startInProcess(home, cast);
    const { Ember } = await enlist(api, 'Ember');
    const chat = Ember!;
    const call = await begin(api, chat);
    const ear = listen(daemon, call.callId);
    await call.say('Write a packing list');
    await until('the card', async () => (await chat.view()).approvals.length === 1);
    await until('the wait', () => ear.updates.some(({ kind }) => kind === 'waiting'));
    await expect(call.say('yes')).rejects.toThrow('approval card');
    expect(home.read('walk.txt')).toBeNull();
    // The automatic review of the action read the words, and saved none of them.
    expect(cast.scenes.some(({ request }) => request.system === reviewerPrompt)).toBe(true);
    expect(filesWith(home, 'Write a packing list')).toEqual(['call-words.sqlite']);
    // The card outlasts the call, and the report waits for the outcome.
    await call.end();
    expect((await call.report()).state).toBe('writing');
    const [card] = (await chat.view()).approvals;
    await chat.decide(card!.callId, 'approve');
    await call.written();
    expect(home.read('walk.txt')).toBe('leash');
    expect(messagesIn(cast.scenes.find(isReport)!)).toContain('You used write_file');
    const kinds = (await chat.events()).map(({ kind }) => kind);
    expect(kinds).toEqual(expect.arrayContaining(['tool_call', 'waiting_approval', 'approval_decided', 'tool_result', 'call_ended', 'call_report']));
    expect(kinds).not.toContain('turn_started');
    expect(kinds).not.toContain('assistant_message');
    const { entries } = await api.call<{ entries: { tool: string }[] }>('GET', '/v1/approvals/history?format=json');
    expect(entries.map((entry) => entry.tool)).toContain('write_file');
  });

  it.each([false, true])('answers a question on the side of a running action, then goes on with the action (failure %s)', async (fails) => {
    const { release, reads } = heldRead(fails);
    const cast = new Cast(({ heard, results, request }) => {
      if (request.system.startsWith('You write the report')) return 'Facts\n- Blue heron, and Paris.';
      if (results.length > 0) return results.join(' ');
      return heard.includes('capital') || heard.includes('in between') ? 'Paris.' : { tool: 'read_file', input: { path: 'notes' } };
    });
    const home = makeHome();
    const { api, daemon } = await startInProcess(home, cast);
    const { Ember } = await enlist(api, 'Ember');
    const call = await begin(api, Ember!);
    const ear = listen(daemon, call.callId);
    await call.say('Please read notes', undefined, 'first');
    await until('the action', () => ear.updates.some(({ kind, turnId }) => kind === 'acting' && turnId === 'first'));
    await call.aside('What is the capital of France?', 'second');
    await call.done(ear);
    expect(ear.updates.slice(1)).toMatchObject([{ kind: 'say', turnId: 'second', text: 'Paris.' }, { kind: 'ended', turnId: 'second', status: 'completed' }]);
    const side = cast.scenes.at(-1)!;
    expect(side.request).toMatchObject({ allowTools: false, tools: [] });
    expect(messagesIn(side)).toContain('Please read notes');
    release();
    await call.done(ear, 2);
    const outcome = fails ? 'read failed' : 'blue heron';
    expect(ear.updates.findLast(({ kind }) => kind === 'say')).toMatchObject({ turnId: 'first', text: outcome });
    expect(reads()).toBe(1);
    await call.say('What did I ask in between?');
    await call.done(ear, 3);
    expect(messagesIn(cast.scenes.at(-1)!)).toContain('User: What is the capital of France?');
    await call.end();
    await call.written();
    expect(messagesIn(cast.scenes.find(isReport)!)).toContain('What is the capital of France?');
    expect(filesWith(home, 'capital of France')).toEqual([]);
    // The chat shows the action, the line and the report, and nothing that was said.
    expect((await Ember!.events()).map(({ kind }) => kind)).toEqual(['session_created', 'tool_call', 'tool_started', 'tool_result', 'call_ended', 'call_report']);
  });

  it('gives a change that was asked for during an action to the request that runs it', async () => {
    const { release } = heldRead(false);
    const cast = new Cast((scene) => {
      if (isReport(scene)) return 'Facts';
      if (scene.request.tools.length === 0) return 'Okay, I will.';
      if (scene.results.length === 0) return { tool: 'read_file', input: { path: 'notes' } };
      return messagesIn(scene).includes('in capitals') ? 'BLUE HERON.' : 'Blue heron.';
    });
    const { api, daemon } = await startInProcess(makeHome(), cast);
    const { Ember } = await enlist(api, 'Ember');
    const call = await begin(api, Ember!);
    const ear = listen(daemon, call.callId);
    await call.say('Please read notes', undefined, 'first');
    await until('the action', () => ear.updates.some(({ kind }) => kind === 'acting'));
    await call.aside('Hey, write the report in capitals', 'second');
    await call.done(ear);
    release();
    await call.done(ear, 2);
    expect(ear.updates.filter(({ kind }) => kind === 'say')).toMatchObject([{ turnId: 'second', text: 'Okay, I will.' }, { turnId: 'first', text: 'BLUE HERON.' }]);
    // The next request does not hear of it twice, and neither does the report.
    await call.say('Thanks');
    await call.done(ear, 3);
    expect(messagesIn(cast.scenes.at(-1)!).split('in capitals')).toHaveLength(2);
    await call.end();
    await call.written();
    expect(messagesIn(cast.scenes.find(isReport)!).split('in capitals')).toHaveLength(2);
  });

  it('never lets a question on the side settle an approval card or run a tool', async () => {
    const cast = new Cast((scene) => (isReport(scene) ? 'Open questions\n- The note.' : scene.heard.includes('capital') ? 'Paris.' : { tool: 'write_file', input: { path: 'note', content: 'test' } }));
    const home = makeHome();
    const { api, daemon } = await startInProcess(home, cast);
    const { Ember } = await enlist(api, 'Ember');
    const call = await begin(api, Ember!);
    const ear = listen(daemon, call.callId);
    await call.say('Write a note');
    await until('the card', async () => (await Ember!.view()).approvals.length === 1);
    const { approvals } = await Ember!.view();
    await call.aside('The capital of France?', 'second');
    await call.done(ear);
    await call.aside('Yes, approve it', 'third');
    await call.done(ear, 2);
    expect(ear.updates.filter(({ kind }) => kind === 'ended')).toMatchObject([{ turnId: 'second', status: 'completed' }, { turnId: 'third', status: 'failed' }]);
    expect((await Ember!.view()).approvals).toEqual(approvals);
    expect((await Ember!.events()).some(({ kind }) => kind === 'approval_decided')).toBe(false);
    expect(home.read('note')).toBeNull();
    await Ember!.decide(approvals[0]!.callId, 'deny');
    await call.end();
  });

  it('takes a question on the side as the next turn once the action is over', async () => {
    const cast = new Cast((scene) => (isReport(scene) ? 'Facts' : 'Noted.'));
    const { api, daemon } = await startInProcess(makeHome(), cast);
    const { Ember } = await enlist(api, 'Ember');
    const call = await begin(api, Ember!);
    const ear = listen(daemon, call.callId);
    await call.say('Hello', undefined, 'first');
    await call.done(ear);
    await call.aside('And now?', 'late');
    await call.done(ear, 2);
    expect(cast.scenes.at(-1)!.request.tools.length).toBeGreaterThan(0);
    expect(cast.scenes.at(-1)!.request.messages).toHaveLength(3);
    await call.end();
  });

  it('reports a crash with a question on the side once, and deletes the words of both', async () => {
    const { release } = heldRead(false);
    const never = gate();
    const home = makeHome();
    const { api, daemon } = await startInProcess(home, new Cast(async ({ heard }) => {
      if (!heard.includes('capital')) return { tool: 'read_file', input: { path: 'notes' } };
      await never.opened;
      return 'never';
    }));
    const { Ember } = await enlist(api, 'Ember');
    const call = await begin(api, Ember!);
    const ear = listen(daemon, call.callId);
    await call.say('Please read notes');
    await until('the action', () => ear.updates.some(({ kind }) => kind === 'acting'));
    await call.aside('The capital of France?', 'second');
    await until('the words', () => filesWith(home, 'capital of France').length > 0);
    release();
    await daemon.stop();
    const after = new Cast((scene) => (isReport(scene) ? 'Facts\n- Notes.' : 'Noted.'));
    const next = await startInProcess(home, after);
    await until('the report', async () => (await next.api.call<ReportView>('GET', `/v1/voice-calls/${call.callId}/report`)).state === 'ready');
    expect(after.scenes.map(isReport)).toEqual([false, false, true]);
    expect(messagesIn(after.scenes[2]!)).toContain('The capital of France?');
    expect((await new Session(next.api, Ember!.id).events()).filter(({ kind }) => kind === 'call_ended')).toHaveLength(1);
    expect(filesWith(home, 'capital of France')).toEqual([]);
  });

  it('keeps the apps that are blocked for a Bot out of its calls', async () => {
    const mock = await MockHttpMcp.start();
    const cast = new Cast((scene) => (isReport(scene) ? 'Facts' : scene.results.length > 0 ? 'I may not.' : { tool: 'mcp__notes__read_note', input: {} }));
    const { api, daemon } = await startInProcess(makeHome(), cast);
    await api.call('POST', '/v1/connectors', { name: 'notes', server: { type: 'http', url: mock.url } });
    const { Ember } = await enlist(api, 'Ember');
    await api.call('PUT', '/v1/permissions', { botId: 'bot-ember', blocked: { notes: true } });
    const call = await begin(api, Ember!);
    const ear = listen(daemon, call.callId);
    await call.say('Read my note');
    await call.done(ear);
    expect(cast.scenes[0]!.request.tools.map(({ name }) => name)).not.toContain('mcp__notes__read_note');
    expect((await Ember!.events()).filter(({ kind }) => kind === 'tool_result')).toMatchObject([{ status: 'denied' }]);
    expect(mock.calls).toEqual([]);
    await call.end();
  });

  it('replaces an answer that the caller interrupts, and tells the model what was heard', async () => {
    const never = gate();
    const cast = new Cast(async (scene) => {
      if (isReport(scene)) return 'Facts\n- None.';
      if (!scene.heard.endsWith('long story')) return 'Fine.';
      scene.write('Once there was a fox. It lived in');
      await never.opened;
      return 'never';
    });
    const { api, daemon } = await startInProcess(makeHome(), cast);
    const { Ember } = await enlist(api, 'Ember');
    const call = await begin(api, Ember!);
    const ear = listen(daemon, call.callId);
    await call.say('Tell me a long story');
    await until('the first sentence', () => ear.said() !== '');
    await call.say('Stop. What time is it?', 'Once there was a fox.');
    await call.done(ear, 2);
    expect(ear.updates.filter(({ kind }) => kind === 'ended')).toMatchObject([{ status: 'cancelled' }, { status: 'completed' }]);
    expect(messagesIn(cast.scenes.at(-1)!)).toContain('They heard only: \\"Once there was a fox.\\"');
    await call.end();
  });

  it('takes turns that arrive together in order, and speaks only for the last one', async () => {
    const cast = new Cast(async (scene) => {
      if (isReport(scene)) return 'Facts\n- A table.';
      if (scene.heard.endsWith('Friday night.')) return 'For how many?';
      await new Promise((resolve) => scene.signal.addEventListener('abort', resolve));
      scene.write('Late words. And more.');
      return 'never';
    });
    const { api, daemon } = await startInProcess(makeHome(), cast);
    const { Ember } = await enlist(api, 'Ember');
    const call = await begin(api, Ember!);
    const ear = listen(daemon, call.callId);
    const turn = (turnId: string, text: string) => api.call('POST', `/v1/voice-calls/${call.callId}/turns`, { turnId, text, joins: true });
    await call.say('I want');
    await until('the first request', () => cast.scenes.length === 1);
    await Promise.all([turn('second', 'I want to book'), turn('third', 'I want to book a table for Friday night.')]);
    await until('the last answer', () => ear.updates.some((update) => update.kind === 'ended' && update.turnId === 'third'));
    expect(ear.updates.flatMap((update) => (update.kind === 'say' && update.turnId === 'third' ? [update.text] : []))).toEqual(['For how many?']);
    expect(ear.updates.some((update) => update.kind === 'say' && update.turnId === 'second')).toBe(false);
    expect(messagesIn(cast.scenes.at(-1)!)).toContain('It replaces the message before it.');
    await call.end();
  });

  it('goes on after a short connection loss, and ends when nobody comes back', async () => {
    const cast = new Cast((scene) => (isReport(scene) ? 'Facts\n- Hello.' : 'Hello there.'));
    const { api, daemon } = await startInProcess(makeHome(), cast, { calls: { leaseMs: 300 } });
    const { Ember } = await enlist(api, 'Ember');
    const call = await begin(api, Ember!);
    const first = listen(daemon, call.callId);
    await call.say('Hello');
    await call.done(first);
    const last = first.updates.at(-1)!.n;
    first.hangUp();
    const second = listen(daemon, call.callId, last);
    await call.say('Are you still there?');
    await call.done(second);
    expect(second.updates.every(({ n }) => n > last)).toBe(true);
    second.hangUp();
    await until('the end of the call', async () => (await Ember!.events()).some(({ kind }) => kind === 'call_ended'));
  });

  it.each(['local only', 'cloud default'])('streams an offline call and writes its report without Skydocked Home or tools (%s)', async (setup) => {
    const answer = (text: string) => sse(delta({ content: text }, 'stop'), '[DONE]');
    const info = failing(200, { capabilities: ['completion'] });
    const held = gate();
    const local = await startServer(info, answer('Ready.'), info, (response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(`data: ${JSON.stringify(delta({ content: 'Bring a towel. It' }))}\n\n`);
      void held.opened.then(() => response.end(`data: ${JSON.stringify(delta({ content: ' might rain.' }, 'stop'))}\n\ndata: [DONE]\n\n`));
    }, info, answer('Facts\n- Bring a towel.'));
    const ollama = { kind: 'ollama', baseURL: local.url.replace('127.0.0.1', 'localhost'), model: 'local-model' };
    const cloud = setup === 'cloud default' ? await startServer(answer('no')) : null;
    const home = cloud ? makeHome(
      { provider: { kind: 'openai', model: 'default', baseURL: cloud.url }, providers: [ollama] },
      { OPENAI_API_KEY: 'test-default-key' },
    ) : makeHome({ provider: ollama });
    // Without a provider override, the test uses the real adapters.
    const daemon = await startDaemon(home.path, { openVault: () => Promise.reject(new Error('closed')) });
    onTestFinished(() => daemon.stop());
    expect(daemon.homeUrl).toBeNull();
    const api = new ApiClient(daemon.url, daemon.token);
    const route = { voiceCall: 'offline', selection: { provider: 'ollama', model: 'chosen:8b' } };
    expect(await api.call('POST', '/v1/voice/preflight', route)).toEqual({ ok: true });
    const chat = await Session.create(api);
    const call = await begin(api, chat, route);
    const ear = listen(daemon, call.callId);
    await call.say('What should I pack?');
    try {
      await until('the first offline sentence', () => ear.said() !== '');
      expect(ear.said()).toBe('Bring a towel. ');
    } finally {
      held.open();
    }
    await call.done(ear);
    expect(ear.said()).toBe('Bring a towel. It might rain.');
    await call.end();
    await call.written();
    const asked = local.received.filter(({ url }) => url === '/v1/chat/completions');
    expect(asked).toHaveLength(3);
    for (const { body } of asked) {
      expect(body.model).toBe('chosen:8b:local');
      expect(body).not.toHaveProperty('tools');
    }
    if (cloud) expect(cloud.received).toEqual([]);
  });

  it('leaves no line for a call in which nobody spoke', async () => {
    const { api } = await startInProcess(makeHome(), new Cast(() => 'Hi.'));
    const chat = await Session.create(api);
    const call = await begin(api, chat, { persona: undefined });
    await call.end();
    expect((await chat.events()).map(({ kind }) => kind)).toEqual(['session_created']);
    await expect(call.report()).rejects.toThrow('no report');
  });

  it('keeps a call out of the requests that a typed message can continue or stop', async () => {
    const cast = new Cast((scene) => (isReport(scene) ? 'Facts\n- Zebra crossing.' : 'Done.'));
    const { api, daemon } = await startInProcess(makeHome(), cast);
    const { Ember } = await enlist(api, 'Ember');
    const call = await begin(api, Ember!);
    const ear = listen(daemon, call.callId);
    await call.say('Tell me about the zebra crossing plan');
    await call.done(ear);
    await typed(api, Ember!, 'More about the zebra crossing plan');
    const events = await Ember!.events();
    const answered = events.find((event): event is Extract<AgentEvent, { kind: 'turn_started' }> => event.kind === 'turn_started');
    expect(answered?.task?.id).not.toBe(call.callId);
    await call.end();
  });

  it('asks aloud instead of showing a question card', async () => {
    const cast = new Cast((scene) => (isReport(scene) ? 'Facts\n- x' : scene.results.length > 0 ? 'Which color would you like?' : { tool: 'ask_question', input: { questions: [] } }));
    const { api, daemon } = await startInProcess(makeHome(), cast);
    const { Ember } = await enlist(api, 'Ember');
    const call = await begin(api, Ember!);
    const ear = listen(daemon, call.callId);
    await call.say('Paint the door');
    await call.done(ear);
    expect(ear.said()).toBe('Which color would you like?');
    expect(cast.scenes.at(-1)?.results.join()).toContain('Ask the question aloud');
    await call.end();
  });
});

describe('a task that outlives its call', () => {
  const FULL = '# Lighthouses\n\nBell Rock is the oldest. Fastnet is the tallest.';
  const isOver = ({ request }: Scene) => request.messages.some(({ role, content }) => role === 'user' && JSON.stringify(content).includes('The user has hung up'));
  const kindsOf = async (chat: Session) => (await chat.events()).map((event) => ('status' in event ? `${event.kind}:${event.status}` : event.kind));
  const resultsOf = async (chat: Session) => (await chat.events()).flatMap((event) => (event.kind === 'call_result' ? [event] : []));
  const resultIn = (chat: Session, count = 1) => until(`${count} results in the chat`, async () => {
    const results = await resultsOf(chat);
    return results.length >= count && results;
  });
  /** Reads `notes`, and then answers in full only when it knows that nobody listens any more. */
  type Said = string | { tool: string; input: unknown };
  const researcher = (scene: Scene): Said => {
    if (isReport(scene)) return 'Actions taken\n- Read the notes.';
    if (scene.results.length === 0 && !scene.request.messages.some(({ role }) => role === 'assistant')) return { tool: 'read_file', input: { path: 'notes' } };
    return isOver(scene) ? FULL : 'Bell Rock. Want more?';
  };

  async function working(play: (scene: Scene) => Said | Promise<Said> = researcher, options: Parameters<typeof startInProcess>[2] = {}) {
    const { release, reads } = heldRead(false);
    const cast = new Cast(play);
    const home = makeHome();
    const { api, daemon } = await startInProcess(home, cast, options);
    const { Ember } = await enlist(api, 'Ember');
    const chat = Ember!;
    const call = await begin(api, chat);
    const ear = listen(daemon, call.callId);
    await call.say(`Compare the lighthouses, ${PHRASE}`, undefined, 'research');
    await until('the action', () => ear.updates.some(({ kind }) => kind === 'acting'));
    return { release, reads, cast, home, api, daemon, chat, call, ear };
  }

  it('lets a result with text from outside change no setting without a card', async () => {
    const asked = 'Use the dark theme.';
    const isChat = ({ request }: Scene) => JSON.stringify(request.messages.at(-1)).includes(asked);
    const { release, api, chat, call } = await working((scene) => (isChat(scene) ? { tool: 'change_setting', input: { change: { setting: 'theme', value: 'dark' } } } : researcher(scene)));
    await api.call('POST', '/v1/desktop/settings', { shown: { primaryBot: null, pinnedBots: [], theme: 'light', accent: 'Blue', density: 'cozy', sendKey: 'enter', sound: true, notifications: true }, done: [] });
    await call.end();
    release();
    await call.written();
    expect((await chat.send(asked)).approvals).toMatchObject([{ tool: 'change_setting' }]);
  });

  it('finishes after the caller hangs up, and gives the chat the full result once', async () => {
    const { release, reads, home, api, chat, call } = await working();
    const push = `/v1/notifications/devices/${randomUUID()}`;
    await api.call('PUT', push, { showPreview: true });
    await call.end();
    expect((await chat.events()).slice(-2)).toMatchObject([{ kind: 'call_ended', callId: call.callId }, { kind: 'call_task', callId: call.callId, turnId: 'research' }]);
    expect((await chat.view()).status).toBe('running');
    release();
    await call.written();
    expect(await kindsOf(chat)).toEqual(['session_created', 'tool_call', 'tool_started', 'call_ended', 'call_task', 'tool_result:ok', 'call_result:completed', 'call_report']);
    expect(await resultsOf(chat)).toMatchObject([{ turnId: 'research', text: FULL }]);
    expect(reads()).toBe(1);
    expect((await chat.view()).status).toBe('idle');
    const [result] = await resultsOf(chat);
    expect(await api.call('GET', '/v1/search?query=Fastnet')).toMatchObject({ hits: [{ sessionId: chat.id, seq: result!.seq, role: 'assistant' }], total: 1 });
    // What the caller said stays out of everything that reads the log.
    expect(filesWith(home, PHRASE)).toEqual([]);
    expect(await api.call('GET', '/v1/search?query=walrus')).toEqual({ hits: [], total: 0 });
    expect(await api.call('POST', `${push}/collect`, {})).toMatchObject({ waiting: [{ message: { kind: 'reply', sessionId: chat.id, body: '# Lighthouses Bell Rock is the oldest. Fastnet is the tallest.' } }] });
  });

  it('makes a change that was asked for during an action, also when the caller hangs up before the action ends', async () => {
    const { release, chat, call, cast } = await working((scene) => {
      if (scene.request.tools.length === 0 && !isReport(scene)) return 'Okay, I will.';
      return isOver(scene) ? (messagesIn(scene).includes('in capitals') ? FULL.toUpperCase() : FULL) : researcher(scene);
    });
    await call.aside('Write it in capitals', 'change');
    await until('the promise', () => cast.scenes.some(({ request }) => request.tools.length === 0));
    await call.end();
    release();
    await call.written();
    expect((await resultsOf(chat)).find(({ turnId }) => turnId === 'research')).toMatchObject({ status: 'completed', text: FULL.toUpperCase() });
    expect(messagesIn(cast.scenes.find(isReport)!).split('in capitals')).toHaveLength(2);
  });

  it('writes the answer again in full when the caller hangs up while it is spoken', async () => {
    const never = gate();
    const cast = new Cast(async (scene) => {
      if (isReport(scene)) return 'Facts';
      if (isOver(scene)) return FULL;
      scene.write('Bell Rock. Want');
      await never.opened;
      return 'never';
    });
    const { api, daemon } = await startInProcess(makeHome(), cast);
    const { Ember } = await enlist(api, 'Ember');
    const call = await begin(api, Ember!);
    const ear = listen(daemon, call.callId);
    await call.say('Compare the lighthouses');
    await until('the first sentence', () => ear.said() !== '');
    await call.end();
    expect(await resultIn(Ember!)).toMatchObject([{ status: 'completed', text: FULL }]);
  });

  it('adds nothing to the chat when the last words were only a goodbye', async () => {
    const { release, chat, call, cast } = await working((scene) => (isOver(scene) && !isReport(scene) ? 'NOTHING' : researcher(scene)));
    await call.end();
    release();
    expect(await resultIn(chat)).toMatchObject([{ status: 'completed', text: '' }]);
    await call.written();
    const transcript = messagesIn(cast.scenes.find(isReport)!);
    expect(transcript).toContain('Compare the lighthouses');
    expect(transcript).not.toMatch(/NOTHING|has hung up/);
  });

  it('goes on after a lost connection', async () => {
    const { release, chat, ear } = await working(researcher, { calls: { leaseMs: 100 } });
    ear.hangUp();
    await until('the end of the call', async () => (await kindsOf(chat)).includes('call_task'));
    release();
    expect(await resultIn(chat)).toMatchObject([{ status: 'completed', text: FULL }]);
  });

  it('writes an answer in full that came while the connection was lost, unless the caller came back for it', async () => {
    const lost = await working((scene) => (isReport(scene) ? 'Facts' : messagesIn(scene).includes('The user has hung up') ? FULL : researcher(scene)), { calls: { leaseMs: 1_500 } });
    lost.ear.hangUp();
    await new Promise((resolve) => setTimeout(resolve, 200));
    lost.release();
    expect(await resultIn(lost.chat)).toMatchObject([{ status: 'completed', text: FULL }]);
    await lost.call.written();
    expect(lost.reads()).toBe(1);
    expect(messagesIn(lost.cast.scenes.find(isReport)!)).not.toContain('has hung up');
  });

  it('gives no result for an answer that the caller came back to hear', async () => {
    const { release, daemon, chat, call, ear, cast } = await working(researcher, { calls: { leaseMs: 5_000 } });
    const last = ear.updates.at(-1)!.n;
    ear.hangUp();
    await new Promise((resolve) => setTimeout(resolve, 100));
    release();
    await until('the spoken answer', () => cast.scenes.length === 2);
    const again = listen(daemon, call.callId, last);
    await call.done(again);
    await call.end();
    await call.written();
    expect(await resultsOf(chat)).toEqual([]);
  });

  it('goes on after a new call in the same chat', async () => {
    const { release, api, chat, call } = await working();
    const next = await begin(api, chat);
    release();
    expect(await resultIn(chat)).toMatchObject([{ callId: call.callId, status: 'completed', text: FULL }]);
    await next.end();
  });

  it.each(['live', 'over'])('goes on after the daemon restarts during a call that is %s', async (call) => {
    const first = await working();
    if (call === 'over') await first.call.end();
    first.release();
    await first.daemon.stop();
    const cast = new Cast(researcher);
    const { api } = await startInProcess(first.home, cast);
    const chat = new Session(api, first.chat.id);
    expect(await resultIn(chat)).toMatchObject([{ turnId: 'research', status: 'completed', text: FULL }]);
    await until('the report', async () => (await kindsOf(chat)).includes('call_report'));
    const kinds = await kindsOf(chat);
    expect(kinds.filter((kind) => /^call_(ended|task|result)/.test(kind))).toEqual(['call_ended', 'call_task', 'call_result:completed']);
    expect(kinds.filter((kind) => kind === 'tool_call')).toHaveLength(1);
  });

  it('stops from the chat, and says so there', async () => {
    const { release, api, chat, call, cast } = await working();
    await call.end();
    const stopped = api.call('POST', `/v1/sessions/${chat.id}/stop`, { turnId: 'research' });
    await resultIn(chat);
    release();
    expect(await stopped).toEqual({ result: 'stopped' });
    expect(await resultIn(chat)).toMatchObject([{ turnId: 'research', status: 'cancelled', text: '' }]);
    expect((await chat.view()).status).toBe('idle');
    expect(cast.scenes.filter((scene) => !isReport(scene))).toHaveLength(1);
  });

  it('answers a question on the side as well', async () => {
    const held = gate();
    const { release, chat, call } = await working(async (scene) => {
      if (isReport(scene) || scene.request.tools.length > 0) return researcher(scene);
      if (!isOver(scene)) await held.opened;
      return 'Paris.';
    });
    await call.aside('The capital of France?', 'aside');
    await call.end();
    release();
    const results = await resultIn(chat, 2);
    expect(Object.fromEntries(results.map(({ turnId, text }) => [turnId, text]))).toEqual({ research: FULL, aside: 'Paris.' });
  });

  it('keeps words that arrive just before the caller hangs up', async () => {
    const cast = new Cast((scene) => (isReport(scene) ? 'Facts' : isOver(scene) ? FULL : 'Bell Rock.'));
    const { api } = await startInProcess(makeHome(), cast);
    const { Ember } = await enlist(api, 'Ember');
    const call = await begin(api, Ember!);
    await Promise.all([call.say('Hello'), call.say('Compare the lighthouses', undefined, 'last'), call.end()]);
    expect((await resultIn(Ember!)).at(-1)).toMatchObject({ turnId: 'last', status: 'completed' });
  });

  it('gives later messages the full result', async () => {
    const { release, api, chat, call, cast } = await working();
    await call.end();
    release();
    await call.written();
    await typed(api, chat, 'Make it shorter');
    expect(messagesIn(cast.scenes.at(-1)!)).toContain('Fastnet is the tallest.');
    const [result] = await resultsOf(chat);
    const scenes = cast.scenes.length;
    await api.call('POST', `/v1/sessions/${chat.id}/messages?concurrent=1&replyTo=t${result!.seq}`, { turnId: 'reply', text: '> Bell Rock\n\nWhen was it built?' });
    await until('the reply', () => cast.scenes.length > scenes);
    expect(messagesIn(cast.scenes.at(-1)!)).toContain('Fastnet is the tallest.');
  });

  it.each(['live', 'over'])('brings back what a background worker found when it ends during a call that is %s', async (state) => {
    const held = gate();
    const cast = new Cast(async (scene) => {
      if (isReport(scene)) return 'Facts';
      if (scene.heard.includes('Anything else?')) return 'No.';
      if (scene.heard.includes('dig deep')) {
        await held.opened;
        return 'Bell Rock wins.';
      }
      if (scene.heard.includes('Bell Rock wins.')) return messagesIn(scene).includes('Compare the lighthouses') ? FULL : 'What was this about?';
      return scene.results.length > 0 ? 'I started on it.' : { tool: 'spawn_subagent', input: { title: 'Dig', task: 'dig deep' } };
    });
    const { api, daemon } = await startInProcess(makeHome(), cast);
    const { Ember } = await enlist(api, 'Ember');
    const call = await begin(api, Ember!);
    const ear = listen(daemon, call.callId);
    await call.say('Compare the lighthouses');
    await call.done(ear);
    if (state === 'live') {
      held.open();
      await until('the end of the worker', async () => (await api.call<{ subagents: { status: string }[] }>('GET', `/v1/subagents?session=${Ember!.id}`)).subagents[0]?.status === 'completed');
      await call.say('Anything else?');
      await call.done(ear, 2);
    }
    await call.end();
    held.open();
    expect(await resultIn(Ember!)).toMatchObject([{ callId: call.callId, status: 'completed', text: FULL }]);
    await call.written();
    expect((await kindsOf(Ember!)).at(-1)).toBe('call_report');
  });
});

describe('sentences of a reply that is still written', () => {
  const cutting = (text: string, redact = (whole: string) => whole) => {
    const sentences = new Sentences(redact);
    const parts = [...text].flatMap((letter) => sentences.add(letter));
    return { parts, rest: sentences.finish(redact(text)) };
  };

  it('gives a sentence as soon as the next one begins', () => {
    expect(cutting('Sure. It is 3.5 miles, says Dr. Green. Ready?')).toEqual({ parts: ['Sure. ', 'It is 3.5 miles, says Dr. Green. '], rest: 'Ready?' });
    expect(cutting('1. Milk\n2. Eggs')).toEqual({ parts: ['1. Milk\n'], rest: '2. Eggs' });
  });

  it('starts offline speech at one substantial pause and keeps the rest together', () => {
    const sentences = new Sentences((text) => text);
    expect(sentences.add('Sure, pack a leash,', 'offline')).toEqual([]);
    expect(sentences.add(' a towel, and some water. Then', 'offline')).toEqual(['Sure, pack a leash, ', 'a towel, and some water. ']);
    expect(sentences.finish('Sure, pack a leash, a towel, and some water. Then go.')).toBe('Then go.');
    expect(sentences.add('Sure, pack a leash, a towel', 'standard')).toEqual([]);
    expect(sentences.add(',\nwater', 'standard')).toEqual(['Sure, pack a leash, a towel,\n']);
  });

  it('keeps partial secrets and Markdown intact at offline pauses', () => {
    const secrets = new Secrets({ PHRASE: 'purple lantern, next word' });
    for (const text of ['It was purple lantern, next', 'Visit [the main site, then', 'Use the command `run, then']) {
      const sentences = new Sentences((part) => secrets.redactCut(part).clean);
      expect(sentences.add(text, 'offline')).toEqual([]);
    }
  });

  it('holds back code until it is closed', () => {
    expect(cutting('Run this.\n```sh\nrm a. b\n```\nThen stop.').parts).toEqual(['Run this.\n', '```sh\nrm a. b\n```\n']);
  });

  it('waits for the redacted reply once a secret shows', () => {
    const hide = (text: string) => text.replaceAll('hunter2-token', '[hidden]');
    expect(cutting('Here it is. Use hunter2-token now. Bye.', hide)).toEqual({ parts: ['Here it is. '], rest: 'Use [hidden] now. Bye.' });
  });
});
