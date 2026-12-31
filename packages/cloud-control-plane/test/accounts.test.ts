import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { Accounts } from '../src/accounts.ts';
import { Store } from '../src/store.ts';
import { PASSWORD, start } from './harness.ts';

const enter = (email: string, password = PASSWORD) => ({ email, password });

describe('accounts', () => {
  it('renews active Home devices but honours sign-out, 14 days of inactivity and the 90 day limit', () => {
    const start = Date.now();
    const day = (days: number) => vi.setSystemTime(start + days * 86_400_000);
    vi.useFakeTimers({ now: start, toFake: ['Date'] });
    onTestFinished(() => { vi.useRealTimers(); });
    const store = new Store(':memory:', 'fly');
    onTestFinished(() => store.close());
    const accounts = new Accounts(store);
    const owner = store.addAccount('ada@example.com', 'hash')!;
    const active = accounts.openHome(owner);
    const idle = accounts.openHome(owner);
    const removed = accounts.openHome(owner);
    day(12);
    expect(accounts.homeOf(active)).toEqual(owner);
    expect(accounts.homeOf(removed)).toEqual(owner);
    accounts.signOut(removed);
    day(14);
    expect(accounts.homeOf(idle)).toBeNull();
    expect(accounts.homeOf(removed)).toBeNull();
    for (const n of [15, 25, 35, 45, 55, 65, 75, 85, 89]) {
      day(n);
      expect(accounts.homeOf(active)).toEqual(owner);
    }
    day(90);
    expect(accounts.homeOf(active)).toBeNull();
  });

  it('sign up, sign in on a second device and sign out on one', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer('Ada@Example.com');
    const second = await skydocked.ask<{ token: string }>('POST', '/v1/sessions', '', enter('ada@example.com'));
    expect(second.status).toBe(201);
    expect((await skydocked.ask('GET', '/v1/account', second.body.token)).body).toMatchObject({ email: 'ada@example.com' });
    expect((await skydocked.ask('DELETE', '/v1/sessions/current', ada.token)).status).toBe(200);
    expect((await skydocked.ask('GET', '/v1/account', ada.token)).status).toBe(401);
    expect((await skydocked.ask('GET', '/v1/account', second.body.token)).status).toBe(200);
  });

  it('give the same answer for an unknown address and a wrong password', async () => {
    const skydocked = await start();
    await skydocked.customer();
    const wrong = await skydocked.ask('POST', '/v1/sessions', '', enter('ada@example.com', 'not the password'));
    const unknown = await skydocked.ask('POST', '/v1/sessions', '', enter('nobody@example.com'));
    expect(wrong.status).toBe(400);
    expect(unknown).toEqual(wrong);
  });

  it('refuse a second account for one address, a short password and a wrong body', async () => {
    const skydocked = await start();
    await skydocked.customer();
    expect((await skydocked.ask('POST', '/v1/accounts', '', enter('ADA@example.com'))).body.error).toBe('email_taken');
    expect((await skydocked.ask('POST', '/v1/accounts', '', enter('new@example.com', 'short'))).body.message).toBe('password: must have at least 12 characters');
    expect((await skydocked.ask('POST', '/v1/accounts', '', 'not json')).status).toBe(400);
    expect((await skydocked.ask('POST', '/v1/accounts', '', enter('new@example.com', 'x'.repeat(20_000)))).status).toBe(413);
  });

  it('answer nothing without a session', async () => {
    const skydocked = await start();
    for (const [method, path] of [['GET', '/v1/account'], ['POST', '/v1/boxes'], ['POST', '/v1/billing/checkout'], ['POST', '/v1/billing/portal'], ['DELETE', '/v1/boxes/abc']] as const) {
      expect((await skydocked.ask(method, path, 'ocs_guess', method === 'GET' ? undefined : {})).status).toBe(401);
    }
    expect((await skydocked.ask('GET', '/v1/nothing')).status).toBe(404);
  });

  it('slow down guesses from one address, and trust the proxy header only when it is configured', async () => {
    const skydocked = await start({ CLIENT_IP_HEADER: 'Fly-Client-IP' });
    const guess = async (ip: string) => (await skydocked.send('POST', '/v1/sessions', '', {}, { 'fly-client-ip': ip })).status;
    for (let count = 0; count < 20; count++) expect(await guess('203.0.113.1')).toBe(400);
    expect(await guess('203.0.113.1')).toBe(429);
    expect(await guess('203.0.113.2')).toBe(400);
  });

  it('finish a request that is running when the service stops', async () => {
    const skydocked = await start();
    const asked = skydocked.send('POST', '/v1/accounts', '', { email: 'ada@example.com', password: PASSWORD });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await skydocked.service.stop();
    expect((await asked).status).toBe(201);
  });

  it('finish the work of a client that is already gone when the service stops', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'skydocked-cloud-'));
    onTestFinished(() => rmSync(folder, { recursive: true }));
    const DATABASE_PATH = join(folder, 'control-plane.sqlite');
    const skydocked = await start({ DATABASE_PATH });
    const client = new AbortController();
    const asked = Array.from({ length: 12 }, (_, count) =>
      fetch(`${skydocked.service.url}/v1/accounts`, { method: 'POST', signal: client.signal, body: JSON.stringify(enter(`${count}@example.com`)) }).catch(() => null),
    );
    for (let round = 0; round < 3; round++) await skydocked.ask('GET', '/healthz');
    client.abort();
    await Promise.all(asked);
    await skydocked.service.stop();
    const database = new DatabaseSync(DATABASE_PATH, { readOnly: true });
    expect(database.prepare('SELECT count(*) AS count FROM accounts').get()).toEqual({ count: 12 });
    database.close();
  });
});
