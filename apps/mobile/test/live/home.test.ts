import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, vi } from 'vitest';
import { z } from 'zod';
import { createBot } from '../../src/bots/new-bot';
import { createChats } from '../../src/state/chat';
import { createConnection } from '../../src/state/connection';
import { saveDraft, draftOf } from '../../src/routines/edit';
import { memoryVault, randomBytes } from '../helpers';

/** Starts a real Skydocked Home with one account, runs `scenario` against it, and stops it. */
async function withHome(scenario: (home: { server: string; email: string; password: string }) => Promise<void>) {
  const home = mkdtempSync(join(tmpdir(), 'skydocked-phone-home-'));
  const dist = fileURLToPath(new URL('../../../../dist/', import.meta.url));
  const env = { ...process.env, AGENTD_HOME: home, HOME: home, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent/skydocked-tests' };
  const email = 'phone@example.com';
  const password = 'a disposable test password';
  writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' } }));
  const init = spawnSync(process.execPath, [join(dist, 'cli.js'), 'home', 'init', email, '0'], { env, input: password + '\n' });
  expect(init.status).toBe(0);
  const daemon = spawn(process.execPath, [join(dist, 'main.js')], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let log = '';
  daemon.stderr.on('data', (chunk) => { log += chunk; });
  try {
    const server = await vi.waitFor(() => {
      const address = /"homeUrl":"([^"]+)"/.exec(log)?.[1];
      if (!address) throw new Error('Waiting for Skydocked Home');
      return address;
    }, { timeout: 10_000 });
    await scenario({ server, email, password });
  } finally {
    if (daemon.exitCode === null && daemon.kill()) await once(daemon, 'exit');
    rmSync(home, { force: true, recursive: true });
  }
}

test('the mobile client signs into a live Home, continues a desktop chat and saves a routine for that same Bot', () =>
  withHome(async ({ server, email, password }) => {
    const login = await fetch(server + '/v1/home/login', { method: 'POST', body: JSON.stringify({ email, password }) });
    const { token } = await login.json() as { token: string };
    const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
    const response = await fetch(server + '/v1/home/profile', {
      method: 'PUT', headers,
      body: JSON.stringify({ revision: 0, bots: [{ id: 'pip', name: 'Pip', instructions: 'Take notes.', selection: null, profile: null }] }),
    });
    expect(response.status).toBe(200);
    const { byBot } = await response.json() as { byBot: { pip: string } };
    const chat = server + '/v1/sessions/' + byBot.pip;
    expect((await fetch(chat + '/messages', { method: 'POST', headers, body: JSON.stringify({ text: 'From desktop' }) })).ok).toBe(true);
    expect((await fetch(server + '/v1/home/session', { method: 'DELETE', headers })).ok).toBe(true);

    const connection = createConnection({ vault: memoryVault(), fetch: (url, init) => fetch(url, init), randomBytes });
    await connection.signIn(server, email, password);
    const { current } = connection.store.get();
    if (current.status !== 'connected') throw new Error('The phone did not sign in');
    const { client } = current;
    expect(await client.agents()).toEqual([{ id: 'pip', name: 'Pip', sessionId: byBot.pip }]);
    expect(await client.events(byBot.pip, 0)).toContainEqual(expect.objectContaining({ kind: 'turn_started', text: 'From desktop' }));
    const stream = client.stream(byBot.pip, 0, AbortSignal.timeout(8_000));
    expect((await stream.next()).value).toBeTruthy();
    await stream.return(undefined);
    await vi.waitFor(async () => expect((await client.session(byBot.pip)).status).toBe('idle'));
    await client.post(byBot.pip, { text: 'From phone', turnId: 'phone-once' });
    await client.addMemory('Remember the mobile meeting.');
    const saved = await saveDraft(client, { ...draftOf(null), botId: 'pip', title: 'Brief', prompt: 'Summary' }, null);
    expect(saved.botId).toBe('pip');
    const edited = await saveDraft(client, { ...draftOf(saved), title: 'Edited elsewhere' }, saved);
    await expect(saveDraft(client, { ...draftOf(saved), prompt: 'Stale text' }, saved)).rejects.toThrow(/changed on another device/);
    await expect(client.pauseRoutine(saved.id, true, saved.updatedAt)).rejects.toThrow(/changed on another device/);
    await expect(client.removeRoutine(saved.id, saved.updatedAt)).rejects.toThrow(/changed on another device/);
    expect(await client.routine(saved.id)).toEqual(edited);
    expect(await connection.forget()).toBe(true);
    expect(connection.store.get().current.status).toBe('none');
    const revoked = await fetch(server + '/v1/health', { headers: { authorization: 'Bearer ' + current.token } });
    expect(revoked.status).toBe(401);

    const again = await fetch(server + '/v1/home/login', { method: 'POST', body: JSON.stringify({ email, password }) });
    const session = await again.json() as { token: string };
    const read = async (url: string) => (await fetch(url, { headers: { authorization: 'Bearer ' + session.token } })).json();
    expect(await read(chat + '/events')).toMatchObject({ events: expect.arrayContaining([expect.objectContaining({ text: 'From phone' })]) });
    expect(await read(server + '/v1/home/profile')).toMatchObject({ botByRoutine: { [saved.id]: 'pip' } });
    expect(await read(server + '/v1/memories')).toMatchObject({ memories: [{ text: 'Remember the mobile meeting.' }] });
  }));

test('a message that reached a live Home while the phone never heard back is not sent twice when you edit it, and a draft survives a restart', () =>
  withHome(async ({ server, email, password }) => {
    const vault = memoryVault();
    let isLost = true;
    const lossy: Parameters<typeof createConnection>[0]['fetch'] = async (url, init) => {
      const reply = await fetch(url, init);
      // The first message is accepted by Home, and the phone loses the answer.
      if (isLost && init.method === 'POST' && new URL(url).pathname.endsWith('/messages')) {
        isLost = false;
        throw new Error('connection lost');
      }
      return reply;
    };
    const connection = createConnection({ vault, fetch: lossy, randomBytes, draftSaveMs: 0 });
    await connection.signIn(server, email, password);
    const { current } = connection.store.get();
    if (current.status !== 'connected') throw new Error('The phone did not sign in');
    const { id } = await current.client.createSession('Drafts');
    const chat = createChats(connection.unsent, connection.drafts).open({ client: current.client, sessionId: id });

    chat.type('Plan the trip to Lisbn');
    await connection.drafts.flush();
    await chat.send('Plan the trip to Lisbn');
    expect(chat.store.get().outgoing).toMatchObject({ text: 'Plan the trip to Lisbn', problem: expect.stringContaining('Cannot reach') });
    await connection.unsent.flush();

    const restarted = createConnection({ vault, fetch: lossy, randomBytes, draftSaveMs: 0 });
    await restarted.restore();
    const next = restarted.store.get().current;
    if (next.status !== 'connected') throw new Error('The phone lost its session');
    const reopened = createChats(restarted.unsent, restarted.drafts).open({ client: next.client, sessionId: id });
    expect(reopened.store.get().outgoing).toMatchObject({ text: 'Plan the trip to Lisbn' });
    expect(await reopened.edit()).toBe('Plan the trip to Lisbn');
    reopened.type('Plan the trip to Lisbon');
    await vi.waitFor(async () => expect((await next.client.events(id, 0)).some(({ kind }) => kind === 'turn_ended')).toBe(true));

    await reopened.send('Plan the trip to Lisbon');
    expect(reopened.store.get().problem).toMatch(/already reached Skydocked/);
    expect(reopened.draft()).toBe('Plan the trip to Lisbon');
    const before = await next.client.events(id, 0);
    expect(before.filter(({ kind }) => kind === 'turn_started')).toHaveLength(1);

    await reopened.send('Plan the trip to Lisbon');
    await vi.waitFor(async () => {
      const after = await next.client.events(id, 0);
      expect(after.filter((event) => event.kind === 'turn_started').map((event) => 'text' in event && event.text)).toEqual(['Plan the trip to Lisbn', 'Plan the trip to Lisbon']);
    });
    expect(restarted.drafts.store.get().byChat).toEqual({});
    expect(await restarted.forget()).toBe(true);
    expect(vault.saved).toEqual({});
  }));

test('a Bot made on the phone keeps the other Bots whole, opens its chat, and is made once', () =>
  withHome(async ({ server, email, password }) => {
    const connection = createConnection({ vault: memoryVault(), fetch: (url, init) => fetch(url, init), randomBytes });
    await connection.signIn(server, email, password);
    const { current } = connection.store.get();
    if (current.status !== 'connected') throw new Error('The phone did not sign in');
    const { client } = current;
    const read = () => client.request('/v1/home/profile', z.object({ revision: z.number(), bots: z.array(z.looseObject({ id: z.string() })) }));
    const pip = {
      id: 'pip', name: 'Pip', instructions: 'Take notes.', selection: null,
      profile: { about: 'Notes', shape: 'bean', color: 'purple', language: 'English', voice: { name: 'Alice', speed: 1, source: 'kokoro', id: 'bf_alice' }, tasks: [{ title: 'Draft', step: 'Polish', progress: 0.4 }], suggestions: [], pinned: true },
    };
    await client.request('/v1/home/profile', z.unknown(), { method: 'PUT', body: { revision: 0, bots: [pip] } });
    const before = await read();

    const marlow = { id: 'bot-from-phone', name: ' Marlow ', about: 'Plans trips', instructions: 'Keep it short.', color: 'teal' } as const;
    const chat = await createBot(client, marlow);
    const after = await read();
    expect(after.bots[0]).toEqual(before.bots[0]);
    expect(after.bots[1]).toMatchObject({ name: 'Marlow', instructions: 'Keep it short.', sessionId: chat, profile: { about: 'Plans trips', color: 'teal' } });
    expect((await client.agents()).map(({ name }) => name)).toEqual(['Pip', 'Marlow']);
    expect(await createBot(client, marlow)).toBe(chat);
    await expect(createBot(client, { ...marlow, id: 'bot-other', name: 'pip' })).rejects.toThrow(/already have a Bot named pip/);
    expect((await read()).revision).toBe(after.revision);
  }), 20_000);
