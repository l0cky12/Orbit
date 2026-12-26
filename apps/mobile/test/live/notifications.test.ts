import { spawn } from 'node:child_process';
import { randomBytes as nodeRandomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createRelay } from '../../relay/orbit-relay.mjs';
import { DaemonClient } from '../../src/api/client';
import { emptyInbox } from '../../src/intents/inbox';
import { createAlerts } from '../../src/notifications/alerts';
import { notificationsApi, type Message } from '../../src/notifications/api';
import { parseLink } from '../../src/notifications/links';
import { findChat } from '../../src/notifications/target';
import { createChats } from '../../src/state/chat';
import { createUnsent } from '../../src/state/connection';
import { memoryVault, randomBytes } from '../helpers';

const entry = fileURLToPath(new URL('../../../../dist/main.js', import.meta.url));
const home = mkdtempSync(join(tmpdir(), 'orbit-mobile-alerts-'));
const relay = createRelay({ home });
const wait = { timeout: 15_000, interval: 25 };
let daemon: ReturnType<typeof spawn>;
let client: DaemonClient;
let link: { url: string; token: string };

beforeAll(async () => {
  if (!existsSync(entry)) throw new Error('Build the daemon first: run `npm ci && npm run build` in the root of the repository.');
  writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' } }));
  writeFileSync(join(home, 'secrets.json'), '{}', { mode: 0o600 });
  daemon = spawn(process.execPath, [entry], { env: { ...process.env, AGENTD_HOME: home }, stdio: 'ignore' });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  await vi.waitFor(() => expect(existsSync(join(home, 'endpoint.json'))).toBe(true), wait);
  link = { url: `http://127.0.0.1:${(relay.address() as AddressInfo).port}`, token: readFileSync(join(home, 'token'), 'utf8').trim() };
  client = new DaemonClient({ ...link, fetch: (url, init) => fetch(url, init), randomBytes });
  await vi.waitFor(() => client.health(), wait);
});

afterAll(async () => {
  relay.closeAllConnections();
  relay.close();
  if (daemon.exitCode === null) {
    daemon.kill();
    await once(daemon, 'exit');
  }
  rmSync(home, { recursive: true, force: true });
});

test('a sideloaded phone gets the approval card and the reply, and each link leads to the chat', async () => {
  const shown: Message[] = [];
  const phone = { allow: async () => true, pushToken: async () => null, show: async (message: Message) => void shown.push(message), watch: async () => {}, unwatch: async () => {} };
  const api = notificationsApi(client);
  const alerts = createAlerts({ vault: memoryVault(), phone, api: () => api, newId: randomUUID });
  expect(await alerts.turnOn(link)).toMatchObject({ channel: 'local' });

  const { id } = await client.createSession('Garden');
  await client.post(id, { text: 'call write_file {"path":"a.md","content":"a"}', turnId: 'one' });
  const collected = (count: number) => vi.waitFor(async () => { await alerts.collect(); expect(shown).toHaveLength(count); }, wait);
  await collected(1);
  const card = parseLink(shown[0]?.link);
  expect(card?.kind).toBe('card');
  expect(await findChat(api, 'card', card?.id ?? '')).toBe(id);
  expect(await findChat(api, 'bot', id)).toBe(id);
  await expect(findChat(api, 'bot', 'nobody')).rejects.toMatchObject({ status: 404 });

  await client.decide(id, card?.id.replace(`${id}.`, '') ?? '', 'approve');
  await collected(2);
  expect(parseLink(shown[1]?.link)).toEqual({ kind: 'chat', id });

  await alerts.change({ mutedBots: [id] });
  await client.post(id, { text: 'hello', turnId: 'two' });
  await vi.waitFor(async () => expect((await client.session(id)).status).toBe('idle'), wait);
  expect(await alerts.collect()).toBe(0);
  await alerts.turnOff();
  expect(await api.devices()).toEqual([]);
});

test('an image from the share sheet reaches the chat of the Bot', async () => {
  const { id } = await client.createSession('Photos');
  const data = nodeRandomBytes(3_000).toString('base64');
  const files = new Map([['1.json', JSON.stringify({ text: 'What is this?', botId: id, image: '1.jpg' })]]);
  const inbox = { names: () => [...files.keys()], read: async (name: string) => files.get(name) ?? '', image: async () => ({ data, bytes: 3_000 }), remove: (name: string) => void files.delete(name) };
  const api = notificationsApi(client);
  expect(await emptyInbox({ inbox, client, findBot: (bot) => findChat(api, 'bot', bot), chats: createChats(createUnsent(memoryVault())), isUnsent: () => false, selection: null })).toEqual({ sent: id, waiting: null });
  const asked = (await client.events(id, 0)).find((event) => event.kind === 'turn_started');
  const [, path = ''] = /^Attached file: (\S+) \(image\/jpeg, 3 KB\)$/m.exec(asked?.kind === 'turn_started' ? asked.text : '') ?? [];
  expect(readFileSync(join(home, 'workspace', path)).toString('base64')).toBe(data);
});
