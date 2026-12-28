import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createRelay } from '../../relay/orbit-relay.mjs';
import type { DaemonClient } from '../../src/api/client';
import { createConnection } from '../../src/state/connection';
import { memoryVault, randomBytes } from '../helpers';

const entry = fileURLToPath(new URL('../../../../dist/main.js', import.meta.url));
const home = mkdtempSync(join(tmpdir(), 'orbit-mobile-reconnect-'));
const wait = { timeout: 20_000, interval: 25 };
const connection = createConnection({ vault: memoryVault(), fetch: (url, init) => fetch(url, init), randomBytes, random: () => 0 });
const reach = () => connection.store.get().reach;
let relay = createRelay({ home });
let daemon: ReturnType<typeof spawn>;
let client: DaemonClient;
let port: number;

function startDaemon() {
  daemon = spawn(process.execPath, [entry], { env: { ...process.env, AGENTD_HOME: home }, stdio: 'ignore' });
}

async function startRelay(at: number) {
  relay = createRelay({ home });
  relay.listen(at, '127.0.0.1');
  await once(relay, 'listening');
  return (relay.address() as AddressInfo).port;
}

async function stop(child: ReturnType<typeof spawn>) {
  if (child.exitCode !== null) return;
  child.kill();
  await once(child, 'exit');
}

beforeAll(async () => {
  if (!existsSync(entry)) throw new Error('Build the daemon first: run `npm ci && npm run build` in the root of the repository.');
  writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' } }));
  writeFileSync(join(home, 'secrets.json'), '{}', { mode: 0o600 });
  startDaemon();
  port = await startRelay(0);
  await vi.waitFor(() => expect(existsSync(join(home, 'endpoint.json'))).toBe(true), wait);
  const token = readFileSync(join(home, 'token'), 'utf8').trim();
  await connection.connect({ ok: true, url: `http://127.0.0.1:${port}`, token, tookMs: 0, version: undefined });
  const { current } = connection.store.get();
  if (current.status !== 'connected') throw new Error('not connected');
  client = current.client;
  await vi.waitFor(() => client.sessions(), wait);
});

afterAll(async () => {
  connection.pause();
  relay.closeAllConnections();
  relay.close();
  await stop(daemon);
  rmSync(home, { recursive: true, force: true });
});

test('stopping the relay shows it offline, and it is online by itself once the relay runs again', async () => {
  expect(reach()).toEqual({ status: 'online' });
  relay.closeAllConnections();
  relay.close();
  await expect(client.sessions()).rejects.toThrow('Cannot reach Skydocked');
  expect(reach()).toMatchObject({ status: 'offline', cause: 'unreachable' });
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  expect(reach()).toMatchObject({ status: 'offline', cause: 'unreachable' });
  await startRelay(port);
  await vi.waitFor(() => expect(reach()).toEqual({ status: 'online' }), wait);
  await client.sessions();
});

test('stopping Skydocked behind the relay says that Skydocked is not running, and it is online by itself once Skydocked runs again', async () => {
  await stop(daemon);
  await expect(client.sessions()).rejects.toThrow('Skydocked is not running');
  expect(reach()).toMatchObject({ status: 'offline', cause: 'stopped' });
  startDaemon();
  await vi.waitFor(() => expect(reach()).toEqual({ status: 'online' }), wait);
  await client.sessions();
});
