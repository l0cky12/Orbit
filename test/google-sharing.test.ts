import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { ApiClient } from '../src/client.js';
import { startDaemon } from '../src/daemon.js';
import { CLIENT_ID_NAME, CLIENT_SECRET_NAME } from '../src/google/oauth.js';
import { call, makeHome, onFileFinished, Session, until } from './helpers.js';
import { ANA, CLIENT, MockGoogle } from './mock-google.js';
import { callPart, delta, sse, startServer, type Responder } from './model-server.js';

const CANARY = 'ORBIT-MAIL-81043';
const SHARING = '/v1/google/sharing';
const RECORDER = { provider: 'openai-compatible', model: 'recorder' };
const SEARCH = 'mcp__orbit-gmail__search_messages';
const GUIDANCE = /Google data sharing in Connect apps/;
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
  const start = async () => {
    const started = await startDaemon(home.path, { google: { urls: google.urls }, keychain: 'encrypted-file' });
    onFileFinished(() => started.stop().catch(() => {}));
    return { daemon: started, api: new ApiClient(started.url, started.token) };
  };
  let { daemon, api } = await start();
  const state = {
    get api() {
      return api;
    },
    google,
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
    async connect() {
      const { login } = await api.call<{ login: { url: string } }>('POST', '/v1/google/login', { service: 'gmail' });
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

const leaks = (received: string[]) => received.filter((body) => body.includes(CANARY)).length;

describe('the Google sharing settings', () => {
  it('lists the default provider first with its host, and keeps the built-in fake out of the list', async ({ expect }) => {
    const asDefault = await rig({ asDefault: true });
    const overview = await asDefault.overview();
    expect(overview.defaultId).toBe(overview.recipients[0]?.id);
    expect(overview.recipients[0]).toEqual({ id: expect.any(String), label: `OpenAI-compatible server at ${asDefault.model.host}`, allowed: false });
    expect(overview.recipients.map(({ label }) => label)).toContain('OpenAI API at api.openai.com');
    expect(overview.recipients.some(({ label }) => label.startsWith('Claude Code on this computer, which sends to Anthropic'))).toBe(true);
    expect(new Set(overview.recipients.map(({ id }) => id)).size).toBe(overview.recipients.length);

    const fakeDefault = await rig();
    const listed = await fakeDefault.overview();
    expect(listed.defaultId).toBeNull();
    expect(listed.recipients.find(({ label }) => label.includes(fakeDefault.model.host))?.allowed).toBe(false);
  });

  it('changes one recipient at a time and refuses an unknown one or extra fields', async ({ expect }) => {
    const { api, allow, recorderId } = await rig();
    const id = await recorderId();
    const allowed = await allow(true);
    expect(allowed.recipients.filter(({ allowed: on }) => on).map(({ id: each }) => each)).toEqual([id]);
    await expect(api.call('PUT', SHARING, { recipient: 'openai:0000', allowed: true })).rejects.toThrow(/^404/);
    await expect(api.call('PUT', SHARING, { recipient: id, allowed: true, model: 'x' })).rejects.toThrow(/^400/);
    expect((await allow(false)).recipients.every(({ allowed: on }) => !on)).toBe(true);
  });
});

describe('Google data and a recipient without a grant', () => {
  it('hides the Google tools and their account emails until the recipient is allowed, and stops the chat that saw them after a revoke', async ({ expect }) => {
    const { connect, session, ask, allow } = await rig({ asDefault: true });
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
    const { connect, session, readGmail, ask, allow, restart, overview, home } = sharing;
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
    expect(JSON.parse(readFileSync(join(home.path, 'google-sharing.json'), 'utf8'))).toEqual({ decisions: {} });
    await sharing.api.call('POST', `/v1/sessions/${chat.id}/messages`, { selection: RECORDER, text: 'Summarize my previous request.' });
    expect((await new Session(sharing.api, chat.id).settled()).lastTurn?.reason).toMatch(GUIDANCE);
    expect(moved.received).toEqual([]);
  });

  it('does not let a compaction summary carry Gmail results to a recipient without a grant', async ({ expect }) => {
    const { connect, session, readGmail, ask, allow } = await rig({ config: { compactAtTokens: 1 } });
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
    expect(woken.lastTurn).toMatchObject({ status: 'failed', reason: expect.stringMatching(GUIDANCE) });
    expect(leaks(model.received.map(({ body }) => JSON.stringify(body)))).toBe(0);
  });

  it('does not send a mail that starts a Gmail routine to a default provider without a grant', async ({ expect }) => {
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
    const view = await new Session(api, run.sessionId).settled();
    expect(view.lastTurn).toMatchObject({ status: 'failed', reason: expect.stringMatching(GUIDANCE) });
    expect(leaks(model.received.map(({ body }) => JSON.stringify(body)))).toBe(0);
  });
});
