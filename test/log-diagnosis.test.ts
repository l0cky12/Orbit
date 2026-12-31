import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, it, onTestFinished, vi } from 'vitest';
import { untilAborted } from '../src/abort.js';
import type { Chromium } from '../src/browser/chromium.js';
import type { Override } from '../src/daemon.js';
import { GoogleApps, GoogleRequestFailed } from '../src/google/apps.js';
import { createLogger } from '../src/logger.js';
import { launchForMeet, type MeetBrowser } from '../src/meet/browser.js';
import { openTab } from '../src/meet/tab.js';
import { Reminders } from '../src/reminders/reminders.js';
import { Sources } from '../src/reminders/sources.js';
import { Secrets } from '../src/secrets.js';
import { Pollers } from '../src/triggers/pollers.js';
import { Triggers } from '../src/triggers/triggers.js';
import { program } from './browsing.js';
import { Cast, enlist } from './cast.js';
import { makeClockRig } from './clock-rig.js';
import { makeHome, Session, spawnDaemon, startInProcess, until, type Home } from './helpers.js';

/*
 * Breaks one thing at a time and keeps what the log says about it, so that a person or an agent can be asked for the cause.
 * DIAGNOSIS_OUT=<folder> npx vitest run test/log-diagnosis.test.ts writes the text for each case.
 * The file also runs on builds from before the log folder. Then it only writes.
 */

const WINDOWS = process.platform === 'win32';
const inHome = (home: Home, name: string) => join(home.path, name);
const OUT = process.env.DIAGNOSIS_OUT;
/** Private words that every case puts where Skydocked handles words of a person. None may reach a log. */
const PRIVATE = ['Zebulon', 'Quillfeather', 'zebulon@quill.example', 'xylophone', 'heist', 'abc-defg-hij', 'marzipan'];
const SAID = 'Zebulon Quillfeather plans the xylophone heist, write to zebulon@quill.example, the word is marzipan';

type Journals = { logFolder(home: string): string; openJournal(folder: string): { isDebug: boolean; write(line: string, level: 'normal' | 'debug'): void; close(): void } };
type Reports = { printReport(folder: string): Promise<string> };
const load = async <Module>(path: string) => (await import(path).catch(() => null)) as Module | null;
const journals = await load<Journals>('../src/journal.js');
const reports = await load<Reports>('../src/report.js');

const written: string[] = [];
const write = process.stderr.write.bind(process.stderr);
process.stderr.write = ((text: string | Uint8Array) => {
  written.push(String(text));
  return true;
}) as typeof process.stderr.write;
afterAll(() => { process.stderr.write = write; });

/** Everything that is on the disk about the case, and what a person gets to read. */
async function logOf(name: string, home: string, stderr = written.join('')): Promise<string> {
  const folder = journals?.logFolder(home) ?? '';
  let shown: string;
  if (reports && existsSync(folder)) shown = await reports.printReport(folder);
  else {
    const { readLogLine } = await import('../src/diagnostics.js');
    const { formatEntry } = (await import('../src/cli-logs.js')) as unknown as { formatEntry(entry: unknown): string };
    shown = stderr.split('\n').flatMap((line) => { const entry = readLogLine(line, home); return entry ? [formatEntry(entry)] : []; }).join('\n');
  }
  if (OUT) {
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, `${name}.txt`), shown);
  }
  return shown;
}

/** Debug mode is on, because no level may keep private words. */
function makeLoggedHome(config: Record<string, unknown> = {}): Home {
  const home = makeHome(config);
  written.length = 0;
  if (journals) {
    mkdirSync(journals.logFolder(home.path), { recursive: true });
    writeFileSync(join(journals.logFolder(home.path), 'debug-on'), '');
  }
  return home;
}

function check(log: string, home: string, ...clues: RegExp[]) {
  if (!journals) return;
  for (const clue of clues) if (!clue.test(log)) throw new Error(`The log does not say ${clue}:\n${log}`);
  const folder = journals.logFolder(home);
  const files = existsSync(folder) ? readdirSync(folder).map((file) => readFileSync(join(folder, file), 'utf8')) : [];
  for (const text of [log, written.join(''), ...files]) {
    const leaked = PRIVATE.filter((word) => text.toLowerCase().includes(word.toLowerCase()));
    if (leaked.length > 0) throw new Error(`A log has private words: ${leaked.join(', ')}\n${text}`);
  }
}

const MEETING = { link: 'https://meet.google.com/abc-defg-hij', consent: true, useModel: false, replies: true, signedIn: false };
async function join1(home: Home, override: Override) {
  const { daemon, api } = await startInProcess(home, new Cast(() => SAID), override);
  await enlist(api, 'Zebulon');
  await api.call('POST', '/v1/meetings/bots/bot-zebulon/join', MEETING);
  // One case moves the clock, which `until` reads.
  for (let tries = 0; (await api.call<{ active: unknown }>('GET', '/v1/meetings/bots/bot-zebulon')).active; tries++) {
    if (tries > 200) throw new Error('the meeting did not end');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await daemon.stop();
}

const closedPort = async () => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  return port;
};
const talk = async (home: Home, override: Override = {}, text = SAID) => {
  const { daemon, api } = await startInProcess(home, null, override);
  const chat = await Session.create(api);
  await chat.send(text).catch(() => {});
  await until('the turn to end', async () => (await chat.events()).some(({ kind }) => kind === 'turn_ended'));
  await daemon.stop();
};

describe.skipIf(WINDOWS)('the log names the cause of', () => {
  it('a browser that cannot start its sandbox', async () => {
    const home = makeLoggedHome();
    const chrome = inHome(home, 'chrome');
    writeFileSync(chrome, `#!/bin/sh\necho "[1:1:FATAL:zygote_host_impl_linux.cc(128)] No usable sandbox! ${SAID}" >&2\nexit 133\n`, { mode: 0o755 });
    writeFileSync(inHome(home, 'config.json'), JSON.stringify({ ...JSON.parse(readFileSync(inHome(home, 'config.json'), 'utf8')), browser: { path: chrome } }));
    await join1(home, {});
    check(await logOf('case-01', home.path), home.path, /meeting failed .*step="opening the browser"/, /[Cc]hromium stopped.*sandbox/, /browser\/chromium\.[jt]s:\d+/);
  });

  it.skipIf(!program)('a Google Meet lobby that Google changed', async () => {
    const home = makeLoggedHome();
    let offset = 0;
    const { now } = Date;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + offset);
    onTestFinished(() => clock.mockRestore());
    const lobby = `<h1>Ready to join, ${SAID}?</h1><button>Proceed as visitor</button><button aria-label="Zebulon Quillfeather">Z</button>`;
    const meetBrowser: MeetBrowser = {
      available: true, canSignIn: false, hasProfile: () => false, disconnect() {}, signIn: async () => {},
      async open(_bot, asked, signal) {
        const browser = await launchForMeet({ program: program!, args: [], home: home.path, logger: createLogger((value) => value), isAllowed: () => false }, join(home.path, 'guest'), false);
        browser.onEvent(({ method, params, sessionId }) => {
          if (method === 'Fetch.requestPaused') void browser.send('Fetch.fulfillRequest', { requestId: (params as { requestId: string }).requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/html' }], body: Buffer.from(lobby).toString('base64') }, sessionId);
        });
        const served: Chromium = { ...browser, async send<T>(method: string, params?: Record<string, unknown>, session?: string) {
          const result = await browser.send<T>(method, params, session);
          if (method === 'Target.attachToTarget') await browser.send('Fetch.enable', { patterns: [{ resourceType: 'Document' }] }, (result as { sessionId: string }).sessionId);
          return result;
        } };
        const tab = await untilAborted(signal, openTab(served, asked, signal));
        setTimeout(() => (offset = 61_000), 2_500);
        return tab;
      },
    };
    await join1(home, { meetBrowser });
    check(await logOf('case-02', home.path), home.path, /meeting failed .*step=opening/, /outcome="join timeout"/, /controls=2/, /no name field and no join button that Skydocked recognized/, /hasNameField=false hasJoinButton=false/);
  });

  // Fixed in 57f9dc7c: the poller hid that Google had ended the sign-in.
  it('a Gmail routine whose sign-in Google ended', async () => {
    const home = makeLoggedHome();
    const server = createServer((_, response) => response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid_grant', error_description: SAID }))).listen(0, '127.0.0.1');
    await once(server, 'listening');
    onTestFinished(() => void server.close());
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    writeFileSync(inHome(home, 'google-accounts.json'), JSON.stringify({ accounts: [{ id: '1001', email: 'zebulon@quill.example', services: ['gmail'], refreshedAt: Date.now(), ended: null }] }));
    const { db, routines, secrets } = makeClockRig();
    const journal = journals?.openJournal(journals.logFolder(home.path));
    const logger = (createLogger as (redact: <T>(value: T) => T, journal?: unknown) => ReturnType<typeof createLogger>)((value) => value, journal);
    const urls = { authorize: origin, calendar: origin, gmail: origin, token: `${origin}/token` } as unknown as ConstructorParameters<typeof GoogleApps>[0]['urls'];
    const google = new GoogleApps({ config: { home: home.path } as never, mcp: { replace() {}, remove() {} } as never, secrets: new Secrets({}), log: logger, client: { id: 'synthetic', secret: 'synthetic' }, urls, openVault: async () => ({ get: async () => 'synthetic-refresh', set: async () => {}, delete: async () => {} }) as never, isTaken: () => false });
    onTestFinished(() => google.close());
    const start = new Date();
    routines.create({ title: SAID, prompt: SAID, schedule: { kind: 'event', source: { kind: 'gmail', account: '1001' }, filter: [], cooldownSeconds: 0, maxRunsPerHour: 60 } }, start);
    const pollers = new Pollers({ db, routines, triggers: new Triggers({ db, routines, secrets }), google, github: () => { throw new Error('unexpected'); }, secrets, logger, ready: async () => {}, clock: () => new Date(start.getTime() + 120_000) });
    pollers.tick();
    await pollers.settled();
    await pollers.close();
    check(await logOf('case-03', home.path), home.path, /a trigger could not read its source.*kind=gmail/, /GrantEnded/);
  });

  it('a local model that is not running', async () => {
    const home = makeLoggedHome({ provider: { kind: 'ollama', model: 'llama', baseURL: `http://127.0.0.1:${await closedPort()}/v1` } });
    await talk(home);
    check(await logOf('case-04', home.path), home.path, /model request failed .*provider=ollama/, /ECONNREFUSED/);
  });

  it('a connected app whose server exits', async () => {
    const home = makeLoggedHome({ mcpServers: { notion: { command: process.execPath, args: ['-e', `console.error(${JSON.stringify(`Error: Cannot find module 'left' for ${SAID}`)}); process.exit(3)`] } } });
    await talk(home, { provider: new Cast(() => SAID) });
    check(await logOf('case-05', home.path), home.path, /MCP server is unavailable.*server=notion/, /MCP server wrote to stderr.*[Cc]annot find module/);
  });

  it('a reminder whose calendar refuses access', async () => {
    const home = makeLoggedHome();
    const { daemon, api } = await startInProcess(home, new Cast(() => SAID));
    await api.call('GET', '/v1/health');
    const log = { apps: vi.spyOn(GoogleApps.prototype, 'connection').mockReturnValue({ id: 'a', email: 'zebulon@quill.example', generation: 1 } as never), watch: vi.spyOn(GoogleApps.prototype, 'watchedRequestsFor').mockImplementation(() => ({ google: async () => { throw new (GoogleRequestFailed as new (status: number, reason: string, code: string) => Error)(403, SAID, 'insufficientPermissions'); }, current: () => true }) as never) };
    onTestFinished(() => { log.apps.mockRestore(); log.watch.mockRestore(); });
    const binding = new Sources({ connection: () => ({ id: 'a', email: 'zebulon@quill.example', generation: 1 }), watchedRequestsFor: () => null } as never, { permissions: undefined, ruleFor: () => null } as never).binding({ service: 'calendar', email: 'zebulon@quill.example', container: 'primary' })!.key;
    const valid = vi.spyOn(Reminders.prototype, 'settled');
    onTestFinished(() => valid.mockRestore());
    const chat = await Session.create(api);
    await api.call('PUT', '/v1/agents', { agents: [{ id: 'bot-zebulon', sessionId: chat.id, name: 'Zebulon', instructions: '', selection: null }] });
    await chat.send(SAID);
    const message = (await chat.events()).find((event) => event.kind === 'turn_started')!.seq;
    const { openDatabase } = await import('../src/db.js');
    const db = openDatabase(inHome(home, 'agentd.sqlite'));
    const plan = { source: { message }, kind: 'prepare', label: SAID, at: Date.now() + 1, date: new Date(Date.now() + 3_600_000).toISOString(), timezone: 'UTC', lead: 0, link: { service: 'calendar', email: 'zebulon@quill.example', container: 'primary', id: 'event', binding } };
    db.prepare("INSERT INTO reminders(id,owner,bot,session,selection,data,next,pending) SELECT ?, 'local', 'bot-zebulon', ?, 's', ?, 1, 0").run(randomUUID(), chat.id, JSON.stringify({ plan, due: 1, next: 1 }));
    await until('the reminder to be checked', () => (JSON.parse(db.prepare<[], string>('SELECT data FROM reminders').pluck().get() ?? '{}') as { notice?: string; next?: number }).next !== 1);
    db.close();
    await daemon.stop();
    check(await logOf('case-06', home.path), home.path, /the source of a reminder could not be read/, /GoogleRequestFailed/, /code=insufficientPermissions status=403/);
  });

  // Reported before 1342f905: a call that lost its connection looked like one that the user ended.
  it('a voice call that lost its connection', async () => {
    const home = makeLoggedHome();
    const { daemon, api } = await startInProcess(home, new Cast(() => SAID), { calls: { leaseMs: 300 } } as Override);
    const chat = (await enlist(api, 'Zebulon')).Zebulon!;
    const { callId } = await api.call<{ callId: string }>('POST', `/v1/sessions/${chat.id}/voice-calls`, { voiceCall: 'standard', persona: { id: 'bot-zebulon', instructions: SAID } });
    const stream = get(`${daemon.url}/v1/voice-calls/${callId}/stream?after=0`, { headers: { authorization: `Bearer ${daemon.token}` } }, (response) => void response.resume().on('error', () => {}));
    stream.on('error', () => {});
    await api.call('POST', `/v1/voice-calls/${callId}/turns`, { turnId: randomUUID(), text: SAID });
    await new Promise((resolve) => setTimeout(resolve, 500));
    stream.destroy();
    await until('the call to end', async () => api.call('POST', `/v1/voice-calls/${callId}/turns`, { turnId: randomUUID(), text: SAID }).then(() => false, () => true));
    await daemon.stop();
    check(await logOf('case-07', home.path), home.path, /voice call stopped .*step="connection lost".*outcome="connection lost"/);
  });

  it('an agentd that the system killed during a command', async () => {
    const home = makeLoggedHome();
    const first = await spawnDaemon(home);
    await first.api.call('PUT', '/v1/permissions', { ...(await first.api.call<object>('GET', '/v1/permissions')), mode: 'run' });
    const chat = await Session.create(first.api);
    await chat.post(`call run_command ${JSON.stringify({ program: 'sleep', args: ['30'] })}`);
    await until('the command to start', async () => (await chat.events()).some(({ kind }) => kind === 'tool_started'));
    await first.kill('SIGKILL');
    const second = await spawnDaemon(home);
    await second.kill('SIGTERM');
    check(await logOf('case-08', home.path, second.log.join('\n')), home.path, /tool started .*tool=run_command[\s\S]*the last run of agentd did not stop in order[\s\S]*daemon started/);
  });

  it('an agentd that crashed on a bug', async () => {
    const home = makeLoggedHome();
    const entry = inHome(home, 'crash.mjs');
    writeFileSync(entry, `import { Orchestrator } from ${JSON.stringify(join(process.cwd(), 'dist/multi-agent/orchestrator.js'))};
let calls = 0;
const { reconcile } = Orchestrator.prototype;
Orchestrator.prototype.reconcile = function () { return reconcile.call(++calls > 3 ? { '${SAID}': 1 } : this); };
await import(${JSON.stringify(join(process.cwd(), 'dist/main.js'))});`);
    const first = await spawnDaemon(home, { entry });
      await first.exited;
    const second = await spawnDaemon(home);
    await second.kill('SIGTERM');
    check(await logOf('case-09', home.path, second.log.join('\n')), home.path, /agentd crashed .*private member.*type=TypeError.*multi-agent\/orchestrator\.js:\d+/);
  });

  it('dictation that cannot reach its service', async () => {
    const home = makeLoggedHome();
    const speechFetch = (async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error(`getaddrinfo ENOTFOUND ${SAID}`), { code: 'ENOTFOUND' }) }); }) as typeof fetch;
    const { daemon, api } = await startInProcess(home, new Cast(() => SAID), { speechFetch });
    await api.call('PUT', '/v1/speech-providers/openai/key', { value: 'sk-synthetic-placeholder-000000' }).catch(() => {});
    await api.call('POST', '/v1/transcriptions', { provider: 'openai', sound: Buffer.from(SAID).toString('base64') }).catch(() => {});
    await daemon.stop();
    check(await logOf('case-10', home.path), home.path, /request refused .*route=\/v1\/transcriptions/, /ENOTFOUND/);
  });
});
