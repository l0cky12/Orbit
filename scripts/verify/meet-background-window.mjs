// Check that Chrome stays out of sight, waits for a person's click, and keeps reading captions while hidden.
// After npm run build, run on a Hyprland desktop with ORBIT_CHROMIUM pointing to Chrome for Testing or Chromium.
// A second Hyprland runs out of sight with no network. Only a local HTTPS fixture can receive traffic.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

if (!process.env.ORBIT_CHROMIUM) throw new Error('Set ORBIT_CHROMIUM to a browser with unpacked extension support');
const hyprctl = (...args) => execFileSync('hyprctl', args, { encoding: 'utf8', timeout: 3000 }).trim();
const evaluate = lua => assert.equal(hyprctl('eval', lua), 'ok');

if (process.argv[2] !== '--inside') {
  if (!process.env.HYPRLAND_INSTANCE_SIGNATURE) throw new Error('Run this check in a Hyprland session');
  const folder = mkdtempSync('/tmp/skydocked-hyprland-');
  try {
    evaluate(`hl.window_rule({ name = "skydocked-test-desktop", match = { class = "^aquamarine$" },
      workspace = "special:skydockedtest silent", no_initial_focus = true, render_unfocused = true, no_anim = true })`);
    const inner = join(folder, 'inner.sh');
    writeFileSync(inner, `"$CHECK_NODE" "$CHECK_SCRIPT" --inside "$CHECK_DIST" > '${folder}/output' 2>&1; echo $? > '${folder}/status'
      hyprctl eval 'hl.dispatch(hl.dsp.exit())'`);
    writeFileSync(join(folder, 'hyprland.lua'), `hl.on("hyprland.start", function() hl.exec_cmd("sh ${inner}") end)`);
    spawnSync('bwrap', ['--unshare-net', '--bind', '/', '/', '--dev-bind', '/dev', '/dev', '--perms', '1777', '--tmpfs', '/tmp/.X11-unix', '--',
      'Hyprland', '--config', join(folder, 'hyprland.lua')], {
      stdio: 'ignore', timeout: 90_000, env: { ...process.env, DISPLAY: '', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent/orbit-tests',
        CHECK_NODE: process.execPath, CHECK_SCRIPT: resolve(process.argv[1]), CHECK_DIST: resolve(process.argv[2] ?? 'dist') },
    });
    if (existsSync(join(folder, 'output'))) process.stdout.write(readFileSync(join(folder, 'output')));
    process.exitCode = existsSync(join(folder, 'status')) ? Number(readFileSync(join(folder, 'status'), 'utf8')) : 1;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
} else await inside();

async function inside() {
  assert.deepEqual(Object.keys(networkInterfaces()), ['lo'], 'The fixture requires an isolated loopback network');
  const { meetBrowser } = await import(pathToFileURL(join(process.argv[3], 'meet/browser.js')));
  const home = mkdtempSync('/tmp/skydocked-background-');
  const openssl = (...args) => execFileSync('openssl', args, { cwd: home, stdio: 'ignore' });
  const read = file => readFileSync(join(home, file));
  const events = [];
  let page;
  let tab;
  let server;
  const mine = () => JSON.parse(hyprctl('clients', '-j')).find(entry => entry.class.startsWith('skydocked-meet-'));
  const active = () => JSON.parse(hyprctl('activewindow', '-j')).class;
  const until = async (what, check) => {
    for (let i = 0; i < 100; i++) {
      if (await check()) return;
      await delay(100);
    }
    assert.fail('Timed out: ' + what + ', got ' + events.join(' '));
  };
  const state = async expected => {
    let screen;
    await until(expected, async () => (screen = await tab.read(AbortSignal.timeout(3000))).state === expected || screen.prompt === expected);
    return screen;
  };
  try {
    openssl('req', '-new', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '1', '-subj', '/CN=Local Meet Fixture',
      '-addext', 'basicConstraints=critical,CA:TRUE', '-keyout', 'ca.key', '-out', 'trusted-ca.pem');
    openssl('req', '-new', '-newkey', 'rsa:2048', '-noenc', '-subj', '/CN=meet.google.com', '-keyout', 'leaf.key', '-out', 'leaf.csr');
    writeFileSync(join(home, 'leaf.ext'), 'subjectAltName=DNS:meet.google.com\nextendedKeyUsage=serverAuth\n');
    openssl('x509', '-req', '-in', 'leaf.csr', '-CA', 'trusted-ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '1', '-extfile', 'leaf.ext', '-out', 'leaf.pem');
    server = createServer({ cert: read('leaf.pem'), key: read('leaf.key') }, (request, response) => {
      events.push(request.url);
      if (request.url.includes('ResolveMeetingSpace')) return response.writeHead(403).end();
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(request.url === '/abc-defg-hij?hl=en' ? page : '');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const browser = meetBrowser({
      home, program: () => null, guestProgram: process.env.ORBIT_CHROMIUM, args: [], logger: console, isAllowed: () => false,
      route: ({ host, port }) => {
        if (host !== 'meet.google.com' || port !== 443) throw new Error('Offline test');
        return connect(server.address().port, '127.0.0.1');
      },
    });
    assert.equal(browser.canHideGuest, true);
    const avatarFrame = Buffer.alloc(640 * 360 * 3 / 2, 128).toString('base64');
    const open = async html => {
      events.length = 0;
      page = '<!doctype html><title>Meet</title><body>' + html;
      tab = await browser.open('fixture', { name: 'Pip', code: 'abc-defg-hij', signedIn: false, replies: false, entry: 'assistedBackground', avatarFrame }, AbortSignal.timeout(25_000));
      assert.equal(mine().workspace.name, 'special:skydocked');
      assert.equal(tab.privateTab.visible, false);
      assert.notEqual(active(), mine().class);
    };
    const control = action => tab.privateTab.control(action, AbortSignal.timeout(3000));
    const close = async () => {
      await tab.close();
      tab = undefined;
      await until('the window to close', () => !mine());
      assert.deepEqual(readdirSync(join(home, 'google-meet', 'guests')), []);
    };

    // The page draws captions from animation frames, so this fails if the desktop or Chrome stops drawing the hidden window.
    await open(`<style>button { position: fixed; top: 20%; left: 0; width: 100%; height: 80% }</style>
      <input placeholder="Your name"><button>Ask to join</button><script>
      const ask = document.querySelector('button');
      ask.onclick = event => {
        fetch('/knock-' + event.isTrusted + '-' + navigator.webdriver + '-' + (document.querySelector('input').value === 'Pip (AI Bot) - transcribing'));
        document.body.innerHTML = '<h1>Your request to join has been sent</h1><button>Leave call</button>';
        setTimeout(() => {
          document.body.innerHTML = '<button>Leave call</button><button aria-label="Turn off captions"></button>' +
            '<div role="region" aria-label="Captions"></div>';
          let frames = 0;
          (function draw() {
            if (++frames % 30 === 0) document.querySelector('[role=region]').innerHTML =
              '<div data-caption-id="' + frames + '"><span data-caption-text>Frame ' + frames + '.</span></div>';
            requestAnimationFrame(draw);
          })();
        }, 1500);
      };
    </script>`);
    await state('ready');
    await delay(1500);
    assert.equal((await tab.read(AbortSignal.timeout(3000))).prompt, 'ready');
    assert(!events.some(url => url.startsWith('/knock')), 'The Bot must leave Join to the user');
    assert.deepEqual(await control('popOut'), { visible: true });
    await until('focus on Meet', () => active() === mine().class);
    assert(!mine().workspace.name.startsWith('special:'));
    await delay(500);
    const { at, size, class: name } = mine();
    evaluate(`hl.dispatch(hl.dsp.cursor.move({ x = ${at[0] + Math.round(size[0] / 2)}, y = ${at[1] + Math.round(size[1] * 0.7)} }))`);
    await delay(200);
    evaluate(`hl.dispatch(hl.dsp.send_shortcut({ mods = "", key = "mouse:272", window = "class:^${name}$" }))`);
    await state('waiting');
    assert.equal(mine().workspace.name, 'special:skydocked');
    assert.equal(tab.privateTab.visible, false);
    await state('live');
    const heard = new Set();
    await until('captions from the hidden window', async () => {
      for (const { text } of (await tab.read(AbortSignal.timeout(3000))).captions) heard.add(text);
      return heard.size >= 4;
    });
    // Only the first admission puts the window away. After that the user decides.
    await control('popOut');
    await state('live');
    assert(!mine().workspace.name.startsWith('special:'));
    assert.deepEqual(await control('dock'), { visible: false });
    await close();
    assert.deepEqual(events.filter(url => url.startsWith('/knock')), ['/knock-true-false-true']);

    // A refusal stays hidden until the user asks to read it, and never submits.
    await open(`<script>fetch('/$rpc/google.rtc.meetings.v1.MeetingSpaceService/ResolveMeetingSpace').then(() => {
      document.body.innerHTML = '<input placeholder="Your name"><button onclick="fetch(&quot;/knock&quot;)">Ask to join</button>';
    });</script>`);
    assert.equal((await state('no_guest_entry')).lookupStatus, 403);
    assert.deepEqual(await control('popOut'), { visible: true });
    await close();
    assert(!events.includes('/knock'));
    console.log('Passed: Chrome opened out of sight, waited for a real click, hid again and kept reading captions.');
  } finally {
    await tab?.close();
    server?.closeAllConnections();
    server?.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}
