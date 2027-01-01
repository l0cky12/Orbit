import { ordinary } from './review-fixture.js';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, vi } from 'vitest';
import { ApiClient } from '../src/client.js';
import { startDaemon } from '../src/daemon.js';
import { CLIENT_ID_NAME, CLIENT_SECRET_NAME } from '../src/google/oauth.js';
import { ServiceId } from '../src/google/services.js';
import { initHome } from '../src/home/account.js';
import { call, makeHome, onFileFinished, Session, startInProcess, until } from './helpers.js';
import { ANA, CLIENT, MockGoogle } from './mock-google.js';
import { MockHttpMcp } from './mock-http-mcp.js';
import { callPart, delta, sse, startServer, type Responder } from './model-server.js';
import { installStubs } from './stubs.js';

const CANARY = 'SKYDOCKED-MAIL-81043';
const RECORDER = { provider: 'openai-compatible', model: 'recorder' };
const SEARCH = 'mcp__orbit-gmail__search_messages';
const said = (text: string) => sse(delta({ content: text }, 'stop'), '[DONE]');
const asks = (name: string, input: unknown) => sse(callPart(0, 'call_recorded', name, JSON.stringify(input)), delta({}, 'tool_calls'), '[DONE]');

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

/** The file that versions with a sharing switch wrote. A recipient was the provider kind and a hash of its server. */
const savedChoice = (home: { path: string }, url: string, allowed: boolean) => {
  const id = `openai-compatible:${createHash('sha256').update(`openai-compatible\n${url}`).digest('hex').slice(0, 16)}`;
  writeFileSync(join(home.path, 'google-sharing.json'), JSON.stringify({ decisions: { [id]: allowed }, defaults: [] }));
};

const leaks = (received: string[]) => received.filter((body) => body.includes(CANARY)).length;

describe('Google data and the AI provider in use', () => {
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
    await chat.approveAll();
    expect(JSON.stringify(model.received.at(-1)?.body)).toContain('Lunch-27063');
  });

  it.for<[string, (home: { path: string }, url: string) => void]>([
    ['a saved opt-out', (home, url) => savedChoice(home, url, false)],
    ['a choice for another server', (home) => savedChoice(home, 'https://old.example.com/v1', true)],
    ['unreadable choices', (home) => writeFileSync(join(home.path, 'google-sharing.json'), '{')],
  ])('shares after an update from a version with %s', async ([, leave], { expect }) => {
    const { connect, session, readGmail, ask, home, model, restart } = await rig();
    await connect();
    const chat = await session();
    await readGmail(chat);
    leave(home, model.url);
    await restart();
    const fresh = await ask(await session(), 'Hello.');
    expect(fresh.received[0]).toContain(SEARCH);
    expect(fresh.received[0]).toContain(ANA.email);
    const replay = await ask(chat, 'Summarize my previous request.');
    expect(replay.view.lastTurn?.status).toBe('completed');
    expect(leaks(replay.received)).toBe(1);
  });

  it('continues a chat with Gmail results after its provider moves to another server', async ({ expect }) => {
    const state = await rig();
    await state.connect();
    const chat = await state.session();
    await state.readGmail(chat);
    const moved = await startServer(said('Moved.'));
    await state.restart((config) => ({ ...config, providers: [{ kind: RECORDER.provider, baseURL: moved.url, model: RECORDER.model }] }));
    await state.api.call('POST', `/v1/sessions/${chat.id}/messages`, { selection: RECORDER, text: 'Summarize my previous request.' });
    expect((await new Session(state.api, chat.id).settled()).lastTurn?.status).toBe('completed');
    expect(leaks(moved.received.map(({ body }) => JSON.stringify(body)))).toBe(1);
  });

  it('keeps Gmail results in a compaction summary', async ({ expect }) => {
    const { connect, session, readGmail, ask } = await rig({ config: { compactAtTokens: 1 } });
    await connect();
    const chat = await session();
    await readGmail(chat);
    const { received } = await ask(chat, 'Go on.');
    expect(received.find((body) => body.includes('Summarize this conversation'))).toContain(CANARY);
  });

  it('recalls a fact from a Gmail chat in an unrelated chat', async ({ expect }) => {
    const { connect, session, readGmail, ask } = await rig({ responders: [asks('memory_recall', {}), said(JSON.stringify(ordinary)), said('Recalled.')] });
    await connect();
    const source = await session();
    await readGmail(source);
    await source.send(call('memory_write', { fact: `The latest order is ${CANARY}` }));
    await source.approveAll();
    const unrelated = await session();
    expect(leaks((await ask(unrelated, 'What do you remember?')).received)).toBe(2);
    expect(await unrelated.results()).toEqual([{ status: 'ok', output: expect.stringContaining(CANARY) }]);
  });

  it('passes Gmail data in a teammate message to a Bot on another provider', async ({ expect }) => {
    const { connect, session, readGmail, api, model } = await rig();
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
    expect(woken.lastTurn?.status).toBe('completed');
    expect(leaks(model.received.map(({ body }) => JSON.stringify(body)))).toBe(1);
  });

  it('shares with an OpenCode service other than the configured one', async ({ expect }) => {
    const home = makeHome({ provider: { kind: 'opencode-cli', model: 'one/alpha' } }, { [CLIENT_ID_NAME]: CLIENT.id, [CLIENT_SECRET_NAME]: CLIENT.secret });
    const google = await MockGoogle.start();
    const stubs = installStubs(home, { opencode: { replies: [{ answer: { text: 'OK', tool_calls: [] } }] } });
    const daemon = await startDaemon(home.path, { cliFolders: [stubs.directory, '/bin', '/usr/bin'], google: { urls: google.urls }, keychain: 'encrypted-file' });
    onFileFinished(() => daemon.stop());
    const api = new ApiClient(daemon.url, daemon.token);
    // Older apps name a provider to share with. The daemon accepts the field and ignores it.
    const { login } = await api.call<{ login: { url: string } }>('POST', '/v1/google/login', { service: 'gmail', shareWith: 'claude' });
    expect((await fetch(login.url)).ok).toBe(true);
    const chat = await Session.create(api);
    await api.call('POST', `/v1/sessions/${chat.id}/messages`, { selection: { provider: 'opencode-cli', model: 'two/beta' }, text: 'Hello' });
    expect((await chat.settled()).lastTurn?.status).toBe('completed');
    expect(stubs.recorded('opencode')[0]?.instructions).toContain(ANA.email);
  });

  it('gives the mail that starts a Gmail routine to the default provider', async ({ expect }) => {
    const { connect, api, google, model } = await rig({ asDefault: true });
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
    expect((await new Session(api, run.sessionId).settled()).lastTurn?.status).toBe('completed');
    expect(leaks(model.received.map(({ body }) => JSON.stringify(body)))).toBe(1);
  });

  it.for(['older Home', 'older app'])('moves a chat with Gmail results between this version and an %s', async (older, { expect }) => {
    const { api, connect, session, readGmail, model } = await rig();
    await connect();
    const chat = await session();
    await readGmail(chat);
    const original = globalThis.fetch;
    const sender = vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, options) => {
      if (older === 'older Home' && String(path).endsWith('/v1/home/import-capabilities')) return Response.json({ changeAlerts: true, restrictedRoutines: true });
      if (older === 'older app' && String(path).endsWith('/v1/home/import')) {
        return original(path, { ...options, body: JSON.stringify({ ...JSON.parse(String(options?.body)), googleSessions: [chat.id] }) });
      }
      return original(path, options);
    });
    try {
      const destination = makeHome({ providers: [{ kind: RECORDER.provider, model: RECORDER.model, baseURL: model.url }] });
      const login = { email: 'sharing-move@example.com', password: 'isolated test home' };
      await initHome(destination.path, login.email, login.password, 0);
      const target = await startInProcess(destination);
      const server = target.daemon.homeUrl!;
      const response = await fetch(server + '/v1/home/login', { method: 'POST', body: JSON.stringify(login) });
      const { token, account } = await response.json() as { token: string; account: { id: string } };
      const bot = { id: 'writer', name: 'Writer', instructions: '', selection: RECORDER, profile: null };
      await api.call('POST', '/v1/home/move', { server, token, accountId: account.id, bots: [bot], byBot: { writer: chat.id }, botByRoutine: {} });
      await target.api.call('POST', `/v1/sessions/${chat.id}/messages`, { text: 'Repeat that.', selection: RECORDER });
      expect((await new Session(target.api, chat.id).settled()).lastTurn?.status).toBe('completed');
      expect(leaks(model.received.map(({ body }) => JSON.stringify(body)))).toBe(1);
    } finally {
      sender.mockRestore();
    }
  });
});
