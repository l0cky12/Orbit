import { hash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { expect, it } from 'vitest';
import { homeCommand } from '../src/cli-home.js';
import { lockHome } from '../src/db.js';
import { initHome, loadAccount } from '../src/home/account.js';
import { makeHome, startInProcess } from './helpers.js';

const email = 'local@example.test';
const password = 'test sync account only';
const appearance = { theme: 'light', density: 'cozy', accent: 'Blue', wordWrap: true, spelling: false };

it('syncs through the authenticated gateway without exposing device services or accepting executable configuration', async () => {
  const home = makeHome();
  await initHome(home.path, email, password, 0);
  const { daemon } = await startInProcess(home);
  const server = daemon.homeUrl;
  if (!server) throw new Error('Missing Home gateway');
  async function device(syncOnly = true) {
    const login = await fetch(server + (syncOnly ? '/v1/home/sync/login' : '/v1/home/login'), { method: 'POST', body: JSON.stringify({ email, password }) });
    const { token } = z.object({ token: z.string() }).parse(await login.json());
    return (path = '/v1/home/sync', method = 'GET', body?: unknown) => fetch(server + path, {
      method, headers: { authorization: 'Bearer ' + token }, body: JSON.stringify(body),
    });
  }
  const first = await device();
  const second = await device();
  const legacy = await device(false);
  expect((await legacy('/v1/home/profile')).status).toBe(200);
  expect((await first('/v1/home/profile')).status).toBe(404);
  expect((await first('/v1/home/account')).status).toBe(200);
  for (const path of ['/v1/vault', '/v1/boxes', '/v1/byo-boxes']) {
    expect(await (await first(path)).json()).toEqual({ error: 'No such Home endpoint.' });
  }
  expect((await fetch(server + '/v1/home/sync')).status).toBe(401);
  expect(await (await first()).json()).toEqual({ revision: 0, appearance: null });
  const put = (revision: number, next: unknown) => first(undefined, 'PUT', { revision, appearance: next });
  for (const key of ['modifierSend', 'command', 'vault', 'token', 'permissions', 'agent', 'path']) {
    expect((await put(0, { ...appearance, [key]: 'test' })).status).toBe(400);
  }
  expect((await put(0, appearance)).ok).toBe(true);
  // The first response was lost. Replay cannot increment the version.
  expect(await (await put(0, appearance)).json()).toEqual({ revision: 1, appearance });
  expect(await (await second()).json()).toEqual({ revision: 1, appearance });
  expect((await second(undefined, 'PUT', { revision: 0, appearance: { ...appearance, theme: 'dark' } })).status).toBe(409);
  expect((await put(1, null)).ok).toBe(true);
  expect((await put(1, appearance)).status).toBe(409);
  expect(await (await second()).json()).toEqual({ revision: 2, appearance: null });
  const path = '/v1/home/sync/history';
  expect((await legacy(path)).status).toBe(404);
  const ciphertext = '-----BEGIN AGE ENCRYPTED FILE-----\n' + 'A'.repeat(160) + '\n-----END AGE ENCRYPTED FILE-----\n';
  expect(await (await first(path)).json()).toEqual({ revision: 0, ciphertext: null });
  expect((await first(path, 'PUT', { revision: 0, ciphertext: 'plain text' })).status).toBe(400);
  const publish = { revision: 0, ciphertext };
  expect((await first(path, 'PUT', publish)).status).toBe(200);
  expect(await (await second(path)).json()).toEqual({ revision: 1, ciphertext });
  expect((await second(path, 'PUT', { revision: 1, ciphertext: ciphertext.replace('AAA', 'BBB') })).status).toBe(409);
  expect((await second(path, 'PUT', { revision: 1, ciphertext: null })).status).toBe(200);
  expect((await first(path, 'PUT', publish)).status).toBe(409);
  expect(await (await second(path)).json()).toEqual({ revision: 2, ciphertext: null });
  await first('/v1/home/session', 'DELETE');
  expect((await first()).status).toBe(401);
  expect((await second()).status).toBe(200);
});

it('keeps sync grants outside the device list understood by older workspace servers', async () => {
  const home = makeHome();
  await initHome(home.path, email, password, 0);
  const owner = loadAccount(home.path);
  const credentials = { email, password };
  const signal = new AbortController().signal;
  const sync = await owner?.login(credentials, signal, true);
  const workspace = await owner?.login(credentials, signal);
  if (!sync || !workspace) throw new Error('Expected both grants');
  const legacy = z.object({ devices: z.record(z.string(), z.number()) }).parse(JSON.parse(readFileSync(join(home.path, 'home-account.json'), 'utf8')));
  expect(legacy.devices[hash('sha256', sync.token)]).toBeUndefined();
  expect(legacy.devices[hash('sha256', workspace.token)]).toBeDefined();
  const reopened = loadAccount(home.path);
  expect(reopened?.authenticate('Bearer ' + sync.token)?.syncOnly).toBe(true);
  expect(reopened?.authenticate('Bearer ' + workspace.token)?.syncOnly).toBe(false);
});

it('lets the stopped private server revoke exactly one sync device without exposing its token or affecting workspace grants', async () => {
  const { path } = makeHome();
  await initHome(path, email, password, 0);
  const owner = loadAccount(path);
  if (!owner) throw new Error('Missing private account');
  const login = (sync: boolean) => owner.login({ email, password }, new AbortController().signal, sync);
  const a = await login(true), b = await login(true), workspace = await login(false);
  if (!a || !b || !workspace) throw new Error('Missing grant');
  const id = (token: string) => hash('sha256', token).slice(0, 16);
  const devices = await homeCommand(path, ['sync-devices']);
  expect(devices).toContain(id(a.token));
  expect(devices).toContain(id(b.token));
  expect(devices).not.toContain(id(workspace.token));
  expect(devices).not.toContain(a.token);
  const revoke = (value: string) => homeCommand(path, ['revoke-sync', value]);
  await expect(revoke(id(a.token).slice(0, 8))).rejects.toThrow();
  await expect(revoke(id(workspace.token))).rejects.toThrow();
  const lock = lockHome(path);
  try {
    await expect(revoke(id(a.token))).rejects.toThrow(/running/);
  } finally {
    lock.close();
  }
  expect(await revoke(id(a.token))).toContain(id(a.token));
  expect(await homeCommand(path, ['sync-devices'])).not.toContain(id(a.token));
  const reopened = loadAccount(path);
  expect(reopened?.authenticate('Bearer ' + a.token)).toBeNull();
  expect(reopened?.authenticate('Bearer ' + b.token)?.syncOnly).toBe(true);
  expect(reopened?.authenticate('Bearer ' + workspace.token)?.syncOnly).toBe(false);
});
