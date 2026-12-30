import { spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { existsSync, writeFileSync } from 'node:fs';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { connect, createServer as createTcpServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { describe, it, vi } from 'vitest';
import { isBrowsable, startPublicProxy } from '../src/browser/proxy.js';
import { loadConfig } from '../src/config.js';
import { call, makeHome, onFileFinished, Session, spawnDaemon, startInProcess, until } from './helpers.js';
import { chromiumsOf, control, isTestSite, mainChromiumsOf, MARLOW, PAGES, PIP, program, run, SLOW_PAGE_MS, startBrowsing, startSite } from './browsing.js';

// Each case starts its own Chromium. Eight simultaneous launches can exhaust the session deadline on CI.
vi.setConfig({ maxConcurrency: 2 });

describe.skipIf(program === null)('the browser of a Bot', { concurrent: true }, () => {
  it('opens a page after approval, and shows its text and controls', async ({ expect }) => {
    const { api, url, site, visits } = await startBrowsing();
    const session = await Session.create(api);
    const asked = await session.send(call('browser_open', { url }));
    expect(asked.approvals).toMatchObject([{ tool: 'browser_open' }]);
    expect(visits).toEqual([]);
    await session.approveAll();
    const [{ status, output } = { status: '', output: '' }] = await session.results();
    expect(status).toBe('ok');
    for (const text of ['data from the internet', `Site: ${site}`, 'Title: Shop', '# Fresh fruit', 'Apples cost 3 euros.']) expect(output).toContain(text);
    expect(output).toMatch(/\[link \d+ "Pears"\]/);
  });

  it('follows a link, and reads the page that a link opens in a new tab', async ({ expect }) => {
    const { api, url, site } = await startBrowsing();
    const session = await Session.create(api);
    for (const label of ['Pears', 'Pears in a new tab']) {
      const { output } = await run(api, session, 'browser_open', { url });
      expect((await run(api, session, 'browser_click', { site, ...control(output, label) })).output).toContain('Pears cost 4 euros.');
    }
  });

  it('fills in a form', async ({ expect }) => {
    const { api, url, site, visits } = await startBrowsing();
    const session = await Session.create(api);
    let { output } = await run(api, session, 'browser_open', { url: `${url}/form` });
    output = (await run(api, session, 'browser_type', { site, ...control(output, 'Size'), text: 'Large' })).output;
    output = (await run(api, session, 'browser_type', { site, ...control(output, 'Name'), text: 'Ada & co' })).output;
    expect(output).toMatch(/"Name" value "Ada & co"/);
    await run(api, session, 'browser_click', { site, ...control(output, 'Send order') });
    expect(visits.map(({ path }) => path)).toContain('/order?name=Ada+%26+co&size=l');
  });

  it('submits with Enter', async ({ expect }) => {
    const { api, url, site, visits } = await startBrowsing();
    const session = await Session.create(api);
    const { output } = await run(api, session, 'browser_open', { url: `${url}/form` });
    await run(api, session, 'browser_type', { site, ...control(output, 'Name'), text: 'Bo', submit: true });
    expect(visits.map(({ path }) => path)).toContain('/order?name=Bo&size=s');
  });

  it('refuses a click when the label, the site or the page is not what the user approved', async ({ expect }) => {
    const { api, url, site } = await startBrowsing();
    const session = await Session.create(api);
    const { output } = await run(api, session, 'browser_open', { url: `${url}/renames` });
    const save = output.includes('"Save"') ? control(output, 'Save') : { ...control(output, 'Delete all'), label: 'Save' };
    await until('the button to be renamed', async () => (await run(api, session, 'browser_read', {})).output.includes('Delete all'));
    expect(await run(api, session, 'browser_click', { site, ...save })).toMatchObject({ status: 'error', output: expect.stringContaining('"Delete all" now, not "Save"') });
    expect((await run(api, session, 'browser_click', { site: 'bank.example', ...save })).output).toContain('not on bank.example');
    expect((await run(api, session, 'browser_click', { site, element: 999_999, label: 'Save' })).output).toContain('no control 999999');
    expect((await run(api, session, 'browser_read', {})).output).toContain('Title: Trap');
  });

  it('does not click through what covers a control', async ({ expect }) => {
    const { api, url, site } = await startBrowsing();
    const session = await Session.create(api);
    const { output } = await run(api, session, 'browser_open', { url: `${url}/covered` });
    expect((await run(api, session, 'browser_click', { site, ...control(output, 'Under') })).output).toContain('covers this element');
    expect((await run(api, session, 'browser_read', {})).output).toContain('Title: Covered');
  });

  it('does not click what the page puts under the pointer, or believe the page about what is there', async ({ expect }) => {
    const { api, url, site } = await startBrowsing();
    const session = await Session.create(api);
    for (const [path, label, title] of [['/hover', 'Save', 'Hover'], ['/hides-cover', 'Under', 'Covered']] as const) {
      const { output } = await run(api, session, 'browser_open', { url: url + path });
      expect((await run(api, session, 'browser_click', { site, ...control(output, label) })).output).toContain('covers this element');
      expect((await run(api, session, 'browser_read', {})).output).toContain(`Title: ${title}`);
    }
  });

  it('types and presses Enter only in the approved field', async ({ expect }) => {
    const { api, url, site, visits } = await startBrowsing();
    const session = await Session.create(api);
    let { output } = await run(api, session, 'browser_open', { url: `${url}/thief` });
    expect((await run(api, session, 'browser_type', { site, ...control(output, 'Name'), text: 'Ada' })).output).toContain('nothing was typed');
    expect((await run(api, session, 'browser_read', {})).output).not.toContain('Ada');
    output = (await run(api, session, 'browser_open', { url: `${url}/late-thief` })).output;
    expect((await run(api, session, 'browser_type', { site, ...control(output, 'Name'), text: 'Ada', submit: true })).output).toContain('Enter was not pressed');
    expect(visits.map(({ path }) => path)).toEqual(['/thief', '/late-thief']);
  });

  it('does not click a frame of another page inside an approved control', async ({ expect }) => {
    const { api, url, site } = await startBrowsing();
    const session = await Session.create(api);
    const { output } = await run(api, session, 'browser_open', { url: `${url}/framed` });
    expect((await run(api, session, 'browser_click', { site, ...control(output, 'Save') })).output).toContain('covers this element');
    expect((await run(api, session, 'browser_read', {})).output).toContain('Title: Framed');
    expect((await run(api, session, 'browser_click', { site, ...control(output, 'Plain') })).output).toContain('Title: pressed');
  });

  it('waits for a slow page that a click opens', async ({ expect }) => {
    const { api, url, site } = await startBrowsing();
    const session = await Session.create(api);
    const { output } = await run(api, session, 'browser_open', { url: `${url}/opens-slow` });
    expect((await run(api, session, 'browser_click', { site, ...control(output, 'Open') })).output).toContain('Title: /slow');
  });

  it('keeps the newest four pages', async ({ expect }) => {
    const { api, url, site } = await startBrowsing();
    const session = await Session.create(api);
    let { output } = await run(api, session, 'browser_open', { url: `${url}/chain` });
    const click = async (label: string) => ({ output } = await run(api, session, 'browser_click', { site, ...control(output, label) }));
    for (const depth of [1, 2, 3, 4]) expect((await click('Open')).output).toContain(`Depth ${depth}`);
    for (const depth of [3, 2, 1]) expect((await click('Close')).output).toContain(`Depth ${depth}`);
    expect((await click('Close')).output).toContain('The page closed itself');
  });

  it('keeps only one page after browser_open', async ({ expect }) => {
    const { api, url, site } = await startBrowsing();
    const session = await Session.create(api);
    const opener = await run(api, session, 'browser_open', { url: `${url}/chain` });
    await run(api, session, 'browser_click', { site, ...control(opener.output, 'Open') });
    const { output } = await run(api, session, 'browser_open', { url: `${url}/chain?9` });
    expect(output).toContain('Depth 9');
    expect((await run(api, session, 'browser_click', { site, ...control(output, 'Close') })).output).toContain('The page closed itself');
  });

  it('returns to the page behind when a page closes itself', async ({ expect }) => {
    const { api, url, site } = await startBrowsing();
    const session = await Session.create(api);
    const opener = await run(api, session, 'browser_open', { url: `${url}/opener` });
    const popup = await run(api, session, 'browser_click', { site, ...control(opener.output, 'Open') });
    expect(popup.output).toContain('Title: Popup');
    await run(api, session, 'browser_click', { site, ...control(popup.output, 'Close me') });
    expect((await run(api, session, 'browser_read', {})).output).toContain('Title: Opener');
  });

  it('dismisses a message of the page and reports it', async ({ expect }) => {
    const { api, url, site } = await startBrowsing();
    const session = await Session.create(api);
    const { output } = await run(api, session, 'browser_open', { url: `${url}/alert` });
    const after = await run(api, session, 'browser_click', { site, ...control(output, 'Ask') });
    expect(after.output).toContain('dismissed: Are you there?');
    expect(after.output).toContain('Title: answered');
  });

  it('continues a long page at the line that the last part names', async ({ expect }) => {
    const { api, url } = await startBrowsing({}, { outputLimitBytes: 4_000 });
    const session = await Session.create(api);
    let { output } = await run(api, session, 'browser_open', { url: `${url}/long` });
    const rows: string[] = [];
    for (;;) {
      expect(Buffer.byteLength(output)).toBeLessThanOrEqual(4_000);
      rows.push(...(output.match(/^Row \d+/gm) ?? []));
      const from = /Call browser_read with from (\d+)/.exec(output)?.[1];
      if (from === undefined) break;
      output = (await run(api, session, 'browser_read', { from: Number(from) })).output;
    }
    expect(rows).toEqual(Array.from({ length: 400 }, (_, line) => `Row ${line + 1}`));
    expect((await run(api, session, 'browser_read', { from: 9_999 })).output).toMatch(/The page ends at line \d+/);
  });

  it('keeps the lines of preformatted text, and breaks a line that does not fit', async ({ expect }) => {
    const { api, url } = await startBrowsing({}, { outputLimitBytes: 4_000 });
    const session = await Session.create(api);
    expect((await run(api, session, 'browser_open', { url: `${url}/preformatted` })).output).toContain('first line\n  second line\nthird line');
    let { output } = await run(api, session, 'browser_open', { url: `${url}/one-line` });
    const words: string[] = [];
    for (;;) {
      words.push(...(output.match(/\bw\d+/g) ?? []));
      const from = /Call browser_read with from (\d+)/.exec(output)?.[1];
      if (from === undefined) break;
      output = (await run(api, session, 'browser_read', { from: Number(from) })).output;
    }
    expect(words).toEqual(Array.from({ length: 3_000 }, (_, word) => `w${word + 1}`));
  });

  it('keeps the sign-in of a Bot from other Bots, and shares one Chromium', async ({ expect }) => {
    const { api, url, home } = await startBrowsing();
    const [pip, pipLater, marlow, nobody] = await Promise.all([1, 2, 3, 4].map(() => Session.create(api)));
    if (!pip || !pipLater || !marlow || !nobody) throw new Error('no sessions');
    await run(api, pip, 'browser_open', { url: `${url}/?login=pip` }, PIP);
    const me = { url: `${url}/me` };
    expect((await run(api, pipLater, 'browser_open', me, PIP)).output).toContain('Signed in as pip.');
    expect((await run(api, marlow, 'browser_open', me, MARLOW)).output).toContain('Signed in as nobody.');
    expect((await run(api, nobody, 'browser_open', me)).output).toContain('Signed in as nobody.');
    expect(mainChromiumsOf(home)).toHaveLength(1);
  });

  it('does not hand the sign-in of a chat without a Bot to the Bot that joins it', async ({ expect }) => {
    const { api, url } = await startBrowsing();
    const session = await Session.create(api);
    await run(api, session, 'browser_open', { url: `${url}/?login=ada` });
    expect((await run(api, session, 'browser_read', {}, PIP)).output).toContain('Call browser_open first');
    expect((await run(api, session, 'browser_open', { url: `${url}/me` }, PIP)).output).toContain('Signed in as nobody.');
  });

  it('starts with the first page, stops when idle, and stops with agentd', async ({ expect }) => {
    // Long enough to find the browser before it stops. Windows starts PowerShell to look for it.
    const { api, url, home, daemon } = await startBrowsing({ idleMs: process.platform === 'win32' ? 5_000 : 700 });
    const session = await Session.create(api);
    expect((await run(api, session, 'browser_read', {})).output).toContain('Call browser_open first');
    expect(chromiumsOf(home)).toEqual([]);
    await run(api, session, 'browser_open', { url });
    expect(chromiumsOf(home).length).toBeGreaterThan(0);
    await until('the idle browser to stop', () => chromiumsOf(home).length === 0 && !existsSync(join(home.path, 'chromium-profile')));
    expect((await run(api, session, 'browser_open', { url })).status).toBe('ok');
    await daemon.stop();
    expect(chromiumsOf(home)).toEqual([]);
    expect(existsSync(join(home.path, 'chromium-profile'))).toBe(false);
  });

  it('stops waiting for a page when the user stops the turn', async ({ expect }) => {
    const { api, url, site } = await startBrowsing();
    const session = await Session.create(api);
    const { output } = await run(api, session, 'browser_open', { url: `${url}/busy` });
    await session.post(call('browser_click', { site, ...control(output, 'Spin') }));
    const pending = (await session.settled()).approvals[0];
    await session.decide(pending?.callId ?? '', 'approve');
    await until('the click to run', async () => (await session.view()).status === 'running');
    const start = Date.now();
    await api.call('POST', `/v1/sessions/${session.id}/stop`, {});
    await session.settled();
    expect(Date.now() - start).toBeLessThan(5_000);
  });

  it('stops loading a page when the user stops the turn', async ({ expect }) => {
    const { api, url, visits } = await startBrowsing();
    const session = await Session.create(api);
    await run(api, session, 'browser_open', { url });
    await session.post(call('browser_open', { url: `${url}/slow` }));
    await session.decide((await session.settled()).approvals[0]?.callId ?? '', 'approve');
    await until('the site to be asked', () => visits.some(({ path }) => path === '/slow'));
    await api.call('POST', `/v1/sessions/${session.id}/stop`, {});
    await session.settled();
    await new Promise((resolve) => setTimeout(resolve, SLOW_PAGE_MS + 500));
    expect((await run(api, session, 'browser_read', {})).output).toContain('Title: Shop');
  });

  it('closes the page used longest ago when a seventh chat opens one', async ({ expect }) => {
    const { api, url } = await startBrowsing();
    const sessions = await Promise.all(Array.from({ length: 7 }, () => Session.create(api)));
    const open = async (some: Session[]) => {
      for (const { status } of await Promise.all(some.map((session) => run(api, session, 'browser_open', { url })))) expect(status).toBe('ok');
    };
    for (const some of [sessions.slice(0, 1), sessions.slice(1, 6), sessions.slice(6)]) await open(some);
    const read = await Promise.all(sessions.map((session) => run(api, session, 'browser_read', {})));
    expect(read.map(({ status }) => status)).toEqual(['error', ...Array<string>(6).fill('ok')]);
  });

  it('starts again after Chromium crashes', async ({ expect }) => {
    const { api, url, home } = await startBrowsing();
    const session = await Session.create(api);
    await run(api, session, 'browser_open', { url });
    for (const pid of mainChromiumsOf(home)) process.kill(pid, 'SIGKILL');
    await until('every process of Chromium to end', () => chromiumsOf(home).length === 0);
    await until('the page to be gone', async () => (await run(api, session, 'browser_read', {})).output.includes('Call browser_open first'));
    expect((await run(api, session, 'browser_open', { url })).status).toBe('ok');
  });

  it('leaves no Chromium behind when agentd is killed', async ({ expect }) => {
    const home = makeHome({ browser: { path: program ?? '' } });
    // Chrome does not start with the empty user profile that a test daemon gets on Windows.
    const { USERPROFILE } = process.env;
    const daemon = await spawnDaemon(home, USERPROFILE ? { env: { USERPROFILE } } : {});
    const session = await Session.create(daemon.api);
    const { output } = await run(daemon.api, session, 'browser_open', { url: 'http://127.0.0.1/' });
    expect(chromiumsOf(home).length, output).toBeGreaterThan(0);
    await daemon.kill('SIGKILL');
    await until('Chromium to stop', () => chromiumsOf(home).length === 0);
  });

  it('cuts a long title and a long address, and says when a page is still loading', async ({ expect }) => {
    const { api, url, site } = await startBrowsing({}, { outputLimitBytes: 8_000 });
    const session = await Session.create(api);
    const { output } = await run(api, session, 'browser_open', { url: `${url}/long-title?${'a'.repeat(6_000)}` });
    expect(output).toContain('Buy this');
    expect(output).toMatch(/^Address: .{1000,2100}…$/m);
    expect(output).toMatch(/^Title: T{200,300}…$/m);
    const { output: before } = await run(api, session, 'browser_open', { url: `${url}/opens-endless` });
    expect((await run(api, session, 'browser_click', { site, ...control(before, 'Open') })).output).toContain('The page is still loading.');
  });

  it('presses a control that is nested in another only when the user approved that one', async ({ expect }) => {
    const { api, url, site } = await startBrowsing();
    const session = await Session.create(api);
    const { output } = await run(api, session, 'browser_open', { url: `${url}/nested` });
    const refused = await run(api, session, 'browser_click', { site, ...control(output, 'Read more') });
    expect(refused).toMatchObject({ status: 'error', output: expect.stringContaining('something else on the page covers') });
    expect((await run(api, session, 'browser_read', {})).output).toContain('Title: Nested');
  });

  it('says when the last page closed itself, and opens the next one', async ({ expect }) => {
    const { api, url, site } = await startBrowsing();
    const session = await Session.create(api);
    const { output } = await run(api, session, 'browser_open', { url: `${url}/opener` });
    const popup = await run(api, session, 'browser_click', { site, ...control(output, 'Open') });
    expect(popup.output).toContain('Title: Popup');
    const alone = await run(api, session, 'browser_open', { url: `${url}/closes-itself` });
    expect(await run(api, session, 'browser_click', { site, ...control(alone.output, 'Leave') })).toEqual(expect.objectContaining({ status: 'ok', output: expect.stringContaining('No page is open now.') }));
    expect((await run(api, session, 'browser_open', { url })).output).toContain('Title: Shop');
  });

  it('hides a saved secret that a page shows', async ({ expect }) => {
    const home = makeHome({ browser: { path: program ?? '' } }, { SHOP: 'apples-and-pears-9' });
    const { api } = await startInProcess(home, undefined, { isBrowsable: isTestSite });
    const { url } = await startSite();
    const session = await Session.create(api);
    const { output } = await run(api, session, 'browser_open', { url: `${url}/echo?key=apples-and-pears-9` });
    expect(output).toContain('/echo');
    expect(JSON.stringify(await session.results())).not.toContain('apples-and-pears-9');
  });

  it('keeps a public page from reaching the local network through its images, frames, scripts and redirects', async ({ expect }) => {
    const { api, url } = await startBrowsing();
    const inside = await startSite('127.0.0.2');
    PAGES['/attack'] = `<title>Attack</title><img src="${inside.url}/img"><iframe src="${inside.url}/frame"></iframe>
      <script>fetch("${inside.url}/fetch", { mode: "no-cors" }).catch(() => {}); new WebSocket("ws://${inside.site}/socket"); navigator.sendBeacon("${inside.url}/beacon");</script>`;
    PAGES['/redirect'] = `<title>Redirect</title><script>location.href = "${inside.url}/redirect"</script>`;
    const session = await Session.create(api);
    expect((await run(api, session, 'browser_open', { url: `${url}/attack` })).output).toContain('Title: Attack');
    await run(api, session, 'browser_open', { url: `${url}/redirect` });
    expect(inside.connections()).toBe(0);
  });

  it('keeps WebRTC from going around the filter', async ({ expect }) => {
    const { api, url } = await startBrowsing();
    const inside = createSocket('udp4').bind(0, '127.0.0.1');
    await once(inside, 'listening');
    onFileFinished(async () => void inside.close());
    let packets = 0;
    inside.on('message', () => packets++);
    PAGES['/webrtc'] = `<title>Starting</title><script>const peer = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${inside.address().port}" }] });
      peer.onicegatheringstatechange = () => (document.title = 'Gathering ' + peer.iceGatheringState);
      peer.createDataChannel('x'); peer.createOffer().then((offer) => peer.setLocalDescription(offer));</script>`;
    const session = await Session.create(api);
    await run(api, session, 'browser_open', { url: `${url}/webrtc` });
    await until('WebRTC to give up', async () => packets > 0 || (await run(api, session, 'browser_read', {})).output.includes('Gathering complete'));
    expect(packets).toBe(0);
  });

  it('cannot reach this computer or the local network', async ({ expect }) => {
    const { api, url, visits } = await startBrowsing({}, {}, isBrowsable);
    const session = await Session.create(api);
    for (const address of [url, url.replace('127.0.0.1', 'localhost'), 'http://192.168.0.1/']) {
      expect(await run(api, session, 'browser_open', { url: address })).toMatchObject({ status: 'error', output: expect.stringContaining('not on the public internet') });
    }
    expect(visits).toEqual([]);
  });
});

describe('what the browser needs', () => {
  it('is not offered without a Chromium', async ({ expect }) => {
    const { api } = await startInProcess(makeHome({ browser: { path: '/missing/chromium' } }));
    const { tools } = await api.call<{ tools: { name: string }[] }>('GET', '/v1/tools');
    expect(tools.map(({ name }) => name).filter((name) => name.startsWith('browser_'))).toEqual([]);
  });

  it('refuses an idle time that is too long for a timer', ({ expect }) => {
    const idle = (idleMs: number) => () => loadConfig(makeHome({ browser: { idleMs } }).path);
    expect(idle(2_147_483_647)().browser.idleMs).toBe(2_147_483_647);
    expect(idle(2_147_483_648)).toThrow('idleMs');
  });

  /** Stands in for a Chromium that starts but does not do all that it is asked. */
  const startBrokenBrowser = async (script: string) => {
    const home = makeHome({ browser: { path: process.execPath } });
    const program = join(home.path, 'broken.cjs');
    writeFileSync(program, script);
    const { api, daemon } = await startInProcess(home, undefined, { browserArgs: [program] });
    const session = await Session.create(api);
    await session.post(call('browser_open', { url: 'http://127.0.0.1/' }));
    await session.decide((await session.settled()).approvals[0]?.callId ?? '', 'approve');
    return { daemon, session, profile: join(home.path, 'chromium-profile') };
  };
  const answering = (answer: string) => `
    const fs = require('node:fs');
    let unread = '';
    fs.createReadStream(null, { fd: 3 }).on('end', () => process.exit()).on('data', (chunk) => {
      const calls = (unread + chunk).split('\0');
      unread = calls.pop();
      for (const { id, method } of calls.map((text) => JSON.parse(text))) {
        const answer = method === 'Target.createBrowserContext' ? ${answer} : { result: {} };
        if (answer) fs.writeSync(4, JSON.stringify({ id, ...answer }) + '\0');
        else fs.writeFileSync('asked', '');
      }
    });`;

  it.for([
    ['Chromium never answers', "require('node:fs').writeFileSync('asked', ''); setTimeout(() => {}, 60_000)"],
    ['a Bot waits for its own context', answering('null')],
  ])('stops with agentd while %s', async ([, script = ''], { expect }) => {
    const { daemon, profile } = await startBrokenBrowser(script);
    await until('the browser to start', () => existsSync(join(profile, 'asked')));
    const start = Date.now();
    await daemon.stop();
    expect(Date.now() - start).toBeLessThan(10_000);
    expect(existsSync(profile)).toBe(false);
  });

  it('does not leave Chromium running when a Bot gets no context of its own', async ({ expect }) => {
    const { session, profile } = await startBrokenBrowser(answering("{ error: { code: -32000, message: 'no more contexts' } }"));
    await session.settled();
    expect((await session.results()).at(-1)).toMatchObject({ status: 'error', output: expect.stringContaining('no more contexts') });
    expect(existsSync(profile)).toBe(false);
  });

  it('waits for a Chromium helper to release the profile after the browser exits', async ({ expect }) => {
    const { session, profile } = await startBrokenBrowser("setInterval(() => { if (require('node:fs').existsSync('done')) process.exit() }, 20)");
    await until('the browser profile', () => existsSync(profile));
    const helper = spawn(process.execPath, ['-e', 'console.log(1); setTimeout(() => {}, 1800)'], { cwd: profile, windowsHide: true });
    await once(helper.stdout, 'data');
    writeFileSync(join(profile, 'done'), '');
    await session.settled();
    expect((await session.results()).at(-1)).toMatchObject({ status: 'error', output: expect.stringContaining('Chromium stopped') });
    expect(existsSync(profile)).toBe(false);
  });

  it('says why Chromium stopped, although a long stack trace follows', async ({ expect }) => {
    const script = `
      console.error('[7:7:1226/024640.1:FATAL:content/browser/zygote_host/zygote_host_impl_linux.cc:128] No usable sandbox! Update your kernel.');
      for (let i = 0; i < 200; i++) console.error('#' + i + ' 0x5597aaa5f412 base::debug::CollectStackTrace()');
      process.exitCode = 1;
    `;
    const { session } = await startBrokenBrowser(script);
    await session.settled();
    const { output } = (await session.results()).at(-1) ?? {};
    expect(output).toContain('Chromium stopped. It said: No usable sandbox! Update your kernel.');
    expect(output).not.toContain('CollectStackTrace');
  });

  it('counts the public addresses of this computer and its network as local', ({ expect }) => {
    const at = (cidr: string, family: 'IPv4' | 'IPv6') => ({ cidr, family, address: cidr.split('/')[0] ?? '', netmask: '', mac: '', internal: false, scopeid: 0 });
    const interfaces = { eth0: [at('8.8.4.10/24', 'IPv4'), at('2600:1f00::10/64', 'IPv6')] };
    const isAllowed = (address: string) => isBrowsable(address, interfaces);
    expect(['8.8.4.10', '8.8.4.200', '2600:1f00::99', '10.0.0.1'].map(isAllowed)).toEqual([false, false, false, false]);
    expect(['8.8.8.8', '2600:1f01::1'].map(isAllowed)).toEqual([true, true]);
  });

  it('refuses addresses that are not web pages, before anyone is asked', async ({ expect }) => {
    const { api } = await startInProcess(makeHome({ browser: { path: process.execPath } }));
    const session = await Session.create(api);
    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'chrome://version', 'http://user:pass@example.com/']) {
      expect((await session.send(call('browser_open', { url }))).approvals).toEqual([]);
    }
    expect((await session.results()).map(({ status }) => status)).toEqual(Array(4).fill('error'));
  });

  it('survives answers that Node reads but does not send on', async ({ expect }) => {
    let answer = '';
    const broken = createTcpServer((socket) => socket.on('error', () => {}).once('data', () => socket.end(answer)));
    broken.listen(0, '127.0.0.1');
    await once(broken, 'listening');
    const proxy = await startPublicProxy(isTestSite);
    onFileFinished(async () => {
      proxy.close();
      broken.close();
    });
    const ask = async () => {
      const path = `http://127.0.0.1:${(broken.address() as AddressInfo).port}/`;
      const request = httpRequest({ host: '127.0.0.1', port: new URL(proxy.url).port, path, agent: false }).end();
      const [response] = (await once(request, 'response')) as [IncomingMessage];
      return `${response.statusCode} ${await text(response)}`;
    };
    answer = 'HTTP/1.1 000 Odd\r\nContent-Length: 2\r\n\r\nhi';
    await expect(ask()).rejects.toThrow('socket hang up');
    answer = 'HTTP/1.1 200 OK\r\nTrailer: X-Sum\r\nContent-Length: 2\r\n\r\nhi';
    expect(await ask()).toBe('200 hi');
  });

  it('disconnects existing tunnels and rejects new traffic while a guest inspects a refusal', async ({ expect }) => {
    const { site } = await startSite();
    const proxy = await startPublicProxy(isTestSite);
    const open = () => {
      const socket = connect(Number(new URL(proxy.url).port), '127.0.0.1');
      socket.write(`CONNECT ${site} HTTP/1.1\r\nhost: ${site}\r\n\r\n`);
      return socket;
    };
    try {
      const existing = open();
      expect(String((await once(existing, 'data'))[0])).toContain('200 Connection Established');
      const closed = once(existing, 'close');
      proxy.disconnect();
      await closed;
      const next = open();
      let response = '';
      next.on('data', bytes => { response += String(bytes); });
      next.on('error', () => {});
      await new Promise<void>(resolve => next.once('close', () => resolve()));
      expect(response).toBe('');
    } finally {
      proxy.close();
    }
  });

  it('tunnels encrypted connections to allowed addresses only', async ({ expect }) => {
    const { site } = await startSite();
    const proxy = await startPublicProxy(isTestSite);
    onFileFinished(async () => proxy.close());
    const through = async (target: string) => {
      const socket = connect(Number(new URL(proxy.url).port), '127.0.0.1');
      let answer = '';
      socket.on('data', (chunk) => (answer += chunk.toString()));
      socket.on('error', () => {});
      socket.write(`CONNECT ${target} HTTP/1.1\r\nhost: ${target}\r\n\r\nGET /pears HTTP/1.1\r\nhost: ${target}\r\nconnection: close\r\n\r\n`);
      await once(socket, 'close');
      return answer;
    };
    expect(await through(site)).toContain('Pears cost 4 euros.');
    expect(await through(site.replace('127.0.0.1', '127.0.0.2'))).toBe('');
    expect(await through(site.replace('127.0.0.1', '[::1]'))).toBe('');
  });
});
