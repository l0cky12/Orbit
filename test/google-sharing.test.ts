import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, vi } from 'vitest';
import { ApiClient } from '../src/client.js';
import { startDaemon } from '../src/daemon.js';
import { openDatabase } from '../src/db.js';
import { EventLog } from '../src/events.js';
import { CLIENT_ID_NAME, CLIENT_SECRET_NAME } from '../src/google/oauth.js';
import { ServiceId } from '../src/google/services.js';
import { initHome } from '../src/home/account.js';
import type { RoomView } from '../src/multi-agent/rooms.js';
import { Secrets } from '../src/secrets.js';
import { enlist, quietRoom } from './cast.js';
import { call, makeHome, onFileFinished, Session, startInProcess, until } from './helpers.js';
import { ANA, CLIENT, MockGoogle } from './mock-google.js';
import { MockHttpMcp } from './mock-http-mcp.js';
import { callPart, delta, sse, startServer, type Responder } from './model-server.js';
import { installNodeStub, installStubs } from './stubs.js';

const CANARY = 'ORBIT-MAIL-81043';
const SHARING = '/v1/google/sharing';
const RECORDER = { provider: 'openai-compatible', model: 'recorder' };
const SEARCH = 'mcp__orbit-gmail__search_messages';
const GUIDANCE = /Google data and AI in Apps/;
const said = (text: string) => sse(delta({ content: text }, 'stop'), '[DONE]');
const asks = (name: string, input: unknown) => sse(callPart(0, 'call_recorded', name, JSON.stringify(input)), delta({}, 'tool_calls'), '[DONE]');

type Overview = { recipients: Array<{ id: string; label: string; allowed: boolean }>; defaultId: string | null };

/** A real OpenAI-compatible provider on this computer records every request, and the default provider is the built-in fake unless `asDefault`. */
async function rig({ asDefault = false, config = {}, responders = [said('Received.')] }: { asDefault?: boolean; config?: Record<string, unknown>; responders?: Responder[] } = {}) {
  const google = await MockGoogle.start();
  google.answers = {
    'GET /gmail/users/me/messages': { messages: [{ id: 'm1' }] },
    'GET /gmail/users/me/messages/m1': { id: 'm1', threadId: 't1', snippet: CANARY, payload: { headers: [{ name: 'Subject', value: 'Lunch' }] } },
  };
  const model = await startServer(...responders);
  const recorder = { kind: 'openai-compatible', baseURL: model.url, model: 'recorder' };
  const home = makeHome({ ...(asDefault ? { provider: recorder } : { providers: [recorder] }), ...config }, { [CLIENT_ID_NAME]: CLIENT.id, [CLIENT_SECRET_NAME]: CLIENT.secret });
  const stubs = installStubs(home);
  const start = async () => {
    const started = await startDaemon(home.path, { cliFolders: [stubs.directory], google: { urls: google.urls }, keychain: 'encrypted-file' });
    onFileFinished(() => started.stop().catch(() => {}));
    return { daemon: started, api: new ApiClient(started.url, started.token) };
  };
  let { daemon, api } = await start();
  const state = {
    get api() {
      return api;
    },
    google,
    stubs,
    model,
    home,
    async restart(change?: (config: Record<string, unknown>) => Record<string, unknown>) {
      await daemon.stop();
      if (change) {
        const path = join(home.path, 'config.json');
        writeFileSync(path, JSON.stringify(change(JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>)));
      }
      ({ daemon, api } = await start());
    },
    async connect(service: ServiceId = 'gmail') {
      const { login } = await api.call<{ login: { url: string } }>('POST', '/v1/google/login', { service });
      const response = await fetch(login.url);
      if (!response.ok) throw new Error(await response.text());
    },
    overview: () => api.call<Overview>('GET', SHARING),
    async recorderId() {
      const found = (await state.overview()).recipients.find(({ label }) => label.includes(model.host));
      if (!found) throw new Error('the recorder is not listed');
      return found.id;
    },
    async allow(allowed: boolean) {
      return api.call<Overview>('PUT', SHARING, { recipient: await state.recorderId(), allowed });
    },
    /** Reads Gmail with the built-in fake provider, which sends nothing anywhere. */
    async readGmail(session: Session) {
      await session.send(call(SEARCH, { account: ANA.email, query: 'lunch' }));
      await session.approveAll();
      if (!JSON.stringify(await session.results()).includes(CANARY)) throw new Error('the Gmail read did not run');
    },
    /** Sends one turn with the recorder, and answers what it received during the turn. */
    async ask(session: Session, text: string) {
      const before = model.received.length;
      await api.call('POST', `/v1/sessions/${session.id}/messages`, { selection: RECORDER, text });
      const view = await new Session(api, session.id).settled();
      return { view, received: model.received.slice(before).map(({ body }) => JSON.stringify(body)) };
    },
    session: () => Session.create(api),
  };
  return state;
}

async function moveToRunningHome(api: ApiClient, url: string, session: Session) {
  const destination = makeHome({ providers: [{ kind: RECORDER.provider, model: RECORDER.model, baseURL: url }] });
  const login = { email: 'sharing-move@example.com', password: 'isolated test home' };
  await initHome(destination.path, login.email, login.password, 0);
  const target = await startInProcess(destination);
  const server = target.daemon.homeUrl!;
  const response = await fetch(server + '/v1/home/login', { method: 'POST', body: JSON.stringify(login) });
  const { token, account } = await response.json() as { token: string; account: { id: string } };
  const bot = { id: 'writer', name: 'Writer', instructions: '', selection: RECORDER, profile: null };
  await api.call('POST', '/v1/home/move', { server, token, accountId: account.id, bots: [bot], byBot: { writer: session.id }, botByRoutine: {} });
  const { recipients } = await target.api.call<Overview>('GET', SHARING);
  const recorder = recipients.find(({ label }) => label.includes(new URL(url).host))!;
  await target.api.call('PUT', SHARING, { recipient: recorder.id, allowed: false });
  await target.api.call('POST', `/v1/sessions/${session.id}/messages`, { text: 'Repeat that.', selection: RECORDER });
  return new Session(target.api, session.id).settled();
}

const leaks = (received: string[]) => received.filter((body) => body.includes(CANARY)).length;

describe('the Google sharing settings', () => {
  it('offers connected apps to a selected provider and returns Calendar events without a sharing setup step', async ({ expect }) => {
    const events = 'mcp__orbit-calendar__list_events';
    const state = await rig({
      responders: [asks(events, { from: '2026-05-01T00:00:00Z', until: '2026-05-02T00:00:00Z' }), said('Received.')],
    });
    const { connect, google, session, ask, model, restart } = state;
    google.answers['GET /calendar/calendars/primary/events'] = { items: [{ id: 'event-1', summary: 'Lunch-27063' }] };
    await connect('calendar');
    await restart();
    for (const service of ServiceId.options) {
      if (service !== 'calendar') await connect(service);
    }
    const notes = await MockHttpMcp.start();
    await state.api.call('POST', '/v1/connectors', { name: 'notes', server: { type: 'http', url: notes.url } });
    const chat = await session();
    const { received } = await ask(chat, 'What is on my calendar on May 1?');
    expect(received[0]).toContain(events);
    for (const service of ServiceId.options) expect(received[0]).toContain(`mcp__orbit-${service}__`);
    expect(received[0]).toContain('mcp__notes__read_note');
    expect(received[0]).not.toMatch(GUIDANCE);
    await chat.approveAll();
    expect(JSON.stringify(model.received.at(-1)?.body)).toContain('Lunch-27063');
  });

  it('allows every listed provider by default, including Claude Code, and omits the built-in fake', async ({ expect }) => {
    const asDefault = await rig({ asDefault: true });
    const overview = await asDefault.overview();
    expect(overview.defaultId).toBe(overview.recipients[0]?.id);
    expect(overview.recipients[0]).toEqual({ id: expect.any(String), label: `OpenAI-compatible server at ${asDefault.model.host}`, allowed: true });
    expect(overview.recipients.every(({ allowed }) => allowed)).toBe(true);
    expect(overview.recipients.map(({ label }) => label)).toContain('OpenAI API at api.openai.com');
    expect(overview.recipients.some(({ label }) => label.startsWith('Claude Code on this computer, which sends to Anthropic'))).toBe(true);
    expect(new Set(overview.recipients.map(({ id }) => id)).size).toBe(overview.recipients.length);

    const fakeDefault = await rig();
    const listed = await fakeDefault.overview();
    expect(listed.defaultId).toBeNull();
    expect(listed.recipients.find(({ label }) => label.includes(fakeDefault.model.host))?.allowed).toBe(true);
  });

  it('gives Claude Code an existing Calendar connection on upgrade while keeping a saved opt-out', async ({ expect }) => {
    const state = await rig();
    await state.connect('calendar');
    const stopped = await state.recorderId();
    writeFileSync(join(state.home.path, 'google-sharing.json'), JSON.stringify({ decisions: { [stopped]: false } }));
    state.stubs.set('claude', { replies: [{ answer: { text: 'OK', tool_calls: [] } }] });
    await state.restart();
    const chat = await state.session();
    await state.api.call('POST', `/v1/sessions/${chat.id}/messages`, { selection: { provider: 'claude-cli' }, text: 'What is on my calendar?' });
    expect((await chat.settled()).lastTurn?.status).toBe('completed');
    expect(state.stubs.recorded('claude')[0]?.instructions).toContain('mcp__orbit-calendar__list_events');
    expect((await state.ask(chat, 'Repeat that.')).received).toEqual([]);
  });

  it('does not extend default sharing to a replacement server', async ({ expect }) => {
    const state = await rig();
    await state.connect('calendar');
    const chat = await state.session();
    expect((await state.ask(chat, 'Hello.')).received[0]).toContain(ANA.email);
    const moved = await startServer(said('Moved.'));
    await state.restart(config => ({ ...config, providers: [{ kind: RECORDER.provider, baseURL: moved.url, model: RECORDER.model }] }));
    await state.api.call('POST', `/v1/sessions/${chat.id}/messages`, { selection: RECORDER, text: 'Continue.' });
    expect((await new Session(state.api, chat.id).settled()).lastTurn?.reason).toMatch(GUIDANCE);
    expect(moved.received).toEqual([]);
  });

  it('keeps a stop made during sign-in even when an older client requests sharing', async ({ expect }) => {
    const { api, recorderId, allow, ask, session, restart } = await rig({ asDefault: true });
    const shareWith = await recorderId();
    const { login } = await api.call<{ login: { url: string } }>('POST', '/v1/google/login', { service: 'calendar', shareWith });
    await allow(false);
    expect((await fetch(login.url)).ok).toBe(true);
    await restart();
    const { received } = await ask(await session(), 'What is on my calendar?');
    expect(received[0]).toMatch(GUIDANCE);
    expect(received[0]).not.toContain(ANA.email);
  });

  it('keeps sharing off without overwriting unreadable choices', async ({ expect }) => {
    const { home, restart, connect, overview, allow, session, ask } = await rig();
    await connect();
    const path = join(home.path, 'google-sharing.json');
    writeFileSync(path, '{');
    await restart();
    expect((await overview()).recipients.every(({ allowed }) => !allowed)).toBe(true);
    expect((await ask(await session(), 'Hello')).received[0]).not.toContain(ANA.email);
    await expect(allow(true)).rejects.toThrow(/^503/);
    expect(readFileSync(path, 'utf8')).toBe('{');
  });

  it('starts without sharing when it cannot save the initial provider list', async ({ expect }) => {
    const { home, restart, connect, overview, session, ask } = await rig();
    await connect();
    rmSync(join(home.path, 'google-sharing.json'));
    mkdirSync(join(home.path, 'google-sharing.json.new'));
    await restart();
    expect((await overview()).recipients.every(({ allowed }) => !allowed)).toBe(true);
    expect((await ask(await session(), 'Hello')).received[0]).not.toContain(ANA.email);
  });

  it('keeps access off when saving a new permission fails', async ({ expect }) => {
    const { home, connect, session, ask, allow, overview, recorderId } = await rig({ asDefault: true });
    await connect();
    await allow(false);
    const recipient = await recorderId();
    mkdirSync(join(home.path, 'google-sharing.json.new'));
    await expect(allow(true)).rejects.toThrow(/^500/);
    expect((await overview()).recipients.find(({ id }) => id === recipient)?.allowed).toBe(false);
    const { received } = await ask(await session(), 'Hello');
    expect(received).toHaveLength(1);
    expect(received[0]).not.toContain(ANA.email);
  });

  it('changes one recipient at a time and refuses an unknown one or extra fields', async ({ expect }) => {
    const { api, allow, recorderId } = await rig();
    const id = await recorderId();
    const stopped = await allow(false);
    expect(stopped.recipients.filter(({ allowed }) => !allowed).map(({ id }) => id)).toEqual([id]);
    await expect(api.call('PUT', SHARING, { recipient: 'openai:0000', allowed: true })).rejects.toThrow(/^404/);
    await expect(api.call('PUT', SHARING, { recipient: id, allowed: true, model: 'x' })).rejects.toThrow(/^400/);
    expect((await allow(true)).recipients.every(({ allowed }) => allowed)).toBe(true);
  });
});

describe('Google data and a recipient without a grant', () => {
  it('hides the Google tools and their account emails after stopping sharing, and stops the chat that saw them after a revoke', async ({ expect }) => {
    const { connect, session, ask, allow } = await rig({ asDefault: true });
    await allow(false);
    await connect();
    const chat = await session();
    const declined = await ask(chat, 'Say hello.');
    expect(declined.view.lastTurn?.status).toBe('completed');
    expect(declined.received).toHaveLength(1);
    expect(declined.received[0]).not.toContain(ANA.email);
    expect(declined.received[0]).not.toContain('orbit-gmail');
    expect(declined.received[0]).toMatch(GUIDANCE);

    await allow(true);
    const allowed = await ask(chat, 'Say hello again.');
    expect(allowed.received.join('\n')).toContain(SEARCH);
    expect(allowed.received.join('\n')).toContain(ANA.email);

    await allow(false);
    const revoked = await ask(chat, 'And once more.');
    expect(revoked.received).toEqual([]);
    expect(revoked.view.lastTurn).toMatchObject({ status: 'failed', reason: expect.stringMatching(GUIDANCE) });
    const fresh = await ask(await session(), 'Hello in a new chat.');
    expect(fresh.view.lastTurn?.status).toBe('completed');
    expect(fresh.received.join('\n')).not.toContain(ANA.email);
  });

  it('keeps earlier Gmail results from a switched provider until allowed, after a revoke, across restarts, and after its server changes', async ({ expect }) => {
    const sharing = await rig();
    const { connect, session, readGmail, ask, allow, restart, overview } = sharing;
    await allow(false);
    await connect();
    const chat = await session();
    await readGmail(chat);

    const declined = await ask(chat, 'Summarize my previous request.');
    expect(declined.received).toEqual([]);
    expect(declined.view.lastTurn).toMatchObject({ status: 'failed', reason: expect.stringMatching(GUIDANCE) });

    await allow(true);
    expect(leaks((await ask(chat, 'Summarize my previous request.')).received)).toBe(1);
    await allow(false);
    expect((await ask(chat, 'Summarize my previous request.')).received).toEqual([]);

    await restart();
    expect((await overview()).recipients.find(({ label }) => label.includes(sharing.model.host))?.allowed).toBe(false);
    expect((await ask(chat, 'Summarize my previous request.')).received).toEqual([]);
    await allow(true);
    await restart();
    expect(leaks((await ask(chat, 'Summarize my previous request.')).received)).toBe(1);

    const moved = await startServer(said('Moved.'));
    const before = await sharing.recorderId();
    await restart((config) => ({ ...config, providers: [{ kind: 'openai-compatible', baseURL: moved.url, model: 'recorder' }] }));
    const after = await overview();
    expect(after.recipients.some(({ id }) => id === before)).toBe(false);
    expect(after.recipients.find(({ label }) => label.includes(moved.host))?.allowed).toBe(false);
    await restart();
    expect((await overview()).recipients.find(({ label }) => label.includes(moved.host))?.allowed).toBe(false);
    await sharing.api.call('POST', `/v1/sessions/${chat.id}/messages`, { selection: RECORDER, text: 'Summarize my previous request.' });
    expect((await new Session(sharing.api, chat.id).settled()).lastTurn?.reason).toMatch(GUIDANCE);
    expect(moved.received).toEqual([]);
  });

  it('keeps saved Gmail results protected after uninstall and restart', async ({ expect }) => {
    const sharing = await rig();
    await sharing.allow(false);
    await sharing.connect();
    const chat = await sharing.session();
    await sharing.readGmail(chat);
    await sharing.api.call('DELETE', '/v1/google/gmail');
    await sharing.restart();

    const saved = await new Session(sharing.api, chat.id).results();
    expect(JSON.stringify(saved)).toContain(CANARY);
    const replay = await sharing.ask(chat, 'Summarize my previous request.');
    expect(replay.received).toEqual([]);
    expect(replay.view.lastTurn).toMatchObject({ status: 'failed', reason: expect.stringMatching(GUIDANCE) });
  });

  it('does not let a compaction summary carry Gmail results to a recipient without a grant', async ({ expect }) => {
    const { connect, session, readGmail, ask, allow } = await rig({ config: { compactAtTokens: 1 } });
    await allow(false);
    await connect();
    const chat = await session();
    await readGmail(chat);
    expect((await ask(chat, 'Go on.')).received).toEqual([]);
    await allow(true);
    const allowed = await ask(chat, 'Go on.');
    const summary = allowed.received.find((body) => body.includes('Summarize this conversation'));
    expect(summary).toContain(CANARY);
    await allow(false);
    expect((await ask(chat, 'Go on.')).received).toEqual([]);
  });

  it('leaves a saved fact from a Gmail chat out of an unrelated chat and out of memory_recall', async ({ expect }) => {
    const { connect, session, readGmail, ask, allow, api } = await rig({ responders: [asks('memory_recall', {}), said('Recalled.'), said('Received.')] });
    await allow(false);
    await connect();
    const source = await session();
    await readGmail(source);
    await source.send(call('memory_write', { fact: `The latest order is ${CANARY}` }));
    await source.approveAll();
    expect((await api.call<{ memories: Array<{ text: string }> }>('GET', '/v1/memories')).memories.map(({ text }) => text)).toContain(`The latest order is ${CANARY}`);

    const unrelated = await session();
    const recalled = await ask(unrelated, 'What do you remember?');
    expect(recalled.view.lastTurn?.status).toBe('completed');
    expect(recalled.received).toHaveLength(2);
    expect(leaks(recalled.received)).toBe(0);
    const results = await unrelated.results();
    expect(results).toEqual([{ status: 'ok', output: expect.not.stringContaining(CANARY) }]);

    await allow(true);
    const allowedChat = await session();
    expect(leaks((await ask(allowedChat, 'Hello.')).received)).toBe(1);
    await allow(false);
    expect((await ask(allowedChat, 'Hello again.')).received).toEqual([]);
    const later = await ask(await session(), 'Hello in a new chat.');
    expect(later.view.lastTurn?.status).toBe('completed');
    expect(leaks(later.received)).toBe(0);
  });

  it('stops Gmail data that a teammate Bot passes on from reaching a Bot whose provider has no grant', async ({ expect }) => {
    const { allow, connect, session, readGmail, api, model } = await rig();
    await allow(false);
    await connect();
    const reader = await session();
    const writer = await session();
    await api.call('PUT', '/v1/agents', {
      agents: [
        { id: 'reader', sessionId: reader.id, name: 'Reader', instructions: '', selection: null },
        { id: 'writer', sessionId: writer.id, name: 'Writer', instructions: '', selection: RECORDER },
      ],
    });
    await readGmail(reader);
    await reader.send(call('send_to_agent', { to: 'writer', message: `Please file order ${CANARY}`, priority: true }));
    const woken = await until('the writer to take the message', async () => {
      const view = await writer.view();
      return view.lastTurn && view;
    });
    expect(woken.lastTurn).toMatchObject({ status: 'failed', reason: expect.stringMatching(GUIDANCE) });
    expect(leaks(model.received.map(({ body }) => JSON.stringify(body)))).toBe(0);
  });

  it.for(['current', 'legacy'])('keeps a removed Bot’s messages protected after a %s Home move', async (version, { expect }) => {
    const { allow, connect, session, readGmail, api, ask, model } = await rig();
    await allow(false);
    await connect();
    const reader = await session();
    const writer = await session();
    const recipient = { id: 'writer', sessionId: writer.id, name: 'Writer', instructions: '', selection: RECORDER };
    await api.call('PUT', '/v1/agents', { agents: [recipient, { id: 'reader', sessionId: reader.id, name: 'Reader', instructions: '' }] });
    await readGmail(reader);
    await api.call('POST', `/v1/sessions/${reader.id}/messages`, {
      persona: { id: 'reader', instructions: '' }, text: call('send_to_agent', { to: 'writer', message: CANARY }),
    });
    await reader.settled();
    await api.call('PUT', '/v1/agents', { agents: [recipient] });
    if (version === 'current') {
      const answer = await ask(writer, 'Catch me up.');
      expect(answer.view.lastTurn?.reason).toMatch(GUIDANCE);
      expect(answer.received).toEqual([]);
    }
    const original = globalThis.fetch;
    const sender = vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, options) => {
      if (version === 'legacy' && String(path).endsWith('/v1/home/import')) {
        const snapshot = JSON.parse(String(options?.body));
        delete snapshot.googleSessions;
        return original(path, { ...options, body: JSON.stringify(snapshot) });
      }
      return original(path, options);
    });
    try {
      expect((await moveToRunningHome(api, model.url, writer)).lastTurn?.reason).toMatch(GUIDANCE);
      expect(model.received).toEqual([]);
    } finally {
      sender.mockRestore();
    }
  });

  it('keeps a transcript protected after the original Bot has gone', async ({ expect }) => {
    const { allow, connect, session, readGmail, api, ask } = await rig();
    await allow(false);
    await connect();
    const reader = await session();
    const writer = await session();
    const recipient = { id: 'writer', sessionId: writer.id, name: 'Writer', instructions: '' };
    await api.call('PUT', '/v1/agents', { agents: [recipient, { id: 'reader', sessionId: reader.id, name: 'Reader', instructions: '' }] });
    await readGmail(reader);
    await reader.send(CANARY);
    await writer.send(call('read_transcript', { agent: 'reader' }));
    expect(JSON.stringify(await writer.results())).toContain(CANARY);
    await api.call('PUT', '/v1/agents', { agents: [recipient] });
    expect((await ask(writer, 'Catch me up.')).received).toEqual([]);
  });

  it('still protects room history after removing the Bot that received Google account details', async ({ expect }) => {
    const { api, connect, model, allow } = await rig({ asDefault: true, responders: [said(CANARY)] });
    await connect();
    await allow(true);
    await enlist(api, 'Pip', 'Quill', 'Marlow');
    const { room } = await api.call<{ room: RoomView }>('POST', '/v1/rooms', { title: 'Lunch', members: ['bot-pip', 'bot-quill', 'bot-marlow'] });
    await api.call('POST', `/v1/rooms/${room.id}/messages`, { text: '@Pip summarize my mail' });
    expect((await quietRoom(api, room.id)).messages.at(-1)?.text).toBe(CANARY);
    await api.call('PATCH', `/v1/rooms/${room.id}`, { members: ['bot-quill', 'bot-marlow'] });
    await allow(false);
    const before = model.received.length;
    await api.call('POST', `/v1/rooms/${room.id}/messages`, { text: 'catch me up' });
    expect((await quietRoom(api, room.id)).messages.at(-1)).toMatchObject({ kind: 'note', text: expect.stringContaining('@') });
    expect(model.received).toHaveLength(before);
    await api.call('POST', `/v1/rooms/${room.id}/messages`, { text: '@Quill catch me up' });
    expect((await quietRoom(api, room.id)).messages.at(-1)?.text).toMatch(GUIDANCE);
    expect(model.received).toHaveLength(before);
  });

  it('keeps Google history local if the destination does not enforce sharing', async ({ expect }) => {
    const { api, connect, session, readGmail, model } = await rig();
    await connect();
    const chat = await session();
    await readGmail(chat);
    const original = globalThis.fetch;
    const oldHome = vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, options) => {
      if (String(path).endsWith('/v1/home/import-capabilities')) return Response.json({ changeAlerts: true, restrictedRoutines: true });
      return original(path, options);
    });
    try {
      await expect(moveToRunningHome(api, model.url, chat)).rejects.toThrow(/update Skydocked Home/i);
      expect(oldHome.mock.calls.some(([path]) => String(path).endsWith('/v1/home/import'))).toBe(false);
    } finally {
      oldHome.mockRestore();
    }
    expect((await chat.send('Still here?')).lastTurn?.status).toBe('completed');
  });

  it('protects a reply that quoted Google memory before Skydocked tracked the source', async ({ expect }) => {
    const state = await rig();
    const { connect, readGmail, session, home, restart, ask } = state;
    await state.allow(false);
    await connect();
    await readGmail(await session());
    const old = await session();
    const db = openDatabase(join(home.path, 'agentd.sqlite'));
    try {
      new EventLog(db, new Secrets({})).append(old.id, [
        { kind: 'turn_started', turnId: 'before', text: 'What was the order?', context: '' },
        { kind: 'segment_started', system: '', tools: [], memory: CANARY, summary: null },
        { kind: 'assistant_message', turnId: 'before', content: [{ type: 'text', text: CANARY }], model: 'old', stopReason: 'end_turn', usage: { contextTokens: 1, outputTokens: 1 } },
        { kind: 'turn_ended', turnId: 'before', status: 'completed', reason: '' },
      ]);
      db.exec('DROP TABLE IF EXISTS google_legacy_sessions');
    } finally {
      db.close();
    }
    await restart();
    const answer = await ask(old, 'Repeat that.');
    expect(answer.received).toEqual([]);
    expect(answer.view.lastTurn?.reason).toMatch(GUIDANCE);
    expect((await moveToRunningHome(state.api, state.model.url, old)).lastTurn?.reason).toMatch(GUIDANCE);
    expect(state.model.received).toEqual([]);
  });

  it('does not carry permission across OpenCode services or send a prompt after withdrawal during startup', async ({ expect }) => {
    const home = makeHome({ provider: { kind: 'opencode-cli', model: 'one/alpha' } }, { [CLIENT_ID_NAME]: CLIENT.id, [CLIENT_SECRET_NAME]: CLIENT.secret });
    const google = await MockGoogle.start();
    const stubs = installStubs(home, { opencode: { replies: [{ answer: { text: 'OK', tool_calls: [] } }] } });
    const daemon = await startDaemon(home.path, { cliFolders: [stubs.directory, '/bin', '/usr/bin'], google: { urls: google.urls }, keychain: 'encrypted-file' });
    onFileFinished(() => daemon.stop());
    const api = new ApiClient(daemon.url, daemon.token);
    const { login } = await api.call<{ login: { url: string } }>('POST', '/v1/google/login', { service: 'gmail' });
    expect((await fetch(login.url)).ok).toBe(true);
    const { defaultId } = await api.call<Overview>('GET', SHARING);
    const allow = (allowed: boolean) => api.call('PUT', SHARING, { recipient: defaultId, allowed });
    const chat = await Session.create(api);
    expect((await chat.send('Hello')).lastTurn?.status).toBe('completed');
    expect(stubs.recorded('opencode')[0]?.instructions).toContain(ANA.email);
    const post = (model: string) => api.call('POST', `/v1/sessions/${chat.id}/messages`, { selection: { provider: 'opencode-cli', model }, text: 'Continue' });
    await post('two/beta');
    expect((await chat.settled()).lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('only the configured service') });
    const ready = join(home.path, 'checking');
    const release = join(home.path, 'continue');
    installNodeStub(stubs.directory, 'opencode', `
      import { existsSync, writeFileSync } from 'node:fs';
      import { setTimeout } from 'node:timers/promises';
      if (process.argv[2] === '--version') {
        writeFileSync(${JSON.stringify(ready)}, '');
        while (!existsSync(${JSON.stringify(release)})) await setTimeout(50);
      }
    `);
    await post('one/alpha');
    try {
      await until('CLI version check', () => Promise.resolve(existsSync(ready)));
      await allow(false);
    } finally {
      writeFileSync(release, '');
    }
    expect((await chat.settled()).lastTurn?.reason).toMatch(GUIDANCE);
    expect(stubs.recorded('opencode')).toHaveLength(1);
  });

  it('does not send a mail that starts a Gmail routine to a default provider without a grant', async ({ expect }) => {
    const { allow, connect, api, google, model } = await rig({ asDefault: true });
    await allow(false);
    await connect();
    google.answers['GET /gmail/users/me/profile'] = { historyId: '100' };
    google.answers['GET /gmail/users/me/messages'] = { messages: [{ id: 'm2' }] };
    google.answers['GET /gmail/users/me/messages/m2'] = {
      id: 'm2', threadId: 't2', internalDate: String(Date.now() + 60_000), snippet: CANARY, labelIds: ['INBOX'],
      payload: { headers: [{ name: 'From', value: 'shop@example.com' }, { name: 'Subject', value: 'Order' }] },
    };
    const routine = await api.call<{ id: string }>('POST', '/v1/routines', {
      title: 'File orders', prompt: 'File the order in this mail.', schedule: { kind: 'event', source: { kind: 'gmail', account: ANA.sub } },
    });
    const run = await until('the routine to run', async () => (await api.call<{ runs: Array<{ sessionId: string }> }>('GET', `/v1/routines/${routine.id}/runs`)).runs[0]);
    const view = await new Session(api, run.sessionId).settled();
    expect(view.lastTurn).toMatchObject({ status: 'failed', reason: expect.stringMatching(GUIDANCE) });
    expect(leaks(model.received.map(({ body }) => JSON.stringify(body)))).toBe(0);
  });
});
