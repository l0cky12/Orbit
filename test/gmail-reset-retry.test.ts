import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, onTestFinished, vi } from 'vitest';
import { GoogleApps } from '../src/google/apps.js';
import type { Google } from '../src/google/tools.js';
import { saveCursor, savedCursor } from '../src/triggers/cursors.js';
import { GmailCursor } from '../src/triggers/gmail.js';
import { Pollers } from '../src/triggers/pollers.js';
import { askAgainAfterReset } from '../src/triggers/reset-retry.js';
import { Triggers } from '../src/triggers/triggers.js';
import { Secrets } from '../src/secrets.js';
import { makeClockRig } from './clock-rig.js';

/** How the fake Gmail answers one request. A number is an HTTP status. */
type Fault = 'drop' | 'reset' | 'part-of-headers' | 'part-of-body' | 'not-json' | 'wrong-shape' | number;
type Plan = (route: string, nth: number) => Fault | undefined;

const MESSAGES = ['m1', 'm2', 'm3', 'm4', 'm5'];
const at = (minutes: number) => new Date(Date.UTC(2030, 0, 1, 10, minutes));
const NEXT_HISTORY = '1100';
/** A message that reaches the mailbox after the others, once `gmail.lateMail` is set. */
const LATE = 'm6';

const closed = (server: Server) =>
  new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });

/** A real HTTP server on loopback, so a dropped connection is a dropped connection and not a stand-in for one. */
class FakeGmail {
  readonly requests: string[] = [];
  readonly #server: Server;
  readonly #counts = new Map<string, number>();
  plan: Plan = () => undefined;
  whenFaulting: () => void = () => {};
  lateMail = false;

  private constructor(server: Server) {
    this.#server = server;
    server.on('request', (request, response) => this.#answer(request, response));
  }

  static async start(): Promise<FakeGmail> {
    const server = createServer();
    const gmail = new FakeGmail(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => closed(server));
    return gmail;
  }

  get origin(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  count(route: string): number {
    return this.requests.filter((each) => each === route).length;
  }

  #mail(): string[] {
    return this.lateMail ? [...MESSAGES, LATE] : [...MESSAGES];
  }

  #answer(request: IncomingMessage, response: ServerResponse): void {
    request.resume();
    const url = new URL(request.url ?? '/', this.origin);
    const send = (body: unknown, status = 200) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (url.pathname === '/token') return send({ access_token: 'fake-read-only', expires_in: 3600 });
    const route = url.pathname.slice('/users/me/'.length);
    this.requests.push(route);
    const nth = (this.#counts.get(route) ?? 0) + 1;
    this.#counts.set(route, nth);
    const fault = this.plan(route, nth);
    if (fault !== undefined) this.whenFaulting();
    const { socket } = request;
    if (fault === 'drop') return void socket.destroy();
    if (fault === 'reset') return void socket.resetAndDestroy();
    if (fault === 'part-of-headers') {
      socket.write('HTTP/1.1 200 OK\r\ncontent-ty');
      return void setTimeout(() => socket.destroy(), 10);
    }
    if (fault === 'part-of-body') {
      response.writeHead(200, { 'content-type': 'application/json', 'content-length': '200' });
      response.write('{"historyId":');
      return void setTimeout(() => socket.destroy(), 10);
    }
    if (fault === 'not-json') return void response.end('<html>sorry</html>');
    if (fault === 'wrong-shape') return send({ unexpected: true });
    if (typeof fault === 'number') return send({ error: { message: `fake ${fault}` } }, fault);
    if (route === 'history') {
      const history = this.#mail().map((id, index) => ({ id: String(1001 + index), messagesAdded: [{ message: { id } }] }));
      return send({ historyId: NEXT_HISTORY, history });
    }
    if (route === 'profile') return send({ historyId: NEXT_HISTORY });
    if (route === 'messages') return send({ messages: this.#mail().reverse().map((id) => ({ id })) });
    const index = this.#mail().indexOf(route.slice('messages/'.length));
    if (index < 0) return send({ error: { message: 'not found' } }, 404);
    const id = this.#mail()[index] ?? '';
    const arrived = id === LATE ? at(4).getTime() : at(1).getTime() + index;
    send({ id, threadId: `t-${id}`, internalDate: String(arrived), snippet: `snippet ${id}`, labelIds: ['INBOX'], payload: { headers: [{ name: 'From', value: `${id}@example.com` }, { name: 'Subject', value: `Subject ${id}` }] } });
  }
}

/** The real Gmail trigger path: Pollers, the real GoogleApps request code, real fetch, and a fake Gmail on loopback. */
async function makeRig(gmail: FakeGmail) {
  const rig = makeClockRig();
  const { db, routines, secrets } = rig;
  const home = mkdtempSync(join(tmpdir(), 'orbit-reset-retry-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'google-accounts.json'), JSON.stringify({ accounts: [{ id: '1001', email: 'demo@example.test', services: ['gmail'], refreshedAt: Date.now(), ended: null }] }));
  const logger = { info: () => {}, error: () => {} };
  const urls = { gmail: gmail.origin, token: `${gmail.origin}/token` } as unknown as ConstructorParameters<typeof GoogleApps>[0]['urls'];
  const apps = new GoogleApps({ config: { home } as never, mcp: {} as never, secrets: new Secrets({}), log: logger, client: { id: 'synthetic', secret: 'synthetic' }, urls, openVault: async () => ({ get: async () => 'fake-local-value' }) as never, isTaken: () => false });
  onTestFinished(() => apps.close());
  const triggers = new Triggers({ db, routines, secrets });
  let clock = at(0);
  const pollers = new Pollers({ db, routines, triggers, google: apps, github: () => { throw new Error('unexpected'); }, secrets, logger, ready: async () => {}, clock: () => clock });
  const { id, updatedAt: floor } = routines.create({ title: 'Mail', prompt: 'say it', schedule: { kind: 'event', source: { kind: 'gmail', account: '1001' }, filter: [], cooldownSeconds: 0, maxRunsPerHour: 60 } }, at(0));
  saveCursor(db, id, { floor, readAt: floor, historyId: '1000' } satisfies GmailCursor);
  return {
    pollers,
    routines,
    id,
    floor,
    async poll(minutes: number, seconds = 0) {
      clock = new Date(at(minutes).getTime() + seconds * 1000);
      pollers.tick();
      await pollers.settled();
    },
    state: () => pollers.state(id),
    cursor: () => savedCursor(db, id, GmailCursor),
    senders: () => triggers.events(id, 1_000).reverse().map(({ payload }) => (payload as { sender: string }).sender),
    seen: () => db.prepare('SELECT COUNT(*) FROM trigger_seen').pluck().get(),
  };
}

const EVERYTHING = MESSAGES.map((id) => `${id}@example.com`);
const LATE_SENDER = `${LATE}@example.com`;
const read = (id: string) => `messages/${id}`;
const LAST = MESSAGES.at(-1) ?? '';

/**
 * How often each route was asked, whatever the order. A poll may read its messages one after another or a few together,
 * so these tests count what was asked and never assume which independent read arrives first.
 */
function asked(gmail: FakeGmail): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const route of gmail.requests) counts[route] = (counts[route] ?? 0) + 1;
  return counts;
}

/** A poll in which every message was read once, and `again` was read `times` times. */
function everyReadOnce(again: string, times: number): Record<string, number> {
  return { history: 1, ...Object.fromEntries(MESSAGES.map((id) => [read(id), 1])), [read(again)]: times };
}

/** Reads that start beside a failing one may or may not have started, but none of them is ever asked twice. */
function othersAskedAtMostOnce(gmail: FakeGmail, target: string) {
  return Object.entries(asked(gmail)).every(([route, count]) => route === read(target) || count === 1);
}

describe('a Gmail read that loses its connection before Google answers', () => {
  it.for([
    ['is dropped', 'drop'],
    ['is reset', 'reset'],
    ['breaks off inside the headers', 'part-of-headers'],
  ] as const)('asks once more when the connection %s, and the poll takes each mail once, in order', async ([, fault], { expect }) => {
    const gmail = await FakeGmail.start();
    gmail.plan = (route, nth) => (route === read('m3') && nth === 1 ? fault : undefined);
    const rig = await makeRig(gmail);
    await rig.poll(1);
    expect(rig.state()).toEqual({ checkedAt: at(1).toISOString(), problem: null });
    expect(rig.senders()).toEqual(EVERYTHING);
    expect(rig.seen()).toBe(5);
    expect(rig.cursor()).toEqual({ floor: rig.floor, historyId: NEXT_HISTORY, readAt: at(1).toISOString() });
    expect(asked(gmail)).toEqual(everyReadOnce('m3', 2));
  });

  it('keeps the normal cadence after the retry: no read before a minute passes, then one read, and nothing twice', async ({ expect }) => {
    const gmail = await FakeGmail.start();
    gmail.plan = (route, nth) => (route === 'history' && nth === 1 ? 'drop' : undefined);
    const rig = await makeRig(gmail);
    await rig.poll(1);
    expect(gmail.count('history')).toBe(2);
    await rig.poll(1, 30);
    expect(gmail.count('history')).toBe(2);
    await rig.poll(2);
    expect(gmail.count('history')).toBe(3);
    expect(rig.senders()).toEqual(EVERYTHING);
    expect(rig.seen()).toBe(5);
  });

  it('asks once more at each step of a poll that starts over from the time, and only once at each', async ({ expect }) => {
    const gmail = await FakeGmail.start();
    gmail.plan = (route, nth) => (route === 'history' ? (nth === 1 ? 'reset' : 404) : route === 'profile' || route === 'messages' ? (nth === 1 ? 'drop' : undefined) : undefined);
    const rig = await makeRig(gmail);
    await rig.poll(1);
    // The steps before the messages are read one after another.
    expect(gmail.requests.slice(0, 6)).toEqual(['history', 'history', 'profile', 'profile', 'messages', 'messages']);
    expect(asked(gmail)).toEqual({ history: 2, profile: 2, messages: 2, ...Object.fromEntries(MESSAGES.map((id) => [read(id), 1])) });
    expect(rig.senders()).toEqual(EVERYTHING);
    expect(rig.state().problem).toBeNull();
  });

  it.for([
    ['the last message', LAST],
    ['a message in the middle', 'm3'],
  ] as const)('goes on to the poller backoff when the retry drops too (%s), with nothing taken and the cursor where it was', async ([, target], { expect }) => {
    const gmail = await FakeGmail.start();
    let persistent = true;
    gmail.plan = (route) => (route === read(target) && persistent ? 'drop' : undefined);
    const rig = await makeRig(gmail);
    const before = rig.cursor();
    await rig.poll(1);
    expect(gmail.count(read(target))).toBe(2);
    expect(gmail.count('history')).toBe(1);
    // Failing on the last message, every other read has been asked, once. Failing in the middle, reads beside it may not have started.
    if (target === LAST) expect(asked(gmail)).toEqual(everyReadOnce(target, 2));
    else expect(othersAskedAtMostOnce(gmail, target)).toBe(true);
    expect(rig.state()).toEqual({ checkedAt: null, problem: 'Orbit cannot reach Gmail (UND_ERR_SOCKET)' });
    expect(rig.senders()).toEqual([]);
    expect(rig.cursor()).toEqual(before);

    // The existing backoff holds: one minute after the first failure, nothing is asked.
    const askedSoFar = gmail.requests.length;
    await rig.poll(1, 59);
    expect(gmail.requests).toHaveLength(askedSoFar);

    persistent = false;
    await rig.poll(3);
    expect(rig.state()).toEqual({ checkedAt: at(3).toISOString(), problem: null });
    expect(rig.senders()).toEqual(EVERYTHING);
    expect(rig.seen()).toBe(5);
    expect(rig.cursor()).toEqual({ floor: rig.floor, historyId: NEXT_HISTORY, readAt: at(3).toISOString() });
  });

  it.for([
    ['the connection drops while the answer is coming', 'part-of-body'],
    ['the server refuses with 500', 500],
    ['the server is unavailable (503)', 503],
    ['the quota is used up (429)', 429],
    ['the account may not read it (403)', 403],
    ['the request is wrong (400)', 400],
    ['the answer is no JSON', 'not-json'],
    ['the answer has an unknown shape', 'wrong-shape'],
  ] as const)('does not ask again when %s', async ([, fault], { expect }) => {
    // The last message fails, so every other read has been asked by the time the poll gives up, one after another or a few together.
    const gmail = await FakeGmail.start();
    gmail.plan = (route) => (route === read(LAST) ? fault : undefined);
    const rig = await makeRig(gmail);
    const before = rig.cursor();
    await rig.poll(1);
    expect(asked(gmail)).toEqual(everyReadOnce(LAST, 1));
    expect(rig.state().problem).not.toBeNull();
    expect(rig.senders()).toEqual([]);
    expect(rig.cursor()).toEqual(before);
  });

  it.for(['part-of-body', 500] as const)('does not ask again when a message in the middle fails (%s), and asks no other read twice', async (fault, { expect }) => {
    const gmail = await FakeGmail.start();
    gmail.plan = (route) => (route === read('m3') ? fault : undefined);
    const rig = await makeRig(gmail);
    const before = rig.cursor();
    await rig.poll(1);
    expect(gmail.count(read('m3'))).toBe(1);
    expect(gmail.count('history')).toBe(1);
    expect(othersAskedAtMostOnce(gmail, 'm3')).toBe(true);
    expect(rig.state().problem).not.toBeNull();
    expect(rig.senders()).toEqual([]);
    expect(rig.cursor()).toEqual(before);
  });

  describe('when the trigger changes while the connection drops', () => {
    /** The user changes the trigger the moment the second message's read fails. The poll that started before the change is stale. */
    const changing = {
      pause: (rig: Awaited<ReturnType<typeof makeRig>>) => void rig.routines.update(rig.id, { paused: true }, new Date(at(1).getTime() + 20_000)),
      edit: (rig: Awaited<ReturnType<typeof makeRig>>) => void rig.routines.update(rig.id, { title: 'Mail, renamed' }, new Date(at(1).getTime() + 20_000)),
      remove: (rig: Awaited<ReturnType<typeof makeRig>>) => void rig.routines.remove(rig.id),
    };

    it.for([
      ['is paused', 'pause', 1],
      ['is paused, and the read would have dropped again', 'pause', 2],
      ['is edited', 'edit', 1],
      ['is removed', 'remove', 1],
    ] as const)('does not ask again for a stale poll when the trigger %s, and takes nothing from it', async ([, change, drops], { expect }) => {
      const gmail = await FakeGmail.start();
      gmail.plan = (route, nth) => (route === read('m2') && nth <= drops ? 'drop' : undefined);
      const rig = await makeRig(gmail);
      gmail.whenFaulting = () => {
        gmail.whenFaulting = () => {};
        changing[change](rig);
      };
      await rig.poll(1);
      // The dropped read is the only one of its kind, and nothing was asked twice. Reads beside it may have started before the change.
      expect(gmail.count(read('m2'))).toBe(1);
      expect(gmail.count('history')).toBe(1);
      expect(othersAskedAtMostOnce(gmail, 'm2')).toBe(true);
      expect(rig.senders()).toEqual([]);
      expect(rig.seen()).toBe(0);
      expect(rig.cursor()?.historyId ?? null).not.toBe(NEXT_HISTORY);

      if (change === 'pause') {
        const askedSoFar = gmail.requests.length;
        await rig.poll(1, 40);
        await rig.poll(2);
        expect(gmail.requests).toHaveLength(askedSoFar);
        expect(rig.cursor()).toBeNull();

        // After the resume the trigger starts from the resume, and takes the one message that came after it.
        gmail.lateMail = true;
        rig.routines.update(rig.id, { paused: false }, at(3));
        await rig.poll(4);
        expect(rig.senders()).toEqual([LATE_SENDER]);
        expect(rig.seen()).toBe(1);
        expect(rig.state()).toEqual({ checkedAt: at(4).toISOString(), problem: null });
        expect(rig.cursor()).toMatchObject({ historyId: NEXT_HISTORY });
      }
      if (change === 'edit') {
        // An edit starts the poll again at once, from the saved place, and takes each mail once.
        await rig.poll(2);
        expect(rig.senders()).toEqual(EVERYTHING);
        expect(rig.seen()).toBe(5);
        expect(rig.cursor()).toEqual({ floor: rig.floor, historyId: NEXT_HISTORY, readAt: at(2).toISOString() });
      }
      if (change === 'remove') {
        const askedSoFar = gmail.requests.length;
        await rig.poll(2);
        expect(gmail.requests).toHaveLength(askedSoFar);
      }
    });

    it('lets a poll that is still reading finish its reads when the trigger is paused and nothing fails, as before', async ({ expect }) => {
      const gmail = await FakeGmail.start();
      const rig = await makeRig(gmail);
      gmail.plan = (route) => {
        if (route === read('m2')) changing.pause(rig);
        return undefined;
      };
      await rig.poll(1);
      expect(asked(gmail)).toEqual(everyReadOnce('m2', 1));
      expect(rig.senders()).toEqual([]);
      expect(rig.cursor()?.historyId ?? null).not.toBe(NEXT_HISTORY);
    });

    it('still asks once more for a trigger that nobody changed', async ({ expect }) => {
      const gmail = await FakeGmail.start();
      gmail.plan = (route, nth) => (route === read('m2') && nth === 1 ? 'drop' : undefined);
      const rig = await makeRig(gmail);
      await rig.poll(1);
      expect(asked(gmail)).toEqual(everyReadOnce('m2', 2));
      expect(rig.senders()).toEqual(EVERYTHING);
    });
  });

  it('leaves a refused sign-in (401) to the sign-in code that already asks once more with a new token', async ({ expect }) => {
    const gmail = await FakeGmail.start();
    gmail.plan = (route) => (route === read('m3') ? 401 : undefined);
    const rig = await makeRig(gmail);
    await rig.poll(1);
    expect(gmail.count(read('m3'))).toBe(2);
    expect(othersAskedAtMostOnce(gmail, 'm3')).toBe(true);
    expect(rig.state().problem).toBe('Google answered 401: fake 401');
    expect(rig.senders()).toEqual([]);
  });

  it('does not ask again, or take anything, when the daemon stops while the connection drops', async ({ expect }) => {
    const gmail = await FakeGmail.start();
    const rig = await makeRig(gmail);
    gmail.plan = (route) => (route === read('m3') ? 'drop' : undefined);
    gmail.whenFaulting = () => void rig.pollers.close();
    const before = rig.cursor();
    await rig.poll(1);
    expect(gmail.count(read('m3'))).toBe(1);
    expect(othersAskedAtMostOnce(gmail, 'm3')).toBe(true);
    expect(rig.senders()).toEqual([]);
    expect(rig.cursor()).toEqual(before);
    expect(rig.state()).toEqual({ checkedAt: null, problem: null });
  });
});

describe('askAgainAfterReset', () => {
  /** Asks a real loopback server and counts what it saw. `fetch` fails here as it does for the daemon. */
  async function against(behave: (socket: IncomingMessage['socket'], response: ServerResponse) => void) {
    let seen = 0;
    const server = createServer((request, response) => {
      seen += 1;
      request.resume();
      behave(request.socket, response);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => closed(server));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/x`;
    return { url, seen: () => seen };
  }

  const dropping = () => against((socket) => void socket.destroy());
  const wanted = () => true;

  it('does not ask again for a request that changes something, because the first try may have arrived and a second would do it twice', async ({ expect }) => {
    const { url, seen } = await dropping();
    const google: Google = async () => (await fetch(url, { method: 'POST' })).json();
    await expect(askAgainAfterReset(google, new AbortController().signal, wanted)({ api: 'gmail', path: '/x', method: 'POST' })).rejects.toThrow('fetch failed');
    expect(seen()).toBe(1);
  });

  it('does not ask again after the signal has stopped, even though the drop looks like any other', async ({ expect }) => {
    const stop = new AbortController();
    const { url, seen } = await against((socket) => {
      stop.abort(new Error('the daemon is stopping'));
      socket.destroy();
    });
    const google: Google = async () => (await fetch(url)).json();
    await expect(askAgainAfterReset(google, stop.signal, wanted)({ api: 'gmail', path: '/x' })).rejects.toThrow('fetch failed');
    expect(seen()).toBe(1);
  });

  it('does not ask again after an abort', async ({ expect }) => {
    const { url, seen } = await against(() => {});
    const stop = new AbortController();
    const google: Google = async () => (await fetch(url, { signal: stop.signal })).json();
    const pending = askAgainAfterReset(google, stop.signal, wanted)({ api: 'gmail', path: '/x' });
    stop.abort(new Error('the daemon is stopping'));
    await expect(pending).rejects.toThrow('the daemon is stopping');
    expect(seen()).toBeLessThanOrEqual(1);
  });

  it('does not ask again when the connection drops after the headers came, because Google had already answered', async ({ expect }) => {
    const { url, seen } = await against((socket, response) => {
      response.writeHead(200, { 'content-length': '100' });
      response.write('{"id":');
      setTimeout(() => socket.destroy(), 10);
    });
    const google: Google = async () => (await fetch(url)).json();
    await expect(askAgainAfterReset(google, new AbortController().signal, wanted)({ api: 'gmail', path: '/x' })).rejects.toMatchObject({ message: 'terminated', cause: { code: 'UND_ERR_SOCKET' } });
    expect(seen()).toBe(1);
  });

  it('does not ask again after a time limit', async ({ expect }) => {
    const { url, seen } = await against(() => {});
    const google: Google = async () => (await fetch(url, { signal: AbortSignal.timeout(50) })).json();
    await expect(askAgainAfterReset(google, new AbortController().signal, wanted)({ api: 'gmail', path: '/x' })).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(seen()).toBe(1);
  });

  it('does not ask again when nobody listens at the address', async ({ expect }) => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/x`;
    await closed(server);
    let calls = 0;
    const google: Google = async () => {
      calls += 1;
      return (await fetch(url)).json();
    };
    await expect(askAgainAfterReset(google, new AbortController().signal, wanted)({ api: 'gmail', path: '/x' })).rejects.toMatchObject({ cause: { code: 'ECONNREFUSED' } });
    expect(calls).toBe(1);
  });

  it('does not ask again when nobody wants the read any more, and gives the first error to the caller', async ({ expect }) => {
    const { url, seen } = await dropping();
    const google: Google = async () => (await fetch(url)).json();
    await expect(askAgainAfterReset(google, new AbortController().signal, () => false)({ api: 'gmail', path: '/x' })).rejects.toMatchObject({ message: 'fetch failed', cause: { code: 'UND_ERR_SOCKET' } });
    expect(seen()).toBe(1);
  });

  it('asks whether the read is still wanted only when a drop is about to cost a second try', async ({ expect }) => {
    const asking = vi.fn(() => true);
    const answers: Google = async () => ({ ok: true });
    await askAgainAfterReset(answers, new AbortController().signal, asking)({ api: 'gmail', path: '/x' });
    const refuses: Google = async () => {
      throw Object.assign(new Error('refused'), { status: 500 });
    };
    await expect(askAgainAfterReset(refuses, new AbortController().signal, asking)({ api: 'gmail', path: '/x' })).rejects.toThrow('refused');
    expect(asking).not.toHaveBeenCalled();
    const { url } = await dropping();
    await expect(askAgainAfterReset(async () => (await fetch(url)).json(), new AbortController().signal, asking)({ api: 'gmail', path: '/x' })).rejects.toThrow('fetch failed');
    expect(asking).toHaveBeenCalledTimes(1);
  });

  it('asks twice at most, and gives the second error to the caller', async ({ expect }) => {
    const { url, seen } = await dropping();
    const google: Google = async () => (await fetch(url)).json();
    await expect(askAgainAfterReset(google, new AbortController().signal, wanted)({ api: 'gmail', path: '/x' })).rejects.toMatchObject({ message: 'fetch failed', cause: { code: 'UND_ERR_SOCKET' } });
    expect(seen()).toBe(2);
  });
});
