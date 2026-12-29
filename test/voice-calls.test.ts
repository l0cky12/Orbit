import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { get } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { ApiClient } from '../src/client.js';
import { startDaemon, type Daemon } from '../src/daemon.js';
import { openDatabase } from '../src/db.js';
import { EventLog, type AgentEvent } from '../src/events.js';
import { GoogleSharing } from '../src/google/sharing.js';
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

/** Listens to a call the way the desktop app does. */
function listen(daemon: Daemon, callId: string, after = 0) {
  const updates: (CallUpdate & { n: number })[] = [];
  const request = get(`${daemon.url}/v1/voice-calls/${callId}/stream?after=${after}`, { headers: { authorization: `Bearer ${daemon.token}` } }, (response) => {
    response.setEncoding('utf8');
    response.on('data', (text: string) => {
      for (const [, data] of text.matchAll(/^data: (.+)$/gm)) updates.push(JSON.parse(data ?? '') as CallUpdate & { n: number });
    });
  });
  request.on('error', () => {});
  const said = () => updates.flatMap((update) => (update.kind === 'say' ? [update.text] : [])).join('');
  return { updates, said, hangUp: () => request.destroy() };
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

  it('reports a call that a crash cut off, and never answers it again', async () => {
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

    const after = new Cast(() => 'Facts\n- The code is 4719.');
    const next = await startInProcess(home, after);
    const report = () => next.api.call<ReportView>('GET', `/v1/voice-calls/${call.callId}/report`);
    await until('the report', async () => (await report()).state === 'ready');
    expect(after.scenes.map(isReport)).toEqual([true]);
    expect(messagesIn(after.scenes[0]!)).toContain('And a second thing.');
    expect((await new Session(next.api, Ember!.id).events()).filter(({ kind }) => kind === 'call_ended')).toHaveLength(1);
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
    const after = new Cast(() => 'Facts\n- Notes.');
    const next = await startInProcess(home, after);
    await until('the report', async () => (await next.api.call<ReportView>('GET', `/v1/voice-calls/${call.callId}/report`)).state === 'ready');
    expect(after.scenes.map(isReport)).toEqual([true]);
    expect(messagesIn(after.scenes[0]!)).toContain('The capital of France?');
    expect((await new Session(next.api, Ember!.id).events()).filter(({ kind }) => kind === 'call_ended')).toHaveLength(1);
    expect(filesWith(home, 'capital of France')).toEqual([]);
  });

  it('gives a question on the side the Google limit of its call', () => {
    const home = makeHome();
    const db = openDatabase(join(home.path, 'agentd.sqlite'));
    onTestFinished(() => void db.close());
    const log = new EventLog(db, new Secrets({}));
    const create = (id: string, origin: object) => log.append(id, [{ kind: 'session_created', title: '', origin } as never]);
    create('chat', { kind: 'chat' });
    create('call', { kind: 'call', parentSessionId: 'chat' });
    create('side', { kind: 'call', parentSessionId: 'chat', during: 'call' });
    const sharing = new GoogleSharing({ home: home.path, db, recipients: { recipient: () => null, recipients: () => ({ list: [], defaultId: null }) } });
    expect(sharing.holdsGoogleData('side')).toBe(false);
    log.append('call', [{ kind: 'tool_call', turnId: 'mail', callId: 'read', tool: 'mcp__orbit-calendar__list_events', input: {}, access: 'safe' }]);
    expect(sharing.holdsGoogleData('side')).toBe(true);
    expect(sharing.holdsGoogleData('chat')).toBe(false);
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
    first.hangUp();
    const second = listen(daemon, call.callId, first.updates.at(-1)!.n);
    await call.say('Are you still there?');
    await call.done(second);
    expect(second.updates.every(({ n }) => n > first.updates.at(-1)!.n)).toBe(true);
    second.hangUp();
    await until('the end of the call', async () => (await Ember!.events()).some(({ kind }) => kind === 'call_ended'));
  });

  it('streams offline sentences before the reply ends and keeps the call and report local without tools', async () => {
    const answer = (text: string) => sse(delta({ content: text }, 'stop'), '[DONE]');
    const info = failing(200, { capabilities: ['completion'] });
    const held = gate();
    const local = await startServer(info, (response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(`data: ${JSON.stringify(delta({ content: 'Bring a towel. It' }))}\n\n`);
      void held.opened.then(() => response.end(`data: ${JSON.stringify(delta({ content: ' might rain.' }, 'stop'))}\n\ndata: [DONE]\n\n`));
    }, info, answer('Facts\n- Bring a towel.'));
    const cloud = await startServer(answer('no'));
    const home = makeHome(
      { provider: { kind: 'openai', model: 'default', baseURL: cloud.url }, providers: [{ kind: 'ollama', baseURL: local.url.replace('127.0.0.1', 'localhost'), model: 'local-model' }] },
      { OPENAI_API_KEY: 'test-default-key' },
    );
    // Without a provider of its own, the test uses the real adapters.
    const daemon = await startDaemon(home.path, { openVault: () => Promise.reject(new Error('closed')) });
    onTestFinished(() => daemon.stop());
    const api = new ApiClient(daemon.url, daemon.token);
    const chat = await Session.create(api);
    const call = await begin(api, chat, { voiceCall: 'offline', selection: { provider: 'ollama', model: 'chosen:8b' } });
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
    expect(asked).toHaveLength(2);
    for (const { body } of asked) {
      expect(body.model).toBe('chosen:8b:local');
      expect(body).not.toHaveProperty('tools');
    }
    expect(cloud.received).toEqual([]);
  });

  it('keeps the Google limits of the chat in a call and its report', async () => {
    const home = makeHome();
    const cast = new Cast((scene) => (isReport(scene) ? 'Facts\n- Lunch at noon.' : 'Noted.'));
    const first = await startInProcess(home, cast);
    const { Ember } = await enlist(first.api, 'Ember');
    await first.daemon.stop();
    const db = openDatabase(join(home.path, 'agentd.sqlite'));
    new EventLog(db, new Secrets({})).append(Ember!.id, [
      { kind: 'turn_started', turnId: 'mail', text: 'Read my calendar', context: '' },
      { kind: 'tool_call', turnId: 'mail', callId: 'read', tool: 'mcp__orbit-calendar__list_events', input: {}, access: 'safe' },
      { kind: 'tool_result', turnId: 'mail', callId: 'read', status: 'ok', output: 'Lunch', google: true },
      { kind: 'turn_ended', turnId: 'mail', status: 'completed', reason: '' },
    ]);
    db.close();
    const { api, daemon } = await startInProcess(home, cast);
    const { defaultId } = await api.call<{ defaultId: string }>('GET', '/v1/google/sharing');
    await api.call('PUT', '/v1/google/sharing', { recipient: defaultId, allowed: false });
    const chat = new Session(api, Ember!.id);
    const call = await begin(api, chat);
    const ear = listen(daemon, call.callId);
    await call.say('When is lunch?');
    await call.done(ear);
    expect(ear.updates).toMatchObject([{ kind: 'ended', status: 'failed' }]);
    expect(cast.scenes).toEqual([]);
    await api.call('PUT', '/v1/google/sharing', { recipient: defaultId, allowed: true });
    await call.say('And now?');
    await call.done(ear, 2);
    await call.end();
    await call.written();
    expect((await chat.events()).filter(({ kind }) => kind.startsWith('call_'))).toMatchObject([{ kind: 'call_ended', google: true }, { kind: 'call_report', google: true }]);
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
