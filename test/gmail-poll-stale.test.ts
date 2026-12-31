import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, onTestFinished, vi } from 'vitest';
import { GoogleApps } from '../src/google/apps.js';
import { GoogleOAuth } from '../src/google/oauth.js';
import { scopesOf } from '../src/google/services.js';
import { Secrets } from '../src/secrets.js';
import { saveCursor, savedCursor } from '../src/triggers/cursors.js';
import { GmailCursor } from '../src/triggers/gmail.js';
import { Pollers } from '../src/triggers/pollers.js';
import { Triggers } from '../src/triggers/triggers.js';
import { makeClockRig } from './clock-rig.js';

const at = (minutes: number) => new Date(Date.UTC(2030, 0, 1, 10, minutes));
const NEXT_HISTORY = '1100';
const START_HISTORY = '1000';
const CALENDAR_RENEWALS = 2;
const SMALL = ['m1', 'm2', 'm3', 'm4', 'm5'];

const closed = (server: Server) =>
  new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });

type Fault = 'drop' | 'reset' | 'part-of-body' | number;

/** Gmail, Calendar and the token endpoint on loopback. It counts routes and never keeps a header. */
class FakeGoogle {
  readonly requests: string[] = [];
  readonly #server: Server;
  readonly #counts = new Map<string, number>();
  mailbox = SMALL;
  tokens = 0;
  /** Answers 401 to the nth request of a route, and 200 to the others. */
  unauthorized: (route: string, nth: number) => boolean = () => false;
  duringRead: (route: string, nth: number) => void | Promise<void> = () => {};
  onToken: (nth: number) => void | Promise<void> = () => {};
  grantEnded = false;
  expiresIn = 3600;
  calendarRejectsOnce = false;
  /** Breaks the nth request of a route: a dropped or reset connection, a body cut short, or an HTTP status. */
  fault: (route: string, nth: number) => Fault | undefined = () => undefined;

  private constructor(server: Server) {
    this.#server = server;
    server.on('request', (request, response) => void this.#answer(request, response));
  }

  static async start(): Promise<FakeGoogle> {
    const server = createServer();
    const google = new FakeGoogle(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => closed(server));
    return google;
  }

  get origin(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  /** Requests for mail, not for Calendar. */
  get gmailReads(): number {
    return this.requests.filter((route) => route !== 'calendar').length;
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    request.resume();
    const url = new URL(request.url ?? '/', this.origin);
    const send = (body: unknown, status = 200) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (url.pathname === '/token') {
      this.tokens += 1;
      await this.onToken(this.tokens);
      return this.grantEnded ? send({ error: 'invalid_grant' }, 400) : send({ access_token: `synthetic-access-${this.tokens}`, expires_in: this.expiresIn });
    }
    const route = url.pathname.slice('/users/me/'.length);
    this.requests.push(route);
    const nth = (this.#counts.get(route) ?? 0) + 1;
    this.#counts.set(route, nth);
    const rejected = this.unauthorized(route, nth) || (route === 'calendar' && this.calendarRejectsOnce && nth === 1);
    await this.duringRead(route, nth);
    const fault = this.fault(route, nth);
    if (fault === 'drop') return void request.socket.destroy();
    if (fault === 'reset') return void request.socket.resetAndDestroy();
    if (fault === 'part-of-body') {
      response.writeHead(200, { 'content-type': 'application/json', 'content-length': '500' });
      response.write('{"id":');
      return void setTimeout(() => request.socket.destroy(), 10);
    }
    if (typeof fault === 'number') return send({ error: { message: 'fake failure' } }, fault);
    if (rejected) return send({ error: { message: 'fake 401' } }, 401);
    if (route === 'calendar') return send({ items: [] });
    if (route === 'history') return send({ historyId: NEXT_HISTORY, history: this.mailbox.map((id, index) => ({ id: String(1001 + index), messagesAdded: [{ message: { id } }] })) });
    const index = this.mailbox.indexOf(route.slice('messages/'.length));
    if (index < 0) return send({ error: { message: 'not found' } }, 404);
    const id = this.mailbox[index] ?? '';
    send({ id, threadId: `t-${id}`, internalDate: String(at(1).getTime() + index), snippet: `snippet ${id}`, labelIds: ['INBOX'], payload: { headers: [{ name: 'From', value: `${id}@example.test` }, { name: 'Subject', value: `Subject ${id}` }] } });
  }
}

/** The real path of a Gmail trigger: Pollers, GoogleApps, GoogleAccounts, fetch and a database. Only Google is on loopback. */
async function makeRig(google: Pick<FakeGoogle, 'origin'>, { ended = null }: { ended?: 'missing' | null } = {}) {
  const rig = makeClockRig();
  const { db, routines, secrets } = rig;
  const home = mkdtempSync(join(tmpdir(), 'skydocked-stale-gmail-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const account = { id: '1001', email: 'demo@example.test', services: ['gmail', 'calendar'], refreshedAt: Date.now(), ended };
  const saveAccounts = () => writeFileSync(join(home, 'google-accounts.json'), JSON.stringify({ accounts: [account] }));
  saveAccounts();
  const logger = { info: () => {}, error: () => {} };
  const urls = { authorize: google.origin, calendar: google.origin, gmail: google.origin, token: `${google.origin}/token` } as unknown as ConstructorParameters<typeof GoogleApps>[0]['urls'];
  const apps = new GoogleApps({ config: { home } as never, mcp: { replace: () => {}, remove: () => {} } as never, secrets: new Secrets({}), log: logger, client: { id: 'synthetic', secret: 'synthetic' }, urls, openVault: async () => ({ get: async () => 'synthetic-refresh', set: async () => {}, delete: async () => {} }) as never, isTaken: () => false });
  onTestFinished(() => apps.close());
  const triggers = new Triggers({ db, routines, secrets });
  let clock = at(0);
  const open = () => new Pollers({ db, routines, triggers, google: apps, github: () => { throw new Error('unexpected'); }, secrets, logger, ready: async () => {}, clock: () => clock });
  let pollers = open();
  const { id, updatedAt: floor } = routines.create({ title: 'Mail', prompt: 'say it', schedule: { kind: 'event', source: { kind: 'gmail', account: '1001' }, filter: [], cooldownSeconds: 0, maxRunsPerHour: 60 } }, at(0));
  saveCursor(db, id, { floor, readAt: floor, historyId: START_HISTORY } satisfies GmailCursor);
  const calendar = async () => (await apps.signedIn('calendar', '1001', new AbortController().signal))({ api: 'calendar', path: '/users/me/calendar' });
  return {
    apps, routines, triggers, id, calendar,
    /** Signs in again, as the person does after Remove or a Google error. */
    async signInAgain() {
      const mock = vi.spyOn(GoogleOAuth.prototype, 'exchange').mockResolvedValueOnce({ id: '1001', email: 'demo@example.test', accessToken: 'synthetic-new-access', expiresAt: Date.now() + 3_600_000, refreshToken: 'synthetic-new-refresh', scopes: scopesOf(['gmail', 'calendar']), idToken: undefined });
      try {
        const view = apps.startLogin({ service: 'gmail' });
        await apps.finishLogin(new URLSearchParams({ code: 'synthetic', state: new URL(view.login?.url ?? '').searchParams.get('state') ?? '' }));
      } finally {
        mock.mockRestore();
      }
    },
    /** Removes Gmail from the account and keeps Calendar, as Settings > Connectors does. */
    uninstall: () => apps.uninstall('gmail'),
    disconnect: () => apps.remove('gmail', '1001'),
    /** A restarted daemon has a new Pollers over the same database. */
    restart: () => void (pollers = open()),
    close: () => pollers.close(),
    async poll(minutes: number) {
      clock = at(minutes);
      pollers.tick();
      await pollers.settled();
    },
    problem: () => pollers.state(id).problem,
    state: () => pollers.state(id),
    google: (signal = new AbortController().signal) => apps.watchedRequestsFor('gmail', '1001', signal, () => true).google,
    cursor: () => savedCursor(db, id, GmailCursor)?.historyId ?? null,
    saved: () => db.prepare<[string], number>('SELECT COUNT(*) FROM trigger_seen WHERE routine_id = ?').pluck().get(id) ?? 0,
    senders: () => triggers.events(id, 1_000).reverse().map(({ payload }) => (payload as { sender: string }).sender),
  };
}
type Rig = Awaited<ReturnType<typeof makeRig>>;

const CHANGES = ['disconnect', 'uninstall', 'reconnect', 'ended', 'pause', 'edit', 'remove', 'shutdown'] as const;
type Change = (typeof CHANGES)[number];
/** When it happens. Main has no reset retry, so a read in flight and a 401 are the faults. */
const PHASES = ['read', 'retry', 'renewal', 'later', 'last', 'ingest'] as const;

const route = (id: string) => `messages/${id}`;
const ALL = SMALL.map((id) => `${id}@example.test`);

/** Records what a scenario saw. A reviewer sets GMAIL_STALE_LOG to keep the counts; the assertions do not read it. */
function record(entry: Record<string, unknown>): void {
  const file = process.env.GMAIL_STALE_LOG;
  if (file) appendFileSync(file, `${JSON.stringify(entry)}\n`);
}

function applier(rig: Rig, google: FakeGoogle, change: Change): () => Promise<unknown> {
  return async () => {
    if (change === 'disconnect') return rig.disconnect();
    if (change === 'uninstall') return rig.uninstall();
    if (change === 'reconnect') return rig.disconnect().then(() => rig.signInAgain());
    if (change === 'ended') {
      google.grantEnded = true;
      google.calendarRejectsOnce = true;
      return rig.calendar().catch(() => {});
    }
    if (change === 'pause') return rig.routines.update(rig.id, { paused: true }, at(2));
    if (change === 'edit') return rig.routines.update(rig.id, { title: 'edited' }, at(2));
    if (change === 'remove') return rig.routines.remove(rig.id);
    return rig.close();
  };
}

async function recover(rig: Rig, google: FakeGoogle, change: Change): Promise<void> {
  google.grantEnded = false;
  if (change === 'disconnect' || change === 'uninstall' || change === 'ended') await rig.signInAgain();
  if (change === 'pause') rig.routines.update(rig.id, { paused: false }, at(3));
  if (change === 'shutdown') rig.restart();
  await rig.poll(change === 'pause' ? 3 : 2);
}

describe('a Gmail poll whose connection or routine changed', () => {
  it.for(CHANGES.flatMap((change) => PHASES.map((phase) => [change, phase] as const)))('%s during %s stops the old poll', async ([change, phase], { expect }) => {
    const google = await FakeGoogle.start();
    const rig = await makeRig(google);
    const apply = applier(rig, google, change);
    const unauthorizedFirst = phase === 'retry' || phase === 'renewal' || phase === 'later';
    google.unauthorized = (name, nth) => unauthorizedFirst && name === route('m2') && nth === 1;
    // The change finishes inside the server for a read in flight. At the token endpoint and after an event, the poll is waiting on the change, so nothing may wait for it there.
    let changed: Promise<unknown> | undefined;
    let before = { reads: -1, tokens: -1, saved: -1, cursor: null as string | null };
    const happen = (): Promise<unknown> => {
      changed ??= apply().then(() => void (before = { reads: google.gmailReads, tokens: google.tokens, saved: rig.saved(), cursor: rig.cursor() }));
      return changed;
    };
    const moment = { read: [route('m2'), 1], retry: [route('m2'), 2], later: [route('m4'), 1], last: [route('m5'), 1] } as const;
    google.duringRead = async (name, nth) => {
      const [where, when] = phase in moment ? moment[phase as keyof typeof moment] : [];
      if (where !== name || when !== nth) return;
      if (change === 'shutdown') void happen();
      else await happen();
    };
    if (phase === 'renewal') google.onToken = async (nth) => void (nth === 2 && (await Promise.race([happen(), new Promise((resolve) => setTimeout(resolve, 50))])));
    if (phase === 'ingest') {
      const ingest = rig.triggers.ingest.bind(rig.triggers);
      const spy = vi.spyOn(rig.triggers, 'ingest').mockImplementation((...args) => {
        const result = ingest(...args);
        if (rig.saved() === 2) void happen();
        return result;
      });
      onTestFinished(() => spy.mockRestore());
    }
    await rig.poll(1);
    await changed;
    const outcome = { readsAfter: google.gmailReads - before.reads, tokensAfter: google.tokens - before.tokens, savedAfter: Math.max(0, rig.saved() - before.saved), cursorMoved: rig.cursor() !== before.cursor };
    await recover(rig, google, change);
    record({ change, phase, ...outcome, atChange: before, problem: rig.problem(), recovered: { saved: rig.saved(), cursor: rig.cursor(), senders: rig.senders(), reads: google.gmailReads - before.reads - outcome.readsAfter } });
    expect(before.reads, 'the change happened').toBeGreaterThan(0);
    expect(outcome).toEqual({ readsAfter: 0, tokensAfter: 0, savedAfter: 0, cursorMoved: false });
    // A new poll on a valid connection delivers what is left once. Pausing starts a routine anew from the time it resumes, and a removed routine has nothing to deliver.
    if (change === 'pause' || change === 'remove') return;
    expect(rig.senders()).toEqual(ALL);
    expect(rig.saved()).toBe(SMALL.length);
    expect(rig.cursor()).toBe(NEXT_HISTORY);
  });

  it('keeps Calendar connected when Gmail is disconnected and signed in again', async ({ expect }) => {
    const google = await FakeGoogle.start();
    const rig = await makeRig(google);
    await rig.disconnect();
    expect(await rig.calendar()).toEqual({ items: [] });
    await rig.signInAgain();
    expect(await rig.calendar()).toEqual({ items: [] });
    expect(google.requests).toEqual(['calendar', 'calendar']);
  });

  it.for([1, 2])('recovers on minute %i when a grant that was missing is back before the poll', async (minute, { expect }) => {
    const google = await FakeGoogle.start();
    const rig = await makeRig(google, { ended: 'missing' });
    await rig.poll(minute);
    expect({ tokens: google.tokens, senders: rig.senders(), cursor: rig.cursor(), problem: rig.problem() }).toEqual({ tokens: 1, senders: ALL, cursor: NEXT_HISTORY, problem: null });
  });

  it.for([1, 2])('shows a problem on minute %i when Google rejects the grant for an unchanged routine', async (minute, { expect }) => {
    const google = await FakeGoogle.start();
    google.grantEnded = true;
    const rig = await makeRig(google);
    await rig.poll(minute);
    expect(rig.problem()).toMatch(/Reconnect/);
    expect({ saved: rig.saved(), cursor: rig.cursor(), reads: google.gmailReads }).toEqual({ saved: 0, cursor: START_HISTORY, reads: 0 });
  });

  it('shows a problem when the grant ends during a read of an unchanged routine', async ({ expect }) => {
    const google = await FakeGoogle.start();
    const rig = await makeRig(google);
    google.unauthorized = (name, nth) => name === route('m2') && nth === 1;
    const order: string[] = [];
    google.onToken = (nth) => {
      order.push('token');
      google.grantEnded = nth === 2;
    };
    google.duringRead = (name) => void order.push(name);
    await rig.poll(1);
    expect(order).toEqual(['token', 'history', route('m1'), route('m2'), 'token']);
    expect(google.tokens).toBe(2);
    expect(rig.saved()).toBe(0);
    expect(rig.senders()).toEqual([]);
    expect(rig.problem()).toMatch(/Reconnect/);
    expect(rig.cursor()).toBe(START_HISTORY);
  });

  it('gives an unchanged routine every event in order and moves the cursor', async ({ expect }) => {
    const google = await FakeGoogle.start();
    const rig = await makeRig(google);
    await rig.poll(1);
    expect(rig.senders()).toEqual(ALL);
    expect(rig.cursor()).toBe(NEXT_HISTORY);
    expect(google.requests).toEqual(['history', ...SMALL.map(route)]);
    expect(google.tokens).toBe(1);
  });
});

/** A read renews access at most once, whether the cached token ran short or the server refused it. The first token of a daemon is an acquisition, counted apart. */
describe('the access renewals of a Gmail read', () => {
  const THRESHOLD_S = 5 * 60;

  async function ready(expiresIn = 3600) {
    const google = await FakeGoogle.start();
    google.expiresIn = expiresIn;
    const wall = Date.now();
    let skew = 0;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => wall + skew);
    onTestFinished(() => spy.mockRestore());
    const rig = await makeRig(google);
    await rig.poll(1);
    const first = { tokens: google.tokens, history: google.requests.filter((name) => name === 'history').length };
    return { google, rig, first, tick: (seconds: number) => void (skew += seconds * 1000) };
  }
  const historyReads = (google: FakeGoogle) => google.requests.filter((name) => name === 'history').length;

  it.for([-1, 0, 1])('shares one renewal across a history read and a 401 at threshold %i seconds', async (offset, { expect }) => {
    const { google, rig, first, tick } = await ready();
    tick(3600 - THRESHOLD_S + offset);
    google.unauthorized = (name, nth) => name === 'history' && nth === 2;
    await rig.poll(2);
    expect(google.tokens - first.tokens).toBe(1);
    expect(historyReads(google) - first.history).toBe(offset < 0 ? 2 : 1);
    expect(rig.problem() === null).toBe(offset < 0);
    await rig.poll(4);
    expect(rig.problem()).toBeNull();
    expect(rig.senders()).toEqual(ALL);
  });

  it('counts the first token as an acquisition and a 401 on a cached token as one renewal', async ({ expect }) => {
    const { google, rig, first } = await ready();
    expect(first.tokens).toBe(1);
    google.unauthorized = (name, nth) => name === 'history' && nth === 2;
    await rig.poll(2);
    expect(google.tokens - first.tokens).toBe(1);
    expect(rig.problem()).toBeNull();
  });

  it('gives a repeated 401 to the normal error path after one renewal', async ({ expect }) => {
    const { google, rig, first } = await ready();
    google.unauthorized = (name) => name === 'history';
    await rig.poll(2);
    expect(google.tokens - first.tokens).toBe(1);
    expect(historyReads(google) - first.history).toBe(2);
    expect(rig.problem()).not.toBeNull();
    expect(rig.cursor()).toBe(NEXT_HISTORY);
    google.unauthorized = () => false;
    await rig.poll(4);
    // The next read has its own allowance, and nothing was left over from the refused one.
    expect(google.tokens - first.tokens).toBe(1);
    expect(rig.senders()).toEqual(ALL);
  });

  it('renews once, not twice, when the cached token reaches the threshold and the server refuses it', async ({ expect }) => {
    const { google, rig, first, tick } = await ready();
    tick(3600 - THRESHOLD_S + 1);
    google.unauthorized = (name, nth) => name === 'history' && nth === 2;
    await rig.poll(2);
    expect(google.tokens - first.tokens).toBe(1);
    expect(rig.problem()).not.toBeNull();
    await rig.poll(4);
    expect(google.tokens - first.tokens).toBe(1);
    expect(rig.senders()).toEqual(ALL);
  });

  it('renews each read once when a token lives less than the threshold, and never twice for a 401', async ({ expect }) => {
    const { google, rig, first } = await ready(THRESHOLD_S - 1);
    google.unauthorized = (name, nth) => name === route('m2') && nth === 2;
    await rig.poll(2);
    // The history read and m1 and m2 each renewed once. The 401 on m2 got no second renewal.
    expect(google.tokens - first.tokens).toBe(3);
    expect(rig.problem()).not.toBeNull();
    google.unauthorized = () => false;
    await rig.poll(4);
    expect(google.tokens - first.tokens).toBe(3 + 6);
    expect(rig.senders()).toEqual(ALL);
  });

  it('makes no renewal for a routine that was paused while the server refused the read', async ({ expect }) => {
    const { google, rig, first, tick } = await ready();
    tick(3600 - THRESHOLD_S + 1);
    google.unauthorized = (name, nth) => name === 'history' && nth === 2;
    google.duringRead = (name, nth) => void (name === 'history' && nth === 2 && rig.routines.update(rig.id, { paused: true }, at(2)));
    await rig.poll(2);
    expect(google.tokens - first.tokens).toBe(1);
    expect(google.gmailReads).toBe(1 + SMALL.length + 1);
  });

  it('keeps the renewals of a tool call as they were', async ({ expect }) => {
    const { google, rig, first, tick } = await ready();
    tick(3600 - THRESHOLD_S + 1);
    google.calendarRejectsOnce = true;
    await rig.calendar();
    expect(google.tokens - first.tokens).toBe(CALENDAR_RENEWALS);
  });
});

/** A read that loses its connection is made again once, so the poll finishes before the next one is due. */
describe('a Gmail read whose connection drops', () => {
  const THRESHOLD_S = 5 * 60;
  const MANY = Array.from({ length: 50 }, (_, index) => `m${String(index + 1).padStart(2, '0')}`);
  const EVERY = MANY.map((id) => `${id}@example.test`);
  const TWENTY_FIFTH = route('m25');
  const times = (google: FakeGoogle, name: string) => google.requests.filter((each) => each === name).length;

  async function start(mailbox = MANY) {
    const google = await FakeGoogle.start();
    google.mailbox = mailbox;
    return { google, rig: await makeRig(google) };
  }

  it.for(['drop', 'reset'] as const)('recovers all 50 messages once and in order after a %s of the 25th read', async (kind, { expect }) => {
    const { google, rig } = await start();
    google.fault = (name, nth) => (name === TWENTY_FIFTH && nth === 1 ? kind : undefined);
    await rig.poll(1);
    expect(rig.senders()).toEqual(EVERY);
    expect(rig.saved()).toBe(50);
    expect(rig.cursor()).toBe(NEXT_HISTORY);
    expect(rig.problem()).toBeNull();
    expect(google.requests).toEqual(['history', ...MANY.slice(0, 25).map(route), TWENTY_FIFTH, ...MANY.slice(25).map(route)]);
    expect(google.tokens).toBe(1);
  });

  it('retries each read once, so two separate drops in one poll both recover', async ({ expect }) => {
    const { google, rig } = await start();
    google.fault = (name, nth) => ((name === route('m10') || name === route('m40')) && nth === 1 ? 'drop' : undefined);
    await rig.poll(1);
    expect(rig.senders()).toEqual(EVERY);
    expect(google.gmailReads).toBe(1 + 50 + 2);
  });

  it('gives a second drop of the same read the normal backoff and makes no third request', async ({ expect }) => {
    const { google, rig } = await start();
    google.fault = (name) => (name === TWENTY_FIFTH ? 'drop' : undefined);
    await rig.poll(1);
    expect(times(google, TWENTY_FIFTH)).toBe(2);
    expect(google.gmailReads).toBe(1 + 25 + 1);
    expect(rig.problem()).not.toBeNull();
    expect(rig.cursor()).toBe(START_HISTORY);
    expect(rig.saved()).toBe(0);
    // The wait is the one Pollers always had: a minute after the first failure and two after the second.
    const sent = google.gmailReads;
    await rig.poll(1);
    expect(google.gmailReads).toBe(sent);
    await rig.poll(2);
    expect(google.gmailReads).toBe(sent + 27);
    await rig.poll(3);
    expect(google.gmailReads).toBe(sent + 27);
    google.fault = () => undefined;
    await rig.poll(4);
    expect(rig.senders()).toEqual(EVERY);
    expect(rig.saved()).toBe(50);
    expect(rig.cursor()).toBe(NEXT_HISTORY);
  });

  it.for([500, 429, 404, 401] as const)('does not repeat a read that Google answered with %i', async (status, { expect }) => {
    const { google, rig } = await start();
    google.fault = (name, nth) => (name === TWENTY_FIFTH && nth === 1 ? status : undefined);
    await rig.poll(1);
    // A 401 gets its one renewal, as before. A 404 is skipped as before. The others are the normal error.
    expect(times(google, TWENTY_FIFTH)).toBe(status === 401 ? 2 : 1);
    expect(rig.senders()).toHaveLength(status === 500 || status === 429 ? 0 : status === 404 ? 49 : 50);
    expect(rig.problem() === null).toBe(status === 404 || status === 401);
  });

  it('does not repeat a body that was cut short, and repeats a drop before it only once', async ({ expect }) => {
    const { google, rig } = await start();
    google.fault = (name, nth) => (name === TWENTY_FIFTH && nth === 1 ? 'part-of-body' : undefined);
    await rig.poll(1);
    expect(times(google, TWENTY_FIFTH)).toBe(1);
    expect(rig.problem()).not.toBeNull();
    google.fault = (name, nth) => (name === TWENTY_FIFTH ? (nth === 2 ? 'drop' : nth === 3 ? 'part-of-body' : undefined) : undefined);
    await rig.poll(2);
    expect(times(google, TWENTY_FIFTH)).toBe(1 + 2);
    expect(rig.problem()).not.toBeNull();
    expect(rig.cursor()).toBe(START_HISTORY);
  });

  it('waits for a slow answer and makes one request, and retries one drop after a slow start', async ({ expect }) => {
    const { google, rig } = await start(SMALL);
    google.duringRead = (name, nth) => (name === route('m2') ? new Promise((resolve) => setTimeout(resolve, nth === 1 ? 300 : 0)) : undefined);
    await rig.poll(1);
    expect(google.gmailReads).toBe(1 + SMALL.length);
    expect(rig.senders()).toEqual(ALL);
    google.fault = (name, nth) => (name === route('m3') && nth === 2 ? 'drop' : undefined);
    await rig.poll(2);
    expect(times(google, route('m3'))).toBe(3);
  });

  /** The old poll must not ask again once what it was reading for has ended or changed. */
  it.for(CHANGES)('makes no second request when %s happens during the drop', async (change, { expect }) => {
    const { google, rig } = await start();
    const apply = applier(rig, google, change);
    google.fault = (name, nth) => (name === TWENTY_FIFTH && nth === 1 ? 'drop' : undefined);
    google.duringRead = async (name, nth) => {
      if (name !== TWENTY_FIFTH || nth !== 1) return;
      if (change === 'shutdown') void apply();
      else await apply();
    };
    await rig.poll(1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(times(google, TWENTY_FIFTH)).toBe(1);
    expect(google.gmailReads).toBe(1 + 25);
    if (change !== 'remove' && change !== 'pause') expect(rig.cursor()).toBe(START_HISTORY);
  });

  it.for(['ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT', 'ENOTFOUND', 'EAI_AGAIN', 'CERT_HAS_EXPIRED', 'ETIMEDOUT'])('does not repeat a read that failed with %s', async (code, { expect }) => {
    const { google, rig } = await start(SMALL);
    const real = globalThis.fetch;
    let historyTries = 0;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      if (!String(input).includes('/history')) return real(input, init);
      historyTries += 1;
      return Promise.reject(new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) }));
    });
    onTestFinished(() => spy.mockRestore());
    await rig.poll(1);
    expect(historyTries).toBe(1);
    expect(google.gmailReads).toBe(0);
    expect(rig.problem()).not.toBeNull();
  });

  it('keeps a write out of the retry path and still retries a read through the same connection', async ({ expect }) => {
    const { google, rig } = await start(SMALL);
    const ask = rig.google();
    google.fault = (name, nth) => ((name === 'drafts' || name === 'history') && nth === 1 ? 'drop' : undefined);
    await expect(ask({ api: 'gmail', path: '/users/me/drafts', method: 'POST', body: {} })).rejects.toThrow();
    expect(times(google, 'drafts')).toBe(1);
    await expect(ask({ api: 'gmail', path: '/users/me/history' })).resolves.toBeDefined();
    expect(times(google, 'history')).toBe(2);
  });

  it('leaves a tool call to fail on a drop as it did', async ({ expect }) => {
    const { google, rig } = await start(SMALL);
    google.fault = (name, nth) => (name === 'calendar' && nth === 1 ? 'drop' : undefined);
    await expect(rig.calendar()).rejects.toThrow();
    expect(times(google, 'calendar')).toBe(1);
  });

  describe('keeps the one renewal of a read across both attempts', () => {
    async function ready() {
      const google = await FakeGoogle.start();
      const wall = Date.now();
      let skew = 0;
      const spy = vi.spyOn(Date, 'now').mockImplementation(() => wall + skew);
      onTestFinished(() => spy.mockRestore());
      const rig = await makeRig(google);
      await rig.poll(1);
      const first = google.tokens;
      return { google, rig, first, tick: (seconds: number) => void (skew += seconds * 1000) };
    }
    const historyAfter = (google: FakeGoogle) => times(google, 'history') - 1;

    it('renews at the threshold, drops, and repeats with the renewed token', async ({ expect }) => {
      const { google, rig, first, tick } = await ready();
      tick(3600 - THRESHOLD_S + 1);
      google.fault = (name, nth) => (name === 'history' && nth === 2 ? 'drop' : undefined);
      await rig.poll(2);
      expect(google.tokens - first).toBe(1);
      expect(historyAfter(google)).toBe(2);
      expect(rig.problem()).toBeNull();
      expect(rig.senders()).toEqual(ALL);
    });

    it('gives a 401 after a threshold renewal and a drop to the error path with no second renewal', async ({ expect }) => {
      const { google, rig, first, tick } = await ready();
      tick(3600 - THRESHOLD_S + 1);
      google.fault = (name, nth) => (name === 'history' && nth === 2 ? 'drop' : name === 'history' && nth === 3 ? 401 : undefined);
      await rig.poll(2);
      expect(google.tokens - first).toBe(1);
      expect(historyAfter(google)).toBe(2);
      expect(rig.problem()).not.toBeNull();
    });

    it('renews for a 401, drops on the renewed request, and repeats it without another renewal', async ({ expect }) => {
      const { google, rig, first } = await ready();
      google.fault = (name, nth) => (name === 'history' && nth === 2 ? 401 : name === 'history' && nth === 3 ? 'drop' : undefined);
      await rig.poll(2);
      expect(google.tokens - first).toBe(1);
      expect(historyAfter(google)).toBe(3);
      expect(rig.senders()).toEqual(ALL);
    });

    it('does not renew again when the repeated request is refused after a renewal', async ({ expect }) => {
      const { google, rig, first } = await ready();
      google.fault = (name, nth) => (name === 'history' && nth === 2 ? 401 : name === 'history' && nth === 3 ? 'drop' : name === 'history' && nth === 4 ? 401 : undefined);
      await rig.poll(2);
      expect(google.tokens - first).toBe(1);
      expect(historyAfter(google)).toBe(3);
      expect(rig.problem()).not.toBeNull();
    });
  });
});

it('allows one socket retry only for Gmail poll reads, even after token renewal', async ({ expect }) => {
  const rig = await makeRig({ origin: 'https://gmail.example' });
  const ask = rig.google();
  let tokens = 0;
  const fetch = vi.spyOn(globalThis, 'fetch');
  onTestFinished(() => fetch.mockRestore());
  for (const code of ['ECONNRESET', 'UND_ERR_SOCKET', 'ENOTFOUND', 'ETIMEDOUT']) {
    for (const method of ['GET', 'POST'] as const) {
      for (const renew of [false, true]) {
        const before = tokens;
        let attempts = 0;
        fetch.mockImplementation(async url => {
          if (String(url).endsWith('/token')) return Response.json({ access_token: 'test-access-' + ++tokens, expires_in: 3600 });
          if (++attempts === 1 && renew) return new Response(null, { status: 401 });
          throw new TypeError('fetch failed', { cause: { code } });
        });
        await expect(ask({ api: 'gmail', method, path: '/users/me/history' })).rejects.toThrow('fetch failed');
        const repeat = method === 'GET' && (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET');
        expect(attempts, [code, method, renew].join(' ')).toBe(1 + Number(renew) + Number(repeat));
        expect(tokens - before).toBe(Number(!before) + Number(renew));
      }
    }
  }
});
