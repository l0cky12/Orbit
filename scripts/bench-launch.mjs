// Times full launches of Skydocked Nightly on Windows: from starting the program to a message that agentd accepted.
// Node 24, from an idle desktop with no other Skydocked Nightly open. Compare two app folders, alternating:
//   node scripts/bench-launch.mjs --app before=C:/a --app after=C:/b --profile large --runs 20 --out results.jsonl
// An app folder holds skydocked-nightly.exe, node.exe and agentd. Profiles are synthetic and live in the --work folder.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const { values: options } = parseArgs({ options: {
  app: { type: 'string', multiple: true, default: [] },
  profile: { type: 'string', default: 'empty' },
  runs: { type: 'string', default: '5' },
  work: { type: 'string', default: 'artifacts/launch' },
  out: { type: 'string' },
  label: { type: 'string', default: '' },
  // A build of agentd that is not bundled. It writes the synthetic chats.
  seed: { type: 'string', default: 'dist' },
  // Leaves the command line AI tools out of PATH.
  'no-cli': { type: 'boolean', default: false },
  // Skips the untimed launch that creates the WebView2 profile. Use it for the first launch after a reboot.
  'no-prime': { type: 'boolean', default: false },
  'cpu-prof': { type: 'boolean', default: false },
  // Runs in PowerShell before each launch, for example to empty the file cache or to start a trace.
  'before-each': { type: 'string' },
  // Launches a new copy of the app folder every time, so Windows has never opened its files.
  'fresh-copy': { type: 'boolean', default: false },
  // More WebView2 flags, to try one out.
  flags: { type: 'string', default: '' },
  // Writes a WebView2 trace of each launch to this folder. Open it in ui.perfetto.dev.
  'web-trace': { type: 'string' },
  // Keeps the window open this long after the message, for a video.
  hold: { type: 'string', default: '0' },
} });
assert.equal(process.platform, 'win32', 'This benchmark is for Windows');
const run = promisify(execFile);
const program = 'skydocked-nightly.exe';
const work = resolve(options.work);
const LAUNCH_WITHIN = 60_000;
const LAST_REPLY = 'The last synthetic reply of this chat.';
const VIEW = {
  theme: 'dark', compact: false, details: true, selected: 'chief-of-staff', tab: 'activity', sort: { by: 'Date', order: 'Descending', group: 'Time' }, drafts: {}, hiddenSuggestions: [],
  prefs: {
    accent: 'Bot color', density: 'cozy', language: 'Follow system', spelling: true, wordWrap: true, modifierSend: false, chatShortcut: true, login: true, voiceOnPoint: false,
    tray: true, notify: true, sound: false, autoUpdate: true, reads: true, writes: false,
  },
};
const BOTS = 24;
const TURNS = 400;

const apps = options.app.map((each) => {
  const [name, folder] = each.split(/=(.*)/s);
  assert(name && folder && existsSync(join(folder, program)), `--app ${each} must be name=folder with ${program}`);
  return { name, folder: resolve(folder) };
});
assert(apps.length > 0, 'Name at least one --app');

const freePort = () => new Promise((done) => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => done(port));
  });
});

/** Makes one profile per app with that app's own agentd, so both sides hold the same data in the format they expect. */
async function makeProfile({ name }) {
  const root = join(work, `${name}-${options.profile}`);
  const paths = { root, home: join(root, 'agentd'), data: join(root, 'data'), web: join(root, 'webview') };
  if (existsSync(join(root, 'made'))) return { ...paths, isNew: false };
  rmSync(root, { recursive: true, force: true });
  for (const path of [paths.home, join(paths.data, 'documents'), paths.web]) mkdirSync(path, { recursive: true });
  writeFileSync(join(paths.home, 'config.json'), '{"port":0,"provider":{"kind":"fake"}}');
  writeFileSync(join(paths.data, 'documents/onboarding_completed.json'), '{"version":1,"value":true}');
  if (options.profile === 'large') {
    const { openDatabase } = await import(pathToFileURL(resolve(options.seed, 'db.js')));
    const db = openDatabase(join(paths.home, 'agentd.sqlite'));
    const insert = db.prepare('INSERT INTO events (session_id, kind, body, created_at) VALUES (?, ?, ?, ?)');
    const byBot = {};
    const bots = [];
    db.transaction(() => {
      for (let bot = 0; bot < BOTS; bot++) {
        const id = bot === 0 ? 'chief-of-staff' : `synthetic-${bot}`;
        const session = (byBot[id] = `synthetic-session-${bot}`);
        bots.push({
          id, name: bot === 0 ? 'Chief of Staff' : `Test Bot ${bot}`, shape: 'crest', color: 'blue', preview: '', about: '', routines: [], tasks: [],
          suggestions: [], computer: { state: 'asleep' }, voice: { name: '', speed: 1 }, language: 'Auto-detect', ...(bot === 0 && { primary: true }),
        });
        const add = (body, minute) => insert.run(session, body.kind, JSON.stringify(body), new Date(Date.UTC(2026, 10, 1, 0, minute)).toISOString());
        add({ kind: 'session_created', title: 'Synthetic chat', origin: { kind: 'chat' } }, 0);
        add({ kind: 'segment_started', system: '', tools: [], summary: null }, 0);
        for (let turn = 0; turn < TURNS; turn++) {
          const turnId = `synthetic-${bot}-${turn}`;
          const text = turn === TURNS - 1 ? LAST_REPLY : `Synthetic reply ${turn}. ${'A list of made up words fills this line. '.repeat(1 + (turn % 20))}`;
          add({ kind: 'turn_started', turnId, text: `Synthetic question ${turn} about a made up topic`, context: '' }, turn);
          add({ kind: 'assistant_message', turnId, content: [{ type: 'text', text }], usage: { contextTokens: 100, outputTokens: 50 }, model: 'fake', stopReason: 'end_turn' }, turn);
          add({ kind: 'turn_ended', turnId, status: 'completed', reason: '' }, turn);
        }
      }
    })();
    db.close();
    writeFileSync(join(paths.data, 'sessions.json'), JSON.stringify({ byBot, forgotten: [] }));
    writeFileSync(join(paths.data, 'documents/skydocked.json'), JSON.stringify({ version: 1, value: { world: { bots, conversations: {}, library: {}, apps: [] }, view: VIEW } }));
  }
  writeFileSync(join(root, 'made'), '');
  return { ...paths, isNew: true };
}

class Page {
  #next = 0;
  #waiting = new Map();
  marks = {};
  constructor(socket) {
    this.socket = socket;
    socket.addEventListener('message', ({ data }) => {
      const { id, result, error, method, params } = JSON.parse(data);
      if (method === 'Runtime.bindingCalled') Object.assign(this.marks, JSON.parse(params.payload));
      const waiting = this.#waiting.get(id);
      if (!waiting) return;
      this.#waiting.delete(id);
      if (error) waiting.reject(new Error(error.message));
      else waiting.resolve(result);
    });
    socket.addEventListener('close', () => { for (const { reject } of this.#waiting.values()) reject(new Error('the page closed')); });
  }
  static async open(url) {
    const socket = new WebSocket(url);
    await new Promise((done, fail) => { socket.addEventListener('open', done, { once: true }); socket.addEventListener('error', () => fail(new Error('the page refused')), { once: true }); });
    return new Page(socket);
  }
  send(method, params = {}) {
    const id = ++this.#next;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.#waiting.set(id, { resolve, reject }));
  }
  async evaluate(expression) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
}

/** Runs in the page. A mark is the time after the frame that shows it: A is real content, B is saved chats and a usable chat box. */
function watchPage(lastReply) {
  if (window.skydockedBench) return;
  // A document that was already loading gets the binding a moment later.
  if (!window.skydockedMark) return void setTimeout(watchPage, 5, lastReply);
  const seen = (window.skydockedBench = {});
  const now = () => performance.timeOrigin + performance.now();
  const stamp = (name) => {
    seen[name] = true;
    window.skydockedMark(JSON.stringify({ [`${name}Dom`]: now() }));
    requestAnimationFrame(() => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => window.skydockedMark(JSON.stringify({ [name]: now() }));
      port2.postMessage(0);
    });
  };
  const check = () => {
    const box = document.getElementById('composer-input');
    if (!seen.a && box && document.querySelector('#sidebar')?.textContent.includes('Chief of Staff')) stamp('a');
    const chat = document.getElementById('messages');
    if (!seen.b && box && !box.readOnly && !box.disabled && chat && !chat.querySelector('.loading') && !document.querySelector('dialog[open]')
      && !chat.textContent.includes('is not connected') && (!lastReply || chat.textContent.includes(lastReply))) stamp('b');
  };
  window.skydockedMark(JSON.stringify({ attached: now(), navigated: performance.timeOrigin }));
  new MutationObserver(check).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  check();
}

async function until(what, test, within = LAUNCH_WITHIN, every = 5) {
  const end = Date.now() + within;
  for (;;) {
    const found = await test();
    if (found) return found;
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await sleep(every);
  }
}

function findEvent(path, query, value) {
  if (!existsSync(path)) return;
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    return db.prepare(`SELECT seq, created_at FROM events WHERE seq > (SELECT max(seq) - 200 FROM events) AND ${query} ORDER BY seq`).get(value);
  } catch {
    // agentd is still creating it.
  } finally {
    db?.close();
  }
}

const fileTime = (path, since) => {
  const at = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
  return at !== undefined && at >= since ? Math.round(at - since) : null;
};

function environment({ home, data, web }, port, profiles) {
  const flags = [`--remote-debugging-port=${port}`, ...options.flags.split(' ').filter(Boolean)];
  if (options['web-trace']) {
    mkdirSync(options['web-trace'], { recursive: true });
    const file = resolve(options['web-trace'], `${options.label || 'launch'}-${Date.now()}.json`);
    flags.push('--trace-startup=toplevel,startup,browser,navigation,loading,blink,blink.user_timing,devtools.timeline,v8,v8.execute,disabled-by-default-devtools.timeline', `--trace-startup-file=${file}`, '--trace-startup-duration=12', '--trace-startup-format=json');
  }
  const env = { ...process.env, AGENTD_HOME: home, ORBIT_DATA_DIR: data, WEBVIEW2_USER_DATA_FOLDER: web, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: flags.join(' ') };
  if (process.env.GITHUB_ACTIONS) {
    // An administrator's WebView2 ignores these variables since version 150, and GitHub runs everything as one. It reads the policy of the machine.
    for (const [setting, name] of [['UserDataFolder', 'WEBVIEW2_USER_DATA_FOLDER'], ['AdditionalBrowserArguments', 'WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS']]) {
      execFileSync('reg.exe', ['add', `HKLM\\Software\\Policies\\Microsoft\\Edge\\WebView2\\${setting}`, '/v', program, '/t', 'REG_SZ', '/d', env[name], '/f'], { stdio: 'ignore' });
      delete env[name];
    }
  }
  for (const name of ['NODE_OPTIONS', 'ORBIT_AGENTD', 'SKYDOCKED_NIGHTLY']) delete env[name];
  if (options['cpu-prof']) env.NODE_OPTIONS = `--cpu-prof --cpu-prof-dir=${profiles}`;
  if (options['no-cli']) {
    const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');
    // agentd also looks for the tools in the user's own folder.
    env.USERPROFILE = join(work, 'no-tools');
    for (const name of ['Roaming', 'Local']) mkdirSync(join(env.USERPROFILE, 'AppData', name), { recursive: true });
    env[key] = ['System32', '', 'System32\\Wbem', 'System32\\WindowsPowerShell\\v1.0'].map((name) => join(process.env.SystemRoot, name)).join(';');
  }
  return env;
}

/** Waits until the virus scanner and the PC are quiet, so one launch does not pay for the step before it. Returns the scanner's CPU time so far, in ms. */
async function quietPC(waits = true) {
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-Command', `
    $scanner = { [long](Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter "Name='MsMpEng'").PercentProcessorTime / 1e4 }
    $idle = { $all = Get-CimInstance Win32_PerfRawData_PerfOS_Processor -Filter "Name='_Total'"; @([double]$all.PercentProcessorTime, [double]$all.Timestamp_Sys100NS) }
    $end = (Get-Date).AddSeconds(${waits ? 60 : 0})
    do {
      $a = & $scanner; $i = & $idle; ${waits ? 'Start-Sleep -Milliseconds 1500' : ''}; $b = & $scanner; $j = & $idle
      $busy = if ($j[1] -gt $i[1]) { 100 * (1 - ($j[0] - $i[0]) / ($j[1] - $i[1])) } else { 0 }
    } while ((($b - $a) -gt 150 -or $busy -gt 20) -and (Get-Date) -lt $end)
    "$([long]$b) $([int]$busy) $(($b - $a) -le 150 -and $busy -le 20)"`]);
  const [scanner, busy, quiet] = stdout.trim().split(' ');
  return { scanner: Number(scanner), busy: Number(busy), quiet: quiet === 'True' };
}

/** When Windows created each process of this launch, in ms after the start. */
async function processStarts(pid, start) {
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-Command', `
    $all = Get-CimInstance Win32_Process
    $ids = @(${pid}); do { $n = $ids.Count; $ids = @(${pid}) + @($all | Where-Object { $ids -contains $_.ParentProcessId } | ForEach-Object { $_.ProcessId }) } while ($ids.Count -ne $n)
    $all | Where-Object { $ids -contains $_.ProcessId } | ForEach-Object {
      $type = if ($_.CommandLine -match '--type=(\\S+)') { $Matches[1] }; if ($_.CommandLine -match '--utility-sub-type=(\\w+)') { $type = $Matches[1] }
      '{0}{1}={2}' -f ($_.Name -replace '\\.exe$'), $(if ($type) { ':' + $type }), [long](([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() - ${start})
    }`]);
  return Object.fromEntries(stdout.trim().split(/\r?\n/).map((line) => line.split('=')).map(([name, at]) => [name, Number(at)]));
}

async function launch(app, profile, isTimed) {
  const { stdout } = await run('tasklist.exe', ['/fo', 'csv', '/nh', '/fi', `imagename eq ${program}`]);
  assert(!stdout.includes(program), 'Skydocked Nightly is open already. Quit it first.');
  let { folder } = app;
  if (isTimed && options['fresh-copy']) {
    folder = join(work, 'copies', randomUUID());
    cpSync(app.folder, folder, { recursive: true });
  }
  if (isTimed && options['before-each']) await run('powershell.exe', ['-NoProfile', '-Command', options['before-each']]);
  const before = await quietPC();
  const port = await freePort();
  const nonce = `bench-${randomUUID()}`;
  const profiles = join(work, 'cpu');
  let page;
  let exited = false;
  const start = Date.now();
  const child = spawn(join(folder, program), [], { cwd: folder, env: environment(profile, port, profiles), stdio: 'ignore' });
  child.once('exit', () => { exited = true; });
  const spawned = Date.now() - start;
  const record = { app: app.name, profile: options.profile, label: options.label, at: new Date(start).toISOString(), spawned, busyBefore: before.busy, quietBefore: before.quiet };
  const errors = [];
  try {
    const target = await until('the window opens a page', async () => {
      if (exited) throw new Error('Skydocked Nightly ended early');
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((answer) => answer.json(), () => []);
      return targets.find(({ type, url }) => type === 'page' && url.startsWith('http://tauri.localhost'));
    });
    page = await Page.open(target.webSocketDebuggerUrl);
    // A document made between these two calls would miss the binding in the other order.
    await page.send('Runtime.enable');
    await page.send('Runtime.addBinding', { name: 'skydockedMark' });
    const watch = `(${watchPage})(${JSON.stringify(options.profile === 'large' ? LAST_REPLY : '')})`;
    // The window can still show its first empty document, so the watcher also runs in the document that replaces it.
    await page.send('Page.enable');
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: watch });
    await page.evaluate(watch);
    await until('the chat box is usable', () => page.marks.b, LAUNCH_WITHIN, 2);
    await page.evaluate("document.getElementById('composer-input').focus()");
    await page.send('Input.insertText', { text: nonce });
    await until('the typed text shows', () => page.evaluate(`document.getElementById('composer-input').value === ${JSON.stringify(nonce)}`), 5_000, 2);
    record.typed = Date.now() - start;
    for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' && { text: '\r' }) });
    // C comes from the row that agentd committed, read by a separate connection.
    const database = join(profile.home, 'agentd.sqlite');
    const row = await until('agentd accepts the message', () => findEvent(database, "kind IN ('turn_started', 'chat_pending') AND instr(body, ?)", nonce), LAUNCH_WITHIN, 20);
    record.C = Date.parse(row.created_at) - start;
    // A launch that moved work past C would show up here.
    const reply = await until('the first reply', () => findEvent(database, "kind = 'assistant_message' AND seq > ?", row.seq), LAUNCH_WITHIN, 20);
    record.reply = Date.parse(reply.created_at) - start;
    const paint = await page.evaluate("performance.getEntriesByName('first-contentful-paint')[0]?.startTime");
    record.fcp = Math.round(page.marks.navigated + paint - start);
    for (const name of ['attached', 'navigated']) record[name] = Math.round(page.marks[name] - start);
    record.A = Math.round(page.marks.a - start);
    record.B = Math.round(page.marks.b - start);
    record.endpoint = fileTime(join(profile.home, 'endpoint.json'), start);
    await until('the message shows in the chat', () => page.evaluate(`document.getElementById('messages').textContent.includes(${JSON.stringify(nonce)})`), 10_000);
    record.calls = await page.evaluate(`performance.getEntriesByType('resource').filter(({ name }) => name.includes('ipc.localhost')).map(({ name, startTime, responseEnd }) => [name.split('/').pop(), Math.round(performance.timeOrigin + startTime - ${start}), Math.round(performance.timeOrigin + responseEnd - ${start})])`);
    record.processes = await processStarts(child.pid, start);
    record.scannerCpu = (await quietPC(false)).scanner - before.scanner;
    await sleep(Number(options.hold));
  } catch (error) {
    errors.push(error.message);
    record.marks = page?.marks;
  }
  record.errors = errors;
  await quit(child, page, () => exited).catch((error) => errors.push(error.message));
  const log = join(profile.data, 'agentd.log');
  const troubles = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((line) => /"level":"error"|^agentd:/.test(line)) : ['no agentd log'];
  errors.push(...troubles.map((line) => line.slice(0, 300)));
  if (!isTimed) console.log('untimed', JSON.stringify(record));
  else {
    if (options.out) appendFileSync(options.out, `${JSON.stringify(record)}\n`);
    console.log(JSON.stringify(record));
  }
  return record;
}

/** Quits as the tray menu does. Without a tray icon, closing the window ends Skydocked and agentd in order. */
async function quit(child, page, exited) {
  try {
    await page?.evaluate("window.__TAURI_INTERNALS__.invoke('sync_desktop', { desktop: { layout: 'palette', tray: false, shortcut: false, bots: [] } })");
    await sleep(150);
    await run('taskkill.exe', ['/pid', String(child.pid)]).catch(() => {});
    await until('Skydocked quits', exited, 10_000, 20);
  } catch (error) {
    await run('taskkill.exe', ['/f', '/t', '/pid', String(child.pid)]).catch(() => {});
    throw new Error(`forced quit: ${error.message}`, { cause: error });
  } finally {
    page?.socket.close();
  }
  // The browser process outlives the window for a moment, and a launch in that time would reuse it.
  await sleep(1_200);
}

const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
export function summary(numbers) {
  const sorted = numbers.toSorted((a, b) => a - b);
  const median = (list) => (list[(list.length - 1) >> 1] + list[list.length >> 1]) / 2;
  const medians = Array.from({ length: 4000 }, () => median(Array.from(sorted, () => sorted[Math.floor(Math.random() * sorted.length)]).sort((a, b) => a - b))).sort((a, b) => a - b);
  return { n: sorted.length, median: median(sorted), p95: quantile(sorted, 0.95), min: sorted[0], max: sorted.at(-1), ci95: [quantile(medians, 0.025), quantile(medians, 0.975)] };
}

mkdirSync(work, { recursive: true });
const profiles = new Map();
for (const app of apps) {
  const profile = await makeProfile(app);
  profiles.set(app, profile);
  if (profile.isNew && !options['no-prime']) await launch(app, profile, false);
}
const results = [];
for (let round = 0; round < Number(options.runs); round++) {
  for (const app of round % 2 ? apps.toReversed() : apps) results.push(await launch(app, profiles.get(app), true));
}
for (const { name } of apps) {
  const mine = results.filter((each) => each.app === name);
  const good = mine.filter(({ errors }) => errors.length === 0);
  console.log(`\n${name}: ${mine.length} launches, ${mine.length - good.length} with errors`);
  for (const mark of ['A', 'B', 'C']) if (good.length) console.log(`  ${mark}`, JSON.stringify(summary(good.map((each) => each[mark]))));
}
process.exitCode = results.some(({ errors }) => errors.length > 0) ? 1 : 0;
