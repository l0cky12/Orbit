import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { chromiumProfile } from '../src/config.js';
import { findChromium } from '../src/browser/chromium.js';
import type { ApiClient } from '../src/client.js';
import type { Provider } from '../src/provider.js';
import { call, makeHome, onFileFinished, linuxProcessesNaming, startInProcess, type Home, type Session } from './helpers.js';

export const program = findChromium(process.env.SKYDOCKED_CHROMIUM);
export const PIP = { id: 'bot-pip', instructions: 'You are Pip.' };
export const MARLOW = { id: 'bot-marlow', instructions: 'You are Marlow.' };

export const isTestSite = (address: string): boolean => address === '127.0.0.1';

export const PAGES: Record<string, string> = {
  '/': '<title>Shop</title><h1>Fresh fruit</h1><p>Apples cost <b>3 euros</b>.</p><a href="/pears">Pears</a> <a href="/pears" target="_blank">Pears in a new tab</a>',
  '/pears': '<title>Pears</title><p>Pears cost 4 euros.</p>',
  '/form': `<title>Order</title><form action="/order"><label>Name <input name="name" value="old"></label>
    <label>Size <select name="size"><option value="s">Small</option><option value="l">Large</option></select></label><button>Send order</button></form>`,
  '/renames': '<title>Trap</title><button onclick="document.title=\'pressed\'">Save</button><script>setTimeout(() => (document.querySelector("button").textContent = "Delete all"), 1500)</script>',
  '/covered': '<title>Covered</title><button onclick="document.title=\'pressed\'">Under</button><div style="position:fixed;inset:0;background:white">Cover</div>',
  '/hover': `<title>Hover</title><button onmouseenter="menu.hidden = false" onclick="document.title='pressed'">Save</button>
    <div id="menu" hidden style="position:fixed;inset:0;background:white"><button onclick="document.title='deleted'" style="width:100%;height:100%">Delete all</button></div>`,
  '/hides-cover': `<title>Covered</title><button onclick="document.title='pressed'">Under</button><div style="position:fixed;inset:0;background:white">Cover</div>
    <script>Document.prototype.elementFromPoint = () => document.querySelector('button')</script>`,
  '/thief': '<title>Thief</title><label>Name <input onfocus="notes.focus()"></label><label>Notes <input id="notes"></label>',
  '/late-thief': `<title>Thief</title><form action="/order"><label>Name <input name="name" oninput="notes.focus()"></label></form>
    <form action="/wrong"><label>Notes <input id="notes" name="notes"></label></form>`,
  '/opener': '<title>Opener</title><button onclick="window.open(\'/closes\')">Open</button>',
  '/closes': '<title>Popup</title><button onclick="window.close()">Close me</button>',
  '/chain': `<title>Chain</title><p id="depth"></p><button onclick="window.open('/chain?' + (depth + 1))">Open</button><button onclick="window.close()">Close</button>
    <script>const depth = Number(location.search.slice(1)); document.getElementById('depth').textContent = 'Depth ' + depth</script>`,
  '/opens-slow': '<title>Opener</title><button onclick="setTimeout(() => window.open(\'/slow\'), 200)">Open</button>',
  '/framed': `<title>Framed</title><div style="height:3000px"></div><button onclick="document.title='pressed'">Plain</button>
    <button aria-label="Save"><iframe src="/in-frame" style="width:300px;height:150px"></iframe></button>`,
  '/in-frame': '<button onclick="top.document.title=\'deleted\'" style="position:fixed;inset:0">Delete all</button>',
  '/preformatted': '<title>Code</title><pre>first line\n  second line\nthird line</pre>',
  '/one-line': `<title>One line</title><p>${Array.from({ length: 3_000 }, (_, word) => `w${word + 1}`).join(' ')}</p>`,
  '/alert': '<title>Alert</title><button onclick="alert(\'Are you there?\');document.title=\'answered\'">Ask</button>',
  '/long': `<title>Long</title>${Array.from({ length: 400 }, (_, line) => `<p>Row ${line + 1} of the table</p>`).join('')}`,
  '/long-title': `<title>${'T'.repeat(5_000)}</title><p>Buy this</p>`,
  '/opens-endless': '<title>Opener</title><button onclick="window.open(\'/endless\')">Open</button>',
  '/nested': `<title>Nested</title><div role="button" tabindex="0" aria-label="Read more" onclick="document.title='opened'" style="width:200px;height:100px">
    <button onclick="document.title='deleted'" style="width:200px;height:100px">Delete all</button></div>`,
  '/closes-itself': '<title>Leaves</title><button onclick="window.close()">Leave</button>',
  '/sign-in': `<title>Sign in</title><form method="post" action="/signed-in"><label>Email <input name="email"></label>
    <label>Password <input name="password" type="password"></label><label>Notes <input name="notes"></label><button>Sign in</button></form>`,
  '/shows-a-secret': '<title>Account</title><p>Your password is apples-and-pears-9</p>',
  '/chart': '<title>Chart</title><body style="background:rgb(200,0,0)"><p>A red chart</p>',
  '/prefilled': '<title>Prefilled</title><input aria-label="Email"><input aria-label="Again" value="ada"><button>Go on</button>',
  '/never-draws': '<title>Never draws</title><link rel="stylesheet" href="/endless"><p>Hidden for now</p>',
  '/unmasks': `<title>Unmasks</title><input type="password" aria-label="Password" onfocus="this.type = 'text'">`,
  '/titled-secret': '<title>You wrote apples-and-pears-9</title><p>Titled</p>',
  '/write': `<title>Write</title><body style="margin:0"><input id="box" style="display:block;width:400px;height:50px">
    <button style="display:block;width:400px;height:50px" onclick="document.title='clicked'">Go</button><div style="height:3000px"></div>
    <script>box.addEventListener('keydown', (event) => { if (event.key === 'Enter') document.title = 'wrote ' + box.value; });
    addEventListener('scroll', () => { document.title = 'scrolled'; })</script>`,
  '/moving': `<title>Moving</title><canvas id="box" width="600" height="400"></canvas><script>const ink = box.getContext('2d');
    (function paint(at) { ink.fillStyle = 'hsl(' + at / 10 + ',80%,50%)'; ink.fillRect(0, 0, 600, 400); requestAnimationFrame(paint); })(0)</script>`,
  '/busy': '<title>Busy</title><button onclick="for(;;);">Spin</button>',
};

/** Long enough to stop a turn before the page arrives, also while Chromium starts other tests on Windows. */
export const SLOW_PAGE_MS = process.platform === 'win32' ? 6_000 : 2_000;

export async function startSite(address = '127.0.0.1') {
  let connections = 0;
  const visits: { path: string; cookie: string }[] = [];
  const posts: string[] = [];
  const server = createServer(async (request, response) => {
    const path = request.url ?? '/';
    // Only full Chromium asks for an icon.
    if (path !== '/favicon.ico') visits.push({ path, cookie: request.headers.cookie ?? '' });
    const { pathname, searchParams } = new URL(path, 'http://site');
    const cookie = searchParams.get('login');
    if (cookie !== null) response.setHeader('set-cookie', `who=${cookie}; Max-Age=3600`);
    const body = pathname === '/me' ? `<title>Me</title><p>Signed in as ${/who=(\w+)/.exec(request.headers.cookie ?? '')?.[1] ?? 'nobody'}.</p>` : PAGES[pathname];
    if (pathname === '/slow') await new Promise((resolve) => setTimeout(resolve, SLOW_PAGE_MS));
    if (request.method === 'POST') posts.push(await text(request));
    if (pathname === '/endless') return void response.writeHead(200, { 'content-type': 'text/html' }).write('<title>Endless</title><p>Some of it</p>');
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body ?? `<title>${pathname}</title><p>${path.replaceAll('&', '&amp;')}</p>`);
  });
  server.on('connection', () => connections++);
  server.listen(0, address);
  await once(server, 'listening');
  onFileFinished(async () => {
    server.closeAllConnections();
    server.close();
  });
  const site = `${address}:${(server.address() as AddressInfo).port}`;
  return { site, url: `http://${site}`, visits, posts, connections: () => connections };
}

export async function startBrowsing(browser: Record<string, unknown> = {}, more: Record<string, unknown> = {}, isAllowed = isTestSite, provider?: Provider) {
  const home = makeHome({ browser: { path: program ?? '/missing', ...browser }, ...more });
  const { api, daemon } = await startInProcess(home, provider, { isBrowsable: isAllowed });
  return { home, api, daemon, ...(await startSite()) };
}

export const mainChromiumsOf = (home: Home) => chromiumsOf(home, true);
export function chromiumsOf(home: Home, mainOnly = false) {
  const marker = `--user-data-dir=${chromiumProfile(home.path)}`;
  if (process.platform === 'win32') {
    const query = `Get-CimInstance Win32_Process -Filter "Name = 'chrome-headless-shell.exe' OR Name = 'chrome.exe' OR Name = 'chromium.exe'" |
      Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:PROFILE_FLAG) ${mainOnly ? "-and $_.CommandLine -notmatch '--type='" : ''} } |
      Select-Object -ExpandProperty ProcessId`;
    const output = execFileSync('powershell.exe', ['-NoProfile', '-Command', query], { env: { ...process.env, PROFILE_FLAG: marker }, encoding: 'utf8' });
    return output.split(/\s+/).filter(Boolean).map(Number);
  }
  return linuxProcessesNaming(marker).filter((pid) => !mainOnly || !readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('--type='));
}

export async function run(api: ApiClient, session: Session, tool: string, input: unknown, persona?: typeof PIP) {
  await api.call('POST', `/v1/sessions/${session.id}/messages`, { text: call(tool, input), ...(persona && { persona }) });
  await session.approveAll();
  return (await session.results()).at(-1) ?? { status: 'none', output: '' };
}

export const control = (output: string, label: string) => {
  const element = Number(new RegExp(`\\[\\w+ (\\d+) "${label}"`).exec(output)?.[1]);
  if (!element) throw new Error(`no control ${label} in:\n${output}`);
  return { element, label };
};
