import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Fetch } from '../src/api/client';
import { createConnection, retryDelay } from '../src/state/connection';
import { fakeFetch, json, memoryVault, randomBytes } from './helpers';

const healthy = () => {
  const { fetch, sent } = fakeFetch(() => json({ status: 'ok' }), 'good');
  return { network: { fetch, randomBytes }, sent };
};

test('saves a connection that was checked, and restores it on the next start', async () => {
  const vault = memoryVault();
  const first = createConnection({ vault, ...healthy().network });
  await first.restore();
  expect(first.store.get().current.status).toBe('none');

  const checked = await first.check(' 100.101.102.103 ', ' good\n');
  if (!checked.ok) throw new Error(checked.problem);
  await first.connect(checked);

  const next = createConnection({ vault, ...healthy().network });
  await next.restore();
  expect(next.store.get().current).toMatchObject({ status: 'connected', token: 'good', client: { url: 'http://100.101.102.103:7718' } });
});

test('a failed check says why and saves nothing', async () => {
  const vault = memoryVault();
  const connection = createConnection({ vault, ...healthy().network });
  expect(await connection.check('box', 'bad')).toEqual({ ok: false, problem: expect.stringContaining('does not match') });
  expect(await connection.check('box', 'two words')).toEqual({ ok: false, problem: expect.stringContaining('one line') });
  expect(vault.saved).toEqual({});
});

test('never sends the token to an address that is not safe', async () => {
  const { network, sent } = healthy();
  await createConnection({ vault: memoryVault(), ...network }).check('http://example.com', 'good');
  expect(sent).toEqual([]);
});

test('forgets the token', async () => {
  const vault = memoryVault({ 'skydocked.connection': '{"url":"http://box:7718","token":"good"}' });
  const connection = createConnection({ vault, ...healthy().network });
  await connection.restore();
  await connection.forget();
  expect(vault.saved).toEqual({});
  expect(connection.store.get().current.status).toBe('none');
});

test.each(['not json', '{"url":1}', '[]'])('starts without a connection when the saved one is damaged: %s', async (text) => {
  const connection = createConnection({ vault: memoryVault({ 'skydocked.connection': text }), ...healthy().network });
  await connection.restore();
  expect(connection.store.get().current.status).toBe('none');
});

const unsentMessage = { turnId: 't1', text: 'hello', problem: 'offline' };

test('keeps unsent messages on the phone across a restart, and deletes them when you forget the connection', async () => {
  const vault = memoryVault({ 'skydocked.connection': '{"url":"http://box:7718","token":"good"}', 'skydocked.unsent': JSON.stringify({ s1: unsentMessage }) });
  const connection = createConnection({ vault, ...healthy().network });
  await connection.restore();
  expect(connection.unsent.store.get().byChat).toEqual({ s1: unsentMessage });
  await connection.forget();
  expect(vault.saved).toEqual({});
  expect(connection.unsent.store.get().byChat).toEqual({});
});

test('unsent messages of one computer do not follow you to another', async () => {
  const vault = memoryVault({ 'skydocked.connection': '{"url":"http://box:7718","token":"good"}', 'skydocked.unsent': JSON.stringify({ s1: unsentMessage }) });
  const connection = createConnection({ vault, ...healthy().network });
  await connection.restore();
  await connection.connect({ ok: true, url: 'http://box:7718', token: 'new', tookMs: 0, version: undefined });
  expect(connection.unsent.store.get().byChat).toEqual({ s1: unsentMessage });
  await connection.connect({ ok: true, url: 'http://other:7718', token: 'good', tookMs: 0, version: undefined });
  expect(connection.unsent.store.get().byChat).toEqual({});
});

test.each([
  { text: 'not json', readable: false },
  { text: '{', readable: false },
  { text: '{"s1":{"text":1}}', readable: true },
  { text: '{"s1":null}', readable: true },
  { text: '{"s1":7,"s2":false}', readable: true },
])('starts without unsent messages when the saved ones are damaged: $text', async ({ text, readable }) => {
  const vault = memoryVault({ 'skydocked.connection': '{"url":"http://box:7718","token":"good"}', 'skydocked.unsent': text });
  const read = vi.spyOn(vault, 'read');
  const connection = createConnection({ vault, ...healthy().network });
  await connection.restore();
  expect(connection.store.get().current.status).toBe('connected');
  expect(read).toHaveBeenCalledWith('skydocked.unsent');
  expect(connection.unsent.store.get().byChat).toEqual({});
  connection.unsent.keep('other', unsentMessage);
  await connection.unsent.flush();
  if (!readable) {
    expect(vault.saved['skydocked.unsent']).toBe(text);
    expect(connection.unsent.store.get().saving).toBe('failed');
  } else {
    expect(JSON.parse(vault.saved['skydocked.unsent']!)).toEqual({ ...JSON.parse(text), other: unsentMessage });
  }
});

test('retry waits double from 1 to 30 seconds, each at a random point in the upper half of its step', () => {
  expect([0, 1, 2, 3, 4, 5, 6, 20].map((attempt) => retryDelay(attempt, () => 1))).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
  expect([0, 1, 5, 20].map((attempt) => retryDelay(attempt, () => 0))).toEqual([500, 1_000, 15_000, 15_000]);
  expect(retryDelay(3, () => 0.5)).toBe(6_000);
});

describe('when the computer cannot be reached', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /**
   * A computer behind the relay that answers, cannot be reached, never answers, or runs the relay without Skydocked. Like the
   * real relay, it proves its identity even when Skydocked is not running.
   */
  function computer() {
    let state: 'up' | 'down' | 'silent' | 'stopped' = 'up';
    const checks: number[] = [];
    const relay = fakeFetch(({ url }) => {
      if (state === 'stopped') return json({ error: 'Skydocked is not running on the computer.' }, 502);
      return url.endsWith('/v1/health') ? json({ status: 'ok' }) : json({ sessions: [] });
    }, 'good');
    const fetch: Fetch = async (url, init) => {
      if (url.includes('/identity')) checks.push(Date.now());
      if (init.signal.aborted) throw new DOMException('stopped', 'AbortError');
      if (state === 'down') throw new TypeError('Network request failed');
      if (state === 'silent') return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError'))));
      return relay.fetch(url, init);
    };
    return { fetch, checks, set: (next: typeof state) => void (state = next) };
  }

  async function connectTo(box: ReturnType<typeof computer>) {
    const connection = createConnection({ vault: memoryVault(), fetch: box.fetch, randomBytes, random: () => 1 });
    await connection.connect({ ok: true, url: 'http://box:7718', token: 'good', tookMs: 0, version: undefined });
    const { current } = connection.store.get();
    if (current.status !== 'connected') throw new Error('not connected');
    return { connection, client: current.client, reach: () => connection.store.get().reach, start: Date.now() };
  }
  const offline = (cause: 'unreachable' | 'stopped', isChecking = false) => ({ status: 'offline', cause, isChecking });

  test('a failed request shows it offline, and it checks again after 1, 2, 4, 8 and 16 seconds, then every 30', async () => {
    const box = computer();
    const { client, reach, start } = await connectTo(box);
    box.set('down');
    await expect(client.sessions()).rejects.toThrow('Cannot reach Skydocked');
    expect(reach()).toEqual(offline('unreachable'));
    await vi.advanceTimersByTimeAsync(91_000);
    expect(box.checks.map((at) => at - start)).toEqual([0, 1_000, 3_000, 7_000, 15_000, 31_000, 61_000, 91_000]);
    expect(reach()).toEqual(offline('unreachable'));
  });

  test('it is online again by itself when the computer answers, and then stops checking', async () => {
    const box = computer();
    const { client, reach } = await connectTo(box);
    box.set('down');
    await client.sessions().catch(() => {});
    await vi.advanceTimersByTimeAsync(1_000);
    box.set('up');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(reach()).toEqual({ status: 'online' });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(box.checks).toHaveLength(3);
  });

  test('any answer from the computer means online at once, and the waiting check is called off', async () => {
    const box = computer();
    const { client, reach } = await connectTo(box);
    box.set('down');
    await client.sessions().catch(() => {});
    box.set('up');
    await client.sessions();
    expect(reach()).toEqual({ status: 'online' });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(box.checks).toHaveLength(2);
  });

  test('checks stop in the background, and run at once when the app is in front again', async () => {
    const box = computer();
    const { connection, client, start } = await connectTo(box);
    box.set('down');
    await client.sessions().catch(() => {});
    connection.pause();
    await client.sessions().catch(() => {});
    await vi.advanceTimersByTimeAsync(600_000);
    expect(box.checks).toHaveLength(2);
    connection.resume();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(box.checks.map((at) => at - start)).toEqual([0, 0, 600_000, 601_000]);
  });

  test('Retry and a network change check at once and start the waits over', async () => {
    const box = computer();
    const { connection, client, reach, start } = await connectTo(box);
    box.set('down');
    await client.sessions().catch(() => {});
    await vi.advanceTimersByTimeAsync(20_000);
    expect(box.checks).toHaveLength(5);
    connection.reconnect();
    expect(reach()).toEqual(offline('unreachable', true));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(box.checks.map((at) => at - start).slice(5)).toEqual([20_000, 21_000]);
    box.set('up');
    connection.reconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(reach()).toEqual({ status: 'online' });
  });

  test('when the relay answers and Skydocked does not, it says that Skydocked is not running, and still waits longer each time', async () => {
    const box = computer();
    const { client, reach, start } = await connectTo(box);
    box.set('stopped');
    await expect(client.sessions()).rejects.toThrow('Skydocked is not running');
    expect(reach()).toEqual(offline('stopped'));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(box.checks.map((at) => at - start)).toEqual([0, 1_000, 3_000]);
    expect(reach()).toEqual(offline('stopped'));
    box.set('down');
    await vi.advanceTimersByTimeAsync(4_000);
    expect(reach()).toEqual(offline('unreachable'));
  });

  test('a request that times out starts a check at once, and it is offline only when the check times out too', async () => {
    const box = computer();
    const { client, reach } = await connectTo(box);
    box.set('silent');
    const request = expect(client.sessions()).rejects.toThrow('Cannot reach Skydocked');
    await vi.advanceTimersByTimeAsync(15_000);
    await request;
    expect(reach()).toEqual({ status: 'online' });
    await vi.advanceTimersByTimeAsync(8_000);
    expect(reach()).toEqual(offline('unreachable'));
  });

  test('a request that its caller stops only starts a check, so leaving a chat does not show it offline', async () => {
    const box = computer();
    const { client, reach } = await connectTo(box);
    const leaving = new AbortController();
    leaving.abort();
    await expect(client.stream('s1', 0, leaving.signal).next()).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(0);
    expect(box.checks).toHaveLength(2);
    expect(reach()).toEqual({ status: 'online' });
  });

  test('a check that was still running when you connected elsewhere leaves the next check scheduled', async () => {
    const box = computer();
    const { connection, client, reach, start } = await connectTo(box);
    box.set('silent');
    void client.sessions().catch(() => {});
    await vi.advanceTimersByTimeAsync(15_000);
    await connection.connect({ ok: true, url: 'http://box:7718', token: 'new', tookMs: 0, version: undefined });
    const { current } = connection.store.get();
    if (current.status !== 'connected') throw new Error('not connected');
    box.set('down');
    await current.client.sessions().catch(() => {});
    await vi.advanceTimersByTimeAsync(9_000);
    expect(box.checks.map((at) => at - start).at(-1)).toBe(24_000);
    expect(reach()).toEqual(offline('unreachable'));
  });

  test('a connection you left behind no longer changes what the app shows', async () => {
    const box = computer();
    const { connection, client, reach } = await connectTo(box);
    await connection.connect({ ok: true, url: 'https://other.example.ts.net', token: 'good', tookMs: 0, version: undefined });
    box.set('down');
    await client.sessions().catch(() => {});
    expect(reach()).toEqual({ status: 'online' });
  });
});

test.each(['switch', 'forget'])('a failed cleanup during %s leaves a consistent, writable connection after restart', async action => {
  const vault = memoryVault({ 'skydocked.connection': '{"url":"http://box:7718","token":"good"}', 'skydocked.drafts': '{"s1":{"text":"old"}}' });
  const open = () => createConnection({ vault, ...healthy().network });
  const first = open();
  await first.restore();
  const remove = vault.remove;
  vault.remove = async key => {
    if (key === 'skydocked.drafts') throw new Error('locked');
    await remove(key);
  };
  const other = { ok: true as const, url: 'http://other:7718', token: 'good', tookMs: 1, version: undefined };
  await expect(action === 'switch' ? first.connect(other) : first.forget()).rejects.toThrow(/cleanup/);
  const expected = action === 'switch' ? { status: 'connected', client: { url: other.url } } : { status: 'none' };
  expect(first.store.get().current).toMatchObject(expected);
  expect(first.drafts.store.get().byChat).toEqual({});
  if (action === 'switch') {
    first.drafts.keep('s1', { text: 'new' });
    await first.drafts.flush();
  }
  vault.remove = remove;
  const next = open();
  await next.restore();
  expect(next.store.get().current).toMatchObject(expected);
  expect(vault.saved['skydocked.drafts']).toBeUndefined();
  if (action === 'forget') {
    expect(vault.saved).toEqual({});
    await next.connect(other);
    next.drafts.keep('s1', { text: 'new' });
    await next.drafts.flush();
  }
  const restart = open();
  await restart.restore();
  expect(restart.drafts.store.get().byChat).toEqual({ s1: { text: 'new' } });
});

test('failure to commit a switch leaves the old connection writable', async () => {
  const vault = memoryVault({ 'skydocked.connection': '{"url":"http://box:7718","token":"good"}' });
  const first = createConnection({ vault, ...healthy().network });
  await first.restore();
  vi.spyOn(vault, 'write').mockRejectedValueOnce(new Error('locked'));
  await expect(first.connect({ ok: true, url: 'http://next:7718', token: 'good', tookMs: 1, version: undefined })).rejects.toThrow('locked');
  first.drafts.keep('s1', { text: 'still here' });
  await first.drafts.flush();
  const next = createConnection({ vault, ...healthy().network });
  await next.restore();
  expect(next.store.get().current).toMatchObject({ client: { url: 'http://box:7718' } });
  expect(next.drafts.store.get().byChat.s1?.text).toBe('still here');
});
