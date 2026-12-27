import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, vi } from 'vitest';
import { createConnection } from '../../src/state/connection';
import { saveDraft, draftOf } from '../../src/routines/edit';
import { memoryVault, randomBytes } from '../helpers';

test('the mobile client signs into a live Home, continues a desktop chat and saves a routine for that same Bot', async () => {
  const home = mkdtempSync(join(tmpdir(), 'orbit-phone-home-'));
  const dist = fileURLToPath(new URL('../../../../dist/', import.meta.url));
  const env = { ...process.env, AGENTD_HOME: home, HOME: home, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent/orbit-tests' };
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
      if (!address) throw new Error('Waiting for Orbit Home');
      return address;
    }, { timeout: 10_000 });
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
  } finally {
    if (daemon.exitCode === null && daemon.kill()) await once(daemon, 'exit');
    rmSync(home, { force: true, recursive: true });
  }
});
