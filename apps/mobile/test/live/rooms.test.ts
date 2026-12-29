import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createRelay } from '../../relay/orbit-relay.mjs';
import { DaemonClient } from '../../src/api/client';
import { createRoomSend } from '../../src/rooms/send';
import { addEvents, emptyTranscript } from '../../src/state/transcript';
import { randomBytes } from '../helpers';

const entry = fileURLToPath(new URL('../../../../dist/main.js', import.meta.url));
const home = mkdtempSync(join(tmpdir(), 'orbit-mobile-rooms-'));
const relay = createRelay({ home });
const wait = { timeout: 15_000, interval: 25 };
let daemon: ReturnType<typeof spawn>;
let client: DaemonClient;
const call = (tool: string, input: unknown) => `call ${tool} ${JSON.stringify(input)}`;

beforeAll(async () => {
  if (!existsSync(entry)) throw new Error('Build the daemon first: run `npm ci && npm run build` in the root of the repository.');
  writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' } }));
  writeFileSync(join(home, 'secrets.json'), '{}', { mode: 0o600 });
  daemon = spawn(process.execPath, [entry], { env: { ...process.env, AGENTD_HOME: home }, stdio: 'ignore' });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  await vi.waitFor(() => expect(existsSync(join(home, 'endpoint.json'))).toBe(true), wait);
  const link = { url: `http://127.0.0.1:${(relay.address() as AddressInfo).port}`, token: readFileSync(join(home, 'token'), 'utf8').trim() };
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

test('a room of two Bots answers, and a worker of a Bot waits for approval and ends', async () => {
  const token = readFileSync(join(home, 'token'), 'utf8').trim();
  const [marlow, pip] = await Promise.all([client.createSession('Marlow'), client.createSession('Pip')]);
  const roster = [marlow, pip].map(({ id }, index) => ({ id: ['marlow', 'pip'][index], name: ['Marlow', 'Pip'][index], instructions: '', sessionId: id }));
  const synced = await fetch(`${client.url}/v1/agents`, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ agents: roster }) });
  expect(synced.status).toBe(200);
  expect((await client.agents()).map(({ name }) => name)).toEqual(['Marlow', 'Pip']);

  const room = await client.createRoom('Trip', ['pip', 'marlow']);
  expect(room.replyMode).toBe('auto');
  expect(await client.rooms()).toMatchObject([{ id: room.id, title: 'Trip', members: [{ name: 'Pip' }, { name: 'Marlow' }], lastMessage: null }]);
  const send = createRoomSend({ client, roomId: room.id });
  send.type('hello there');
  expect(await send.send()).toBe(true);
  await vi.waitFor(async () => expect((await client.room(room.id)).messages.map(({ kind, authorName, text }) => [kind, authorName, text])).toEqual([['user', 'You', 'hello there'], ['agent', 'Marlow', 'ok']]), wait);
  await client.postToRoom(room.id, '@Pip are you there', 'same-id');
  await client.postToRoom(room.id, '@Pip are you there', 'same-id');
  await vi.waitFor(async () => expect((await client.room(room.id)).messages.filter(({ kind }) => kind === 'user')).toHaveLength(2), wait);
  await vi.waitFor(async () => expect((await client.room(room.id)).messages.at(-1)).toMatchObject({ kind: 'agent', authorName: 'Pip' }), wait);
  await vi.waitFor(async () => expect((await client.room(room.id)).members.map(({ status }) => status)).toEqual(['idle', 'idle']), wait);

  expect(await client.setRoomReplies(room.id, { replyMode: 'everyone' })).toMatchObject({ replyMode: 'everyone', speakerId: null });
  await client.postToRoom(room.id, 'Both please', 'both');
  const replies = async () => (await client.room(room.id)).messages.filter(({ kind }) => kind === 'agent').map(({ authorName }) => authorName);
  await vi.waitFor(async () => expect((await replies()).slice(2).sort()).toEqual(['Marlow', 'Pip']), wait);
  expect(await client.setRoomReplies(room.id, { replyMode: 'speaker', speaker: 'pip' })).toMatchObject({ replyMode: 'speaker', speakerId: 'pip' });
  await client.postToRoom(room.id, 'One answer please', 'combined');
  await vi.waitFor(async () => expect((await replies()).slice(4)).toEqual(['Pip']), wait);
  expect(await client.setRoomReplies(room.id, { replyMode: 'auto' })).toMatchObject({ replyMode: 'auto', speakerId: null });

  const startWorker = (title: string, turnId: string) =>
    client.post(marlow.id, { text: call('spawn_subagent', { title, task: call('write_file', { path: `${title}.md`, content: 'done' }) }), turnId });
  await startWorker('Research', 'spawn-1');
  await vi.waitFor(async () => expect(await client.subagents(marlow.id)).toMatchObject([{ title: 'Research', status: 'running', approvals: [{ tool: 'write_file' }] }]), wait);
  const [research] = await client.subagents(marlow.id);
  const [approval] = research!.approvals;
  await client.decide(approval!.sessionId, approval!.callId, 'approve');
  await vi.waitFor(async () => expect(await client.subagents(marlow.id)).toMatchObject([{ status: 'completed', approvals: [] }]), wait);
  await vi.waitFor(async () => {
    const transcript = addEvents(emptyTranscript, await client.events(marlow.id, 0));
    expect(transcript.turnId).toBeNull();
    expect(transcript.entries.flatMap((entry) => (entry.kind === 'note' ? [entry.text] : []))).toEqual(['Worker finished: Research']);
    expect(transcript.entries.filter(({ kind }) => kind === 'user')).toHaveLength(1);
  }, wait);

  await startWorker('Second', 'spawn-2');
  await vi.waitFor(async () => expect((await client.subagents(marlow.id)).find(({ title }) => title === 'Second')?.approvals).toHaveLength(1), wait);
  const second = (await client.subagents(marlow.id)).find(({ title }) => title === 'Second')!;
  expect(await client.stopSubagent(second.id)).toMatchObject({ status: 'stopped' });
  expect(existsSync(join(home, 'workspace', 'Second.md'))).toBe(false);

  await client.stopRoom(room.id);
  await client.removeRoom(room.id);
  expect(await client.rooms()).toEqual([]);
});
