import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { get } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { ApiClient } from '../src/client.js';
import { startDaemon, type Daemon } from '../src/daemon.js';
import { openDatabase } from '../src/db.js';
import { EventLog, type AgentEvent } from '../src/events.js';
import { reviewerPrompt } from '../src/permissions.js';
import { Secrets } from '../src/secrets.js';
import type { CallUpdate, ReportView } from '../src/voice-calls/calls.js';
import { Sentences } from '../src/voice-calls/sentences.js';
import { Cast, enlist, gate, type Scene } from './cast.js';
import { makeHome, Session, startInProcess, until, type Home } from './helpers.js';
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
    say: (text: string, heard?: string, turnId = randomUUID()) => api.call('POST', `${path}/turns`, { turnId, text, ...(heard !== undefined && { heard }) }),
    end: () => api.call('POST', `${path}/end`, {}),
    report: () => api.call<ReportView>('GET', `${path}/report`),
    written: () => until('the report', async () => (await api.call<ReportView>('GET', `${path}/report`)).state === 'ready'),
    done: (listener: ReturnType<typeof listen>, turns = 1) => until(`${turns} finished turns`, () => listener.updates.filter(({ kind }) => kind === 'ended').length >= turns),
  };
}

const everywhere = (home: Home) => readdirSync(home.path).filter((name) => /sqlite|log/.test(name) && statSync(join(home.path, name)).isFile());
const filesWith = (home: Home, text: string) => everywhere(home).filter((name) => readFileSync(join(home.path, name)).includes(text));
const typed = async (api: ApiClient, chat: Session, text: string) => {
  const turnId = randomUUID();
  await api.call('POST', `/v1/sessions/${chat.id}/messages?concurrent=1`, { turnId, text });
  await until('the typed answer', async () => (await chat.events()).some((event) => event.kind === 'turn_ended' && event.turnId === turnId));
};

describe('voice calls', () => {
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
    expect((await chat.view()).status).toBe('idle');
    await call.end();
    await call.written();
    expect((await chat.events()).slice(1)).toMatchObject([{ kind: 'call_ended', callId: call.callId }, { kind: 'call_report', callId: call.callId, text: '' }]);
    expect(await call.report()).toEqual({ state: 'ready', text: `Facts\n- The phrase is ${PHRASE}.` });

    expect(filesWith(home, 'Can you hear me?')).toEqual([]);
    expect(readFileSync(join(home.path, 'call-words.sqlite')).includes(PHRASE)).toBe(false);
    expect(await api.call('GET', `/v1/search?q=walrus`).catch(() => ({ hits: [] }))).toMatchObject({ hits: [] });
    expect(await api.call('POST', `${push}/collect`, {})).toEqual({ waiting: [] });
    expect((await api.call<{ sessions: unknown[] }>('GET', '/v1/sessions')).sessions).toHaveLength(1);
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

  it('keeps an offline call and its report on this computer, without tools', async () => {
    const answer = (text: string) => sse(delta({ content: text }, 'stop'), '[DONE]');
    const local = await startServer((response) => (local.received.at(-1)?.url === '/api/show' ? failing(200, { capabilities: ['completion'] }) : answer('Facts\n- Bring a towel.'))(response));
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
    await call.done(ear);
    expect(ear.said()).toContain('Bring a towel.');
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
    const chat = new Session(api, Ember!.id);
    const call = await begin(api, chat);
    const ear = listen(daemon, call.callId);
    await call.say('When is lunch?');
    await call.done(ear);
    expect(ear.updates).toMatchObject([{ kind: 'ended', status: 'failed' }]);
    expect(cast.scenes).toEqual([]);
    const { recipients } = await api.call<{ recipients: { id: string }[] }>('GET', '/v1/google/sharing');
    for (const { id } of recipients) await api.call('PUT', '/v1/google/sharing', { recipient: id, allowed: true });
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

  it('holds back code until it is closed', () => {
    expect(cutting('Run this.\n```sh\nrm a. b\n```\nThen stop.').parts).toEqual(['Run this.\n', '```sh\nrm a. b\n```\n']);
  });

  it('waits for the redacted reply once a secret shows', () => {
    const hide = (text: string) => text.replaceAll('hunter2-token', '[hidden]');
    expect(cutting('Here it is. Use hunter2-token now. Bye.', hide)).toEqual({ parts: ['Here it is. '], rest: 'Use [hidden] now. Bye.' });
  });
});
