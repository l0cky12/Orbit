// After npm run build, run with ORBIT_CHROMIUM pointing to Chrome for Testing or Chromium.
// This test opens a private virtual display. Only a local HTTPS fixture can receive traffic.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';

if (!process.env.ORBIT_CHROMIUM) throw new Error('Set ORBIT_CHROMIUM to a browser with unpacked extension support');
if (process.argv[2] !== '--virtual') {
  // Keep the entire fixture offline even if a browser starts before its proxy is active.
  execFileSync('bwrap', ['--unshare-net', '--bind', '/', '/', '--dev-bind', '/dev', '/dev', '--',
    'xvfb-run', '-a', '-s', '-screen 0 1440x1000x24 -nolisten tcp', process.execPath, process.argv[1], '--virtual', resolve(process.argv[2] ?? 'dist')], {
    env: { ...process.env, WAYLAND_DISPLAY: '', XDG_SESSION_TYPE: 'x11', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent/orbit-tests' }, stdio: 'inherit',
  });
  process.exit(0);
}
assert.deepEqual(Object.keys(networkInterfaces()), ['lo'], 'The fixture requires an isolated loopback network');
const built = file => import(pathToFileURL(join(process.argv[3], file)));
const { meetBrowser } = await built('meet/browser.js');
const home = mkdtempSync('/tmp/skydocked-window-');
const guests = join(home, 'google-meet', 'guests');
const openssl = (...args) => execFileSync('openssl', args, { cwd: home, stdio: 'ignore' });
const read = (file) => readFileSync(join(home, file));
const title = 'Guest-test-' + randomUUID();
const events = [];
const network = [];
const steps = new Map();
const slowLookup = Promise.withResolvers();
const refusalShown = Promise.withResolvers();
let page;
let redirect;
let electronPage;
let disclosed;
let tab;
let server;
let interrupt;
let fixture = 0;
try {
  openssl('req', '-new', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '1', '-subj', '/CN=Local Meet Fixture',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-keyout', 'ca.key', '-out', 'trusted-ca.pem');
  openssl('req', '-new', '-newkey', 'rsa:2048', '-noenc', '-subj', '/CN=meet.google.com', '-keyout', 'leaf.key', '-out', 'leaf.csr');
  writeFileSync(join(home, 'leaf.ext'), 'subjectAltName=DNS:meet.google.com\nextendedKeyUsage=serverAuth\n');
  openssl('x509', '-req', '-in', 'leaf.csr', '-CA', 'trusted-ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '1', '-extfile', 'leaf.ext', '-out', 'leaf.pem');
  server = createServer({ cert: read('leaf.pem'), key: read('leaf.key') }, (request, response) => {
    events.push(request.url);
    if (request.url === '/abc-defg-hij?hl=en') {
      electronPage = /Electron\//.test(request.headers['user-agent']);
      disclosed = request.headers['user-agent'].includes('SkydockedMeetBot/1.0');
      if (redirect) return response.writeHead(302, { Location: redirect }).end();
    }
    const step = steps.get(request.url);
    if (step) return void step.promise.then((status = 200) => response.writeHead(status).end());
    if (request.url === '/cacheable') return response.writeHead(200, { 'Cache-Control': 'private, max-age=600' }).end('fixture');
    if (request.url.endsWith('?private=error')) return response.destroy();
    if (request.url === '/slow-read') interrupt.abort();
    if (request.url === '/refusal-shown') refusalShown.resolve(true);
    if (request.url.endsWith('?private=stalled')) return void response.writeHead(403).flushHeaders();
    if (request.url.endsWith('?private=slow')) {
      response.writeHead(403).write('Refused');
      return void slowLookup.promise.then(() => response.end(' details'));
    }
    if (request.url.endsWith('?private=forbidden')) return response.writeHead(403).end('Private refusal details');
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(request.url === '/abc-defg-hij?hl=en' ? page : '');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const mockSpeech = join(home, 'mock-speech');
  writeFileSync(mockSpeech, `#!${process.execPath}
    const sound = require('node:fs').readFileSync(0);
    if (sound.toString('ascii', 0, 4) !== 'RIFF' || sound.readUInt32LE(24) !== 16000 ||
        sound.readUInt32LE(40) !== sound.length - 44 || !sound.subarray(44).some(Boolean)) process.exit(1);
    console.log('We agreed to release on Friday.');
  `, { mode: 0o700 });
  const browser = meetBrowser({
    guestSpeech: process.env.ORBIT_MEET_WHISPER_MODEL
      ? { program: '/usr/bin/whisper-cli', model: process.env.ORBIT_MEET_WHISPER_MODEL }
      : { program: mockSpeech, model: 'offline' },
    home, program: () => null, guestProgram: process.env.ORBIT_CHROMIUM, guestElectron: process.env.ORBIT_MEET_ELECTRON,
    args: [], logger: {
      info(message, fields) {
        if (message === 'Google Meet guest network') network.push(fields);
        else console.info(message, fields);
      },
      error: console.error,
    }, isAllowed: () => false,
    route: ({ host, port }) => {
      if (host !== 'meet.google.com' || port !== 443) throw new Error('Offline test');
      return connect(server.address().port, '127.0.0.1');
    },
  });
  const wait = async (state, prompt) => {
    const signal = AbortSignal.timeout(12_000);
    let value;
    for (let i = 0; i < 45; i++) {
      value = await tab.read(signal).catch(cause => {
        throw new Error('Guest fixture ' + fixture + ' failed while waiting for ' + state, { cause });
      });
      if (value.state === state && (!prompt || value.prompt === prompt)) return value;
      if (value.state === 'login') assert.fail('Expected ' + state + ', got login');
      await delay(100);
    }
    assert.fail('Fixture ' + fixture + ' expected ' + state + ', got ' + value.state + ', local requests ' + events.length);
  };
  let automatic;
  const open = async (html, replies = false, entry = 'manual', avatarFrame) => {
    automatic = entry === 'automatic' || entry === 'integrated';
    electronPage = undefined;
    fixture++;
    events.length = network.length = 0;
    page = '<!doctype html><title>' + title + '</title><body>' + html;
    tab = await browser.open('fixture', { name: 'Pip', code: 'abc-defg-hij', signedIn: false, replies, entry, avatarFrame }, AbortSignal.timeout(25_000))
      .catch(cause => { throw new Error('Could not start guest fixture ' + fixture, { cause }); });
  };
  const close = async () => {
    const final = await tab.close();
    tab = undefined;
    assert.deepEqual(readdirSync(guests), []);
    assert.equal(events.filter(url => url.startsWith('/abc-defg-hij')).length, 1);
    assert.equal(electronPage, !!process.env.ORBIT_MEET_ELECTRON && automatic);
    assert.equal(disclosed, electronPage);
    return final;
  };
  const x = (...args) => execFileSync('xdotool', args, { timeout: 3000, encoding: 'utf8' }).trim();
  const focusWindow = () => {
    const win = x('search', '--onlyvisible', '--name', title);
    assert.match(win, /^\d+$/);
    x('windowfocus', '--sync', win);
    assert.equal(x('getwindowfocus'), win);
    return win;
  };
  const lookup = '/$rpc/google.rtc.meetings.v1.MeetingSpaceService/ResolveMeetingSpace';
  if (process.env.ORBIT_MEET_ELECTRON) {
    // Reuse cacheable assets within one integrated session only. The
    // standalone window remains a control with the HTTP cache disabled.
    for (const entry of ['integrated', 'integrated', 'automatic']) {
      await open(`<script>
        (async () => {
          if (navigator.webdriver !== true || document.cookie) return;
          document.cookie = 'fixture=temporary; Secure';
          for (let i = 0; i < 2; i++) await (await fetch('/cacheable')).text();
          document.body.innerHTML = '<h1>Your browser is not supported</h1>';
        })();
      </script>`, false, entry);
      await wait('unsupported');
      await close();
      assert.equal(events.filter(url => url === '/cacheable').length, entry === 'integrated' ? 1 : 2);
      assert.deepEqual(network, [{ stage: 'document', status: 200 }]);
    }
    await open(`<script>
      fetch('${lookup}?private=error', { method: 'POST' }).catch(() => {
        document.body.innerHTML = '<h1>You can’t join this video call</h1><button>Return to home screen</button>';
      });
    </script>`, false, 'integrated');
    assert.deepEqual(await wait('no_guest_entry'), { state: 'no_guest_entry' });
    assert.deepEqual(network, [{ stage: 'document', status: 200 }, { stage: 'lookup', failure: 'connection' }]);
    await close();
  }
  // Chrome observes a completed lookup. Electron can also stop while the
  // denial body is still streaming. Neither may interact with a stale form.
  for (const outcome of process.env.ORBIT_MEET_ELECTRON ? ['stalled', 'forbidden'] : ['forbidden']) {
    await open(`<script>
      fetch('${lookup}?private=${outcome}').then(response => ${outcome === 'stalled' ? 'undefined' : 'response.text()'}).then(() => {
        document.body.innerHTML = '<input placeholder="Your name" oninput="fetch(&quot;/filled&quot;)"><button onclick="fetch(&quot;/knock&quot;)">Ask to join</button>';
        fetch('/stale-form');
      });
    </script>`, false, 'automatic');
    for (let i = 0; i < 50 && !events.includes('/stale-form'); i++) await delay(100);
    assert(events.includes('/stale-form'));
    assert.deepEqual(await tab.read(AbortSignal.timeout(3000)), { state: 'no_guest_entry', lookupStatus: 403 });
    await close();
    assert(!events.includes('/filled') && !events.includes('/knock'));
    assert.equal(events.filter(url => url.startsWith(lookup)).length, 1);
  }
  // Check actual pixels, not just permission state or command-line flags.
  const pixels = Buffer.alloc(640 * 360 * 3 / 2);
  pixels.fill(81, 0, 640 * 360);
  pixels.fill(90, 640 * 360, 640 * 360 * 5 / 4);
  pixels.fill(240, 640 * 360 * 5 / 4);
  const avatarFrame = pixels.toString('base64');
  // Black background, red body and a white eye patch. Exercise all three
  // planes through getUserMedia and observe a hop plus an independent glance.
  const layer = (area, y, u, v) => {
    const data = Buffer.alloc(area * 3, 255);
    data.fill(y, 0, area);
    data.fill(u, area, area * 5 / 4);
    data.fill(v, area * 5 / 4, area * 3 / 2);
    return data.toString('base64');
  };
  const animation = {
    background: Buffer.alloc(640 * 360 * 3 / 2, 128).fill(16, 0, 640 * 360).toString('base64'),
    body: layer(220 * 220, 81, 90, 240),
    eyes: { x: 38, y: 80, pixels: layer(144 * 60, 235, 128, 128) },
    poses: Array.from({ length: 120 }, (_, i) => ({
      x: 210, y: i % 16 < 8 ? 20 : 40, gazeX: i % 24 < 12 ? -10 : 10, gazeY: 0, eyeRows: 60,
    })),
  };
  const capture = entry => `
    <video muted autoplay></video>
    <script>
      (async () => {
        const mic = await navigator.permissions.query({ name: 'microphone' });
        const camera = await navigator.permissions.query({ name: 'camera' });
        await fetch('/access-' + mic.state + '-' + camera.state);
        if (mic.state !== 'denied') return;
        await navigator.mediaDevices.getUserMedia({ audio: true }).then(
          () => { throw new Error('Unexpected microphone'); },
          error => fetch('/mic-' + error.name));
        const stream = await navigator.mediaDevices.getUserMedia({ video: true });
        if (stream.getAudioTracks().length || stream.getVideoTracks().length !== 1) throw new Error('Unexpected tracks');
        const video = document.querySelector('video');
        video.srcObject = stream;
        await video.play();
        // Sample beyond the first six seconds too. A frozen last frame
        // or a stopped file source must fail the camera check.
        if (${entry === 'automatic'}) await new Promise(resolve => setTimeout(resolve, 6250));
        const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        ctx.canvas.width = 640;
        ctx.canvas.height = 360;
        const positions = new Set();
        const glances = new Set();
        for (let i = 0; i < 80 && (positions.size < 2 || glances.size < 2); i++) {
          await new Promise(resolve => video.requestVideoFrameCallback(resolve));
          ctx.drawImage(video, 0, 0, 640, 360);
          const [r,g,b] = ctx.getImageData(320, 70, 1, 1).data;
          if (r < 220 || g > 30 || b > 30) return fetch('/wrong-pixel-' + [r,g,b].join('-'));
          positions.add(ctx.getImageData(320, 30, 1, 1).data[0] > 200);
          glances.add(ctx.getImageData(248, 140, 1, 1).data[1] > 200);
        }
        if (positions.size !== 2 || glances.size !== 2) return fetch('/frozen-avatar');
        stream.getTracks().forEach(track => track.stop());
        await fetch('/avatar-frames');
      })().catch(error => fetch('/avatar-error-' + error.name));
    </script>`;
  for (const entry of ['automatic', 'assisted', 'manual']) {
    await open(`
      <input placeholder="Your name"><button onclick="fetch('/knock')">Ask to join</button>
      <button id="camera" aria-label="Turn on camera (Ctrl + E)" onclick="
        fetch('/camera-click');
        this.ariaLabel = 'Turn off camera';
        setTimeout(() => this.ariaLabel = 'Turn on camera', 50);
      "></button>
      <button onclick="fetch('/mic-click')">Turn on microphone</button>
      ${capture(entry)}`, false, entry, animation);
    const state = entry === 'automatic' ? 'requesting' : 'guest_window';
    const prompt = entry === 'automatic' ? undefined : entry === 'manual' ? 'name' : 'ready';
    await wait(state, prompt);
    for (let i = 0; i < 130 && !events.includes('/avatar-frames'); i++) await delay(100);
    await wait(state, prompt);
    assert(events.includes('/access-denied-granted') && events.includes('/mic-NotAllowedError') &&
      events.includes('/avatar-frames') && !events.includes('/mic-click'), events.join(', '));
    assert.equal(events.filter(event => event === '/camera-click').length, 1);
    assert.equal(events.filter(event => event === '/knock').length, entry === 'automatic' ? 1 : 0);
    await close();
  }
  await open(`
    <div role="dialog"><button onclick="fetch('/disabled-video');this.parentNode.remove()">Continue without microphone and camera</button></div>
    <input placeholder="Your name"><button>Ask to join</button>`, false, 'assisted', avatarFrame);
  await wait('guest_window', 'media');
  await wait('guest_window', 'media');
  assert(!events.includes('/disabled-video'));
  await close();
  // The owner can switch off an initially active camera before the name
  // field appears. The next read must not switch it back on.
  await open(`
    <input hidden placeholder="Your name"><button>Ask to join</button>
    <button style="position:fixed;inset:15%" aria-label="Turn off camera" onclick="
      fetch('/toggle');
      this.ariaLabel = 'Turn on camera';
      document.querySelector('input').hidden = false;
    "></button>`, false, 'manual', avatarFrame);
  await wait('guest_window', 'loading');
  x('mousemove', '--window', focusWindow(), '500', '450', 'click', '1');
  await wait('guest_window', 'name');
  await wait('guest_window', 'name');
  assert.equal(events.filter(event => event === '/toggle').length, 1);
  await close();
  console.info('Isolated avatar bounce, gaze and denied microphone verified');
  // Test the read-only mount after its temporary pathname is removed.
  // A static idle pose makes movement impossible without fresh captions.
  const pack = value => deflateSync(Buffer.from(value, 'base64')).toString('base64');
  const rest = { x: 420, y: 76, gazeX: 0, gazeY: 0, eyeRows: 120 };
  const hd = {
    hd: true, background: pack(Buffer.alloc(1280 * 720 * 3 / 2, 128).fill(16, 0, 1280 * 720)),
    body: pack(layer(440 * 440, 81, 90, 240)),
    eyes: { x: 76, y: 160, pixels: pack(layer(288 * 120, 235, 128, 128)) },
    poses: Array(180).fill(rest), reaction: Array(60).fill({ ...rest, x: 470, y: 30, gazeX: 24 }),
  };
  const startCues = Promise.withResolvers();
  steps.set('/start-cues', startCues);
  await open(`
    <main><input placeholder="Your name"><button>Ask to join</button></main>
    <video muted autoplay></video>
    <script>
      const main = document.querySelector('main');
      main.querySelector('button').onclick = () => {
        main.innerHTML = '<button>Leave call</button><button>Turn off captions</button>' +
          '<div role="region" aria-label="Captions"></div>';
      };
      function speak(name) {
        main.querySelector('[role=region]').insertAdjacentHTML('beforeend',
          '<div data-caption-id><b data-speaker>' + name + '</b><span data-caption-text>Hello ' + name + '</span></div>');
      }
      (async () => {
        const mic = await navigator.permissions.query({name: 'microphone'});
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {width: {ideal: 1280}, height: {ideal: 720}, frameRate: {ideal: 30}},
        });
        const video = document.querySelector('video');
        video.srcObject = stream;
        await video.play();
        const {frameRate} = stream.getVideoTracks()[0].getSettings();
        await fetch('/hd-' + [video.videoWidth,video.videoHeight,frameRate,mic.state,stream.getAudioTracks().length].join('-'));
        const ctx = document.createElement('canvas').getContext('2d', {willReadFrequently: true});
        ctx.canvas.width = 1280;
        ctx.canvas.height = 720;
        const red = (x,y) => ctx.getImageData(x,y,1,1).data[0] > 200;
        const white = x => ctx.getImageData(x,220,1,1).data[1] > 200;
        let stage = 0;
        while (stage < 3) {
          await new Promise(resolve => video.requestVideoFrameCallback(resolve));
          ctx.drawImage(video,0,0);
          if (stage === 0 && main.querySelector('[role=region]') && red(440,400) && !red(890,90)) {
            await fetch('/start-cues');
            speak('Jo');
            stage++;
          } else if (stage === 1 && red(890,90) && white(580) && !white(550)) {
            await fetch('/hd-right');
            speak('Ana');
            stage++;
          } else if (stage === 2 && red(380,90) && white(430)) {
            await fetch('/hd-left');
            stage++;
          }
        }
        stream.getTracks().forEach(track => track.stop());
      })().catch(error => fetch('/hd-error-' + error.name));
    </script>`, false, process.env.ORBIT_MEET_ELECTRON ? 'integrated' : 'automatic', hd);
  assert.deepEqual((await wait('live')).captions, []);
  startCues.resolve();
  // Both gestures must be visible before the next transcript poll.
  for (let i = 0; i < 60 && !events.includes('/hd-left'); i++) await delay(100);
  const speakers = (await wait('live')).captions.map(caption => caption.speaker);
  assert.deepEqual(events.filter(url => url.startsWith('/hd-')), ['/hd-1280-720-30-denied-0', '/hd-right', '/hd-left']);
  assert.deepEqual(speakers, ['Jo', 'Ana']);
  await close();
  console.info('Isolated HD camera and turns toward two caption speakers verified');
  // A user can interact with a visible automatic window between two reads.
  // Neither that nor a second press on an unchanged form may send a second knock.
  for (const submit of ['auto', 'click', 'enter', 'enter-again', 'disabled']) {
    const autoJoin = submit === 'auto';
    await open(`
      <style>input,button { position:fixed; top:30%; height:50%; width:40% }button { left:50% }</style>
      <form onsubmit="return false"><input placeholder="Your name"><button ${submit === 'disabled' ? 'disabled' : ''}>Ask to join</button></form>
      <script>
        const field = document.querySelector('input');
        field.onkeyup = event => {
          if (event.key === 'Enter') document.querySelector('button').disabled = false;
        };
        document.querySelector('button').onclick = () => fetch('/knock-' + (field.value === 'Pip (AI Bot) - transcribing'));
      </script>`, false, autoJoin ? 'automatic' : 'manual');
    await wait(autoJoin ? 'opening' : 'guest_window', 'name');
    const win = focusWindow();
    const click = (left) => x('mousemove', '--window', win, left, '450', 'click', '1');
    if (autoJoin) {
      click('750');
    } else {
      click('180');
      x('type', '--delay', '5', 'Pip (AI Bot) - transcribing');
      if (submit === 'disabled') {
        x('key', 'Return');
        assert.equal((await tab.read(AbortSignal.timeout(2000))).state, 'guest_window');
        assert(!events.some(url => url.startsWith('/knock')));
      }
      if (submit.startsWith('enter')) x('key', 'Return');
      else click('750');
    }
    await wait('requesting');
    if (submit === 'enter-again') x('key', 'Return');
    click('750');
    click('180');
    x('key', 'ctrl+a');
    x('type', '--delay', '5', 'Other');
    assert.equal((await tab.read(AbortSignal.timeout(2000))).state, 'wrong_guest');
    await delay(200);
    await close();
    assert.deepEqual(events.filter(url => url.startsWith('/knock')), ['/knock-true']);
  }
  if (process.env.ORBIT_MEET_ELECTRON) {
    // The only audio source is an in-page synthetic MediaStream. With
    // ORBIT_MEET_WHISPER_MODEL, run the installed offline recognizer too.
    const voice = process.env.ORBIT_MEET_WHISPER_MODEL
      ? execFileSync('espeak-ng', ['-s', '143', '--stdout', 'We agreed to release the new version on Friday. Joe will send the checklist.']).toString('base64')
      : '';
    const startVoice = Promise.withResolvers();
    const holdVoice = Promise.withResolvers();
    steps.set('/start-voice', startVoice);
    steps.set('/hold-voice', holdVoice);
    await open(`
      <input placeholder="Enter your name"><button>Ask to join</button>
      <script>
        document.querySelector('button').onclick = async () => {
          document.body.innerHTML = '<button>Leave call</button><button>Share screen</button><audio autoplay></audio>';
          const context = new AudioContext();
          const out = context.createMediaStreamDestination();
          document.querySelector('audio').srcObject = out.stream;
          await context.resume();
          const video = document.createElement('video');
          video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 } });
          await video.play();
          const ctx = document.createElement('canvas').getContext('2d', {willReadFrequently: true});
          ctx.canvas.width = 1280;
          ctx.canvas.height = 720;
          const reacted = () => {
            ctx.drawImage(video,0,0);
            return ctx.getImageData(890,90,1,1).data[0] > 200;
          };
          await fetch('/start-voice');
          if (reacted()) return fetch('/early-voice');
          const voice = '${voice}';
          const node = voice ? context.createBufferSource() : context.createOscillator();
          if (voice) node.buffer = await context.decodeAudioData(Uint8Array.from(atob(voice), c => c.charCodeAt(0)).buffer);
          node.connect(out);
          node.start();
          if (!voice) node.stop(context.currentTime + 1.25);
          while (!reacted()) await new Promise(resolve => video.requestVideoFrameCallback(resolve));
          await fetch('/voice-dance');
          video.srcObject.getTracks().forEach(track => track.stop());
          await fetch('/hold-voice');
          document.body.insertAdjacentHTML('beforeend', '<h1>You are in the waiting room</h1>');
        };
      </script>`, false, 'automatic', hd);
    assert.equal((await wait('live')).localSpeech, undefined);
    const win = focusWindow();
    const consent = () => x('mousemove', '--window', win, '1100', '24', 'click', '1');
    consent();
    const waitSpeech = async (check, reason) => {
      for (let i = 0; i < 100; i++) {
        const screen = await wait('live');
        assert(!('pcm' in screen));
        assert.notEqual(screen.localSpeech, 'failed');
        if (check(screen)) return screen;
        await delay(150);
      }
      assert.fail(reason);
    };
    await waitSpeech(view => view.localSpeech === 'active', 'Speech did not start after consent');
    for (let i = 0; i < 30 && !events.includes('/start-voice'); i++) await delay(50);
    assert(events.includes('/start-voice'), events.join(', '));
    startVoice.resolve();
    // No read means no audio chunk can have reached the recognizer yet.
    for (let i = 0; i < 40 && !events.includes('/voice-dance'); i++) await delay(50);
    assert(events.includes('/voice-dance') && !events.includes('/early-voice'), events.join(', '));
    const spoken = await waitSpeech(view => view.captions.length, 'No local transcript');
    assert.match(spoken.captions[0].text, /Friday/i);
    assert.equal(spoken.captions[0].speaker, '');
    assert(spoken.captions[0].id < 0);
    consent();
    await waitSpeech(view => !view.localSpeech && !view.enabled, 'Speech continued after consent was withdrawn');
    consent();
    await waitSpeech(view => view.localSpeech === 'active', 'Local speech did not resume');
    holdVoice.resolve();
    const held = await wait('waiting');
    assert(!('pcm' in held) && !('localSpeech' in held));
    assert.deepEqual((await close()).captions, []);
    console.log('Verified local speech, consent withdrawal and pause on hold with ' + (voice ? 'whisper.cpp.' : 'a simulated recognizer.'));
    // Exercise the first navigation of fresh in-memory sessions. A late proxy
    // setting used to miss the fixture intermittently.
    const starts = Number(process.env.ORBIT_MEET_STARTUP_CHECKS ?? 1);
    assert(Number.isSafeInteger(starts) && starts >= 1 && starts <= 100);
    for (let i = 0; i < starts; i++) {
      await open('<h1>Your browser is not supported</h1>', false, 'automatic');
      await wait('unsupported');
      await close();
    }
    console.log('Verified the local route on ' + starts + ' fresh Electron session(s).');
    for (const [target, state] of [['https://accounts.google.com/', 'login'], ['/xyz-abcd-efg', 'redirect']]) {
      redirect = target;
      await open('', false, 'automatic');
      assert.equal((await wait(state)).state, state);
      await close();
      assert(!events.includes(target));
      redirect = undefined;
    }
    // Only the main document's own lookup can stop a pending guest. An
    // unrelated frame and a lookup after submission cannot undo a request.
    await open(`<iframe srcdoc="<script>fetch('${lookup}?private=forbidden').then(() => parent.postMessage('done', '*'))</script>"></iframe>
      <script>
        addEventListener('message', () => {
          document.body.innerHTML = '<input placeholder="Your name"><button>Ask to join</button>';
          document.querySelector('button').onclick = async () => {
            await fetch('/knock');
            await fetch('${lookup}?private=forbidden');
            document.body.innerHTML = '<h1>Waiting for the host</h1>';
          };
        });
      </script>`, false, 'integrated');
    await wait('waiting');
    await close();
    assert.equal(events.filter(url => url === '/knock').length, 1);
    // Keep the page out of Node, deny popups and stop on a reload or a
    // change of meeting. No new navigation can submit a second request.
    for (const navigation of ['location.reload()', 'location.replace("/xyz-abcd-efg")']) {
      await open(`
        <input placeholder="Enter your name"><button>Ask to join</button>
        <script>
          if (typeof require !== 'undefined' || typeof process !== 'undefined' ||
              typeof ipcRenderer !== 'undefined' || document.cookie || localStorage.length) fetch('/unsafe');
          document.cookie = 'private=yes';
          localStorage.setItem('private', 'yes');
          document.querySelector('button').onclick = async () => {
            window.open('/popup');
            await fetch('/knock');
            ${navigation};
          };
        </script>`, false, 'automatic');
      await wait('window_closed');
      await close();
      assert.deepEqual(events.filter(url => ['/unsafe', '/popup', '/knock', '/xyz-abcd-efg'].includes(url)), ['/knock']);
    }
  }
  // The window has no DevTools keyboard channel. Use the visible captions
  // menu and never toggle translation, type into chat or reopen the menu.
  await open(`
    <input placeholder="Your name"><button id="ask">Ask to join</button>
    <script>
      document.querySelector('#ask').onclick = () => {
        document.body.innerHTML = '<button>Leave call</button>' +
          '<button id="menu" aria-haspopup="menu">Captions and translation</button>' +
          '<div role="menu" hidden><div role="menuitemcheckbox" aria-checked="false">Translated captions</div>' +
          '<div id="toggle" role="menuitemcheckbox" aria-checked="false">Turn on captions</div></div>' +
          '<textarea aria-label="Send a message">My draft</textarea>';
        const menu = document.querySelector('#menu');
        const field = document.querySelector('textarea');
        field.focus();
        field.oninput = () => fetch('/unexpected-input');
        menu.onclick = () => {
          fetch('/menu');
          menu.setAttribute('aria-expanded', 'true');
          document.querySelector('[role=menu]').hidden = false;
        };
        document.querySelector('[role=menuitemcheckbox]').onclick = () => fetch('/translation');
        document.querySelector('#toggle').onclick = () => {
          fetch('/cc');
          document.querySelector('[role=menu]').remove();
          menu.setAttribute('aria-expanded', 'false');
          document.body.insertAdjacentHTML('beforeend', '<div role="region" aria-label="Captions"><div data-caption-text>Friday.</div></div>');
        };
      };
    </script>`, false, 'automatic');
  await wait('requesting');
  const collected = [];
  for (let i = 0; i < 5; i++) {
    const screen = await wait('live');
    collected.push(...screen.captions.map(row => row.text));
  }
  await close();
  assert.deepEqual(collected, ['Friday.']);
  assert.deepEqual(events.filter(url => /^\/(menu|cc|translation|unexpected-input)$/.test(url)), ['/menu', '/cc']);
  await open(`
    <input placeholder="Your name"><button id="ask">Ask to join</button>
    <script>
      document.querySelector('#ask').onclick = () => {
        fetch('/knock');
        document.body.innerHTML = '<h1>Your request to join was denied</h1><button>Leave call</button><button>Cancel request</button>';
        for (const control of document.querySelectorAll('button')) control.onclick = () => fetch('/unexpected-action');
      };
    </script>`, false, 'automatic');
  await wait('denied');
  await close();
  assert.deepEqual(events.filter(url => url === '/knock' || url === '/unexpected-action'), ['/knock']);
  for (const entry of ['manual', 'assisted', 'automatic']) {
    await open(`<h1>You can’t join this video call</h1><button>Return to home screen</button>
      <button onclick="fetch('/unexpected-leave')">Leave call</button>`, false, entry);
    assert.deepEqual(await wait('no_guest_entry'), { state: 'no_guest_entry' });
    await close();
    assert(!events.includes('/unexpected-leave'), 'Interacted with a stale control after a pre-form refusal');
  }
  // fetch() can show the refusal as soon as response headers arrive. The
  // browser only publishes a resource timing once the body has finished.
  await open(`<script>
    fetch('${lookup}?private=slow').then(response => {
      document.body.innerHTML = '<h1>You can’t join this video call</h1><button>Return to home screen</button>';
      fetch('/refusal-shown');
      return response.text();
    });
  </script>`, false, 'automatic');
  assert.ok(await Promise.race([refusalShown.promise, delay(4000, false, { ref: false })]), 'Missing refusal');
  const refusal = tab.read(AbortSignal.timeout(3000));
  await delay(75);
  slowLookup.resolve();
  assert.deepEqual(await refusal, { state: 'no_guest_entry', lookupStatus: 403 });
  await close();
  assert.equal(events.filter(url => url.startsWith(lookup)).length, 1);
  // The refusal may already be behind the media dialog, or the lookup
  // may still be in flight when the Bot dismisses it. Both log "media".
  for (const [order, autoJoin] of [['complete', true], ['pending', true], ['complete', false], ['pending', false]]) {
    const resource = lookup + '?private=' + (order === 'complete' ? 'forbidden' : 'delayed');
    const held = Promise.withResolvers();
    if (order === 'pending') steps.set(resource, held);
    await open(`
      <style>#media { position:fixed; top:30%; height:50%; width:90% }</style>
      <div role="dialog"><button id="media" hidden>Continue without microphone and camera</button></div>
      <main aria-hidden="true"></main>
      <script>
        const media = document.querySelector('#media');
        const main = document.querySelector('main');
        const lookup = fetch(${JSON.stringify(resource)}).then(response => response.text()).then(() => {
          main.innerHTML = '<h1>You can’t join this video call</h1><button>Return to home screen</button>';
        });
        media.onclick = event => {
          if (event.isTrusted !== ${!autoJoin}) return;
          media.parentNode.remove();
          main.removeAttribute('aria-hidden');
        };
        (${order === 'complete'} ? lookup : fetch('/started')).then(() => media.hidden = false);
      </script>`, false, autoJoin ? 'automatic' : 'manual');
    const earlyStop = order === 'complete';
    if (!earlyStop) {
      await wait(autoJoin ? 'opening' : 'guest_window', 'media');
      if (!autoJoin) x('mousemove', '--window', focusWindow(), '400', '450', 'click', '1');
    }
    held.resolve(403);
    assert.deepEqual(await wait('no_guest_entry'), { state: 'no_guest_entry', lookupStatus: 403, ...(!earlyStop && { lookupAtMedia: order }) });
    await close();
    if (process.env.ORBIT_MEET_ELECTRON && autoJoin) {
      assert.deepEqual(network, [{ stage: 'document', status: 200 }, { stage: 'lookup', status: 403 }]);
    } else assert.deepEqual(network, []);
    steps.delete(resource);
    assert.equal(events.filter(url => url === resource).length, 1);
  }
  for (const [resource, expected] of [
    ['/other?private=forbidden', {}],
    [lookup + '?private=forbidden', { lookupStatus: 403, lookupAtMedia: 'not_started' }],
    [lookup + '?private=ordinary', { lookupStatus: 200, lookupAtMedia: 'not_started' }],
  ]) {
    await open(`
      <div role="dialog"><button id="media">Continue without microphone and camera</button></div>
      <script>
        document.querySelector('#media').onclick = async () => {
          document.body.replaceChildren();
          await fetch('/media-clicked');
          await fetch(${JSON.stringify(resource)});
          document.body.innerHTML = '<h1>You can’t join this video call</h1><button>Return to home screen</button>';
        };
      </script>`, false, 'automatic');
    assert.deepEqual(await wait('no_guest_entry'), { state: 'no_guest_entry', ...expected });
    await close();
    assert.equal(events.filter(url => url === resource).length, 1);
  }
  // Stop a read after the page processed a caption but before the native
  // messaging reply can arrive. The synchronous fixture request orders the two.
  for (const resume of [true, false]) {
    await open(`
      <input placeholder="Your name"><button id="join">Ask to join</button>
      <script>
        document.querySelector('#join').onclick = () => {
          document.body.innerHTML = '<button>Leave call</button><button id="cc">Turn on captions</button>' +
            '<div role="region" aria-label="Captions"><div data-caption-text>First words.</div></div>';
          document.querySelector('#cc').onclick = () => {
            const stop = new XMLHttpRequest();
            stop.open('GET', '/slow-read', false);
            stop.send();
          };
        };
      </script>`, false, 'automatic');
    await wait('requesting');
    interrupt = new AbortController();
    await assert.rejects(tab.read(AbortSignal.any([interrupt.signal, AbortSignal.timeout(3000)])), { name: 'AbortError' });
    if (resume) {
      assert.deepEqual((await wait('live')).captions.map(row => row.text), ['First words.']);
      assert.deepEqual((await wait('live')).captions, []);
    }
    assert.deepEqual((await close()).captions.map(row => row.text), resume ? [] : ['First words.']);
    assert.equal(events.filter(url => url === '/slow-read').length, 1);
  }
  // Inspect a manual guest form and cancel without submitting a name.
  // These are illustrative strings, not a recording of the user's meeting.
  await open(`
    <style>#media { position:fixed; top:30%; height:50%; width:90% }</style>
    <main aria-hidden="true"><a>Sign in to join</a><input placeholder="Your name" oninput="fetch('/edit')">
      <button onclick="fetch('/knock')">Ask to join</button></main>
    <div role="dialog"><button id="media">Continue without microphone and camera</button></div>
    <script>
      document.querySelector('#media').onclick = event => {
        if (!event.isTrusted) return void fetch('/unexpected-dismissal');
        document.querySelector('[role=dialog]').remove();
        document.querySelector('main').removeAttribute('aria-hidden');
      };
    </script>
  `);
  await wait('guest_window', 'media');
  x('mousemove', '--window', focusWindow(), '400', '450', 'click', '1');
  await wait('guest_window', 'name');
  await close();
  assert(!events.some(url => ['/unexpected-dismissal', '/edit', '/knock'].includes(url)));
  await open('<a>Sign in to join</a>');
  assert.equal((await wait('guest_window')).prompt, 'sign_in');
  await close();
  await open('<p>You don’t need to sign in to join this meeting.</p><button>Continue as guest</button>');
  assert.equal((await wait('guest_window')).prompt, 'guest');
  await close();
  for (const entry of ['manual', 'assisted', 'automatic']) {
    await open('<h1>You must be signed in to join this meeting</h1><button>Sign in</button>', false, entry);
    await wait('login');
    await close();
  }
  await open('<input placeholder="Your name"><button>Ask to join</button>');
  await wait('guest_window');
  await close();
  await open('<script>setTimeout(() => location.replace("/outside"), 700)</script><input placeholder="Your name">');
  await wait('guest_window');
  await wait('window_closed');
  await close();
  assert(events.includes('/outside'));
  await open('<button>Leave call</button><button onclick="fetch(\'/unsafe\')">Turn on captions</button>');
  await wait('wrong_guest');
  await close();
  assert(!events.includes('/unsafe'));
  await open(`
    <main aria-hidden="true"><a>Sign in to join faster</a><button id="guest">Continue as guest</button></main>
    <div role="dialog"><button id="skip">Continue without microphone and camera</button></div>
    <script>
      const main = document.querySelector('main');
      document.querySelector('#skip').onclick = () => {
        document.querySelector('[role=dialog]').remove();
        main.removeAttribute('aria-hidden');
      };
      document.querySelector('#guest').onclick = () => {
        main.innerHTML = '<a>Sign in to join faster</a>';
        setTimeout(() => {
          main.insertAdjacentHTML('beforeend', '<input placeholder="Enter your name"><button>Ask to join (Ctrl + Enter)</button>');
          main.querySelector('button').onclick = async () => {
            fetch('/knock-' + (main.querySelector('input').value === 'Pip (AI Bot) - transcribing'));
            const media = await Promise.all(['microphone','camera'].map(name => navigator.permissions.query({name})));
            fetch('/automated-' + navigator.webdriver + '-' + media.map(p => p.state).join('-'));
            main.innerHTML = '<h1>Your request to join has been sent</h1><button>Leave call</button><textarea aria-label="Send a message"></textarea><button>Turn on captions</button>';
            main.lastChild.onclick = () => fetch('/unsafe');
            setTimeout(() => {
              main.innerHTML = '<button>Leave call</button><button>Turn off captions</button>' +
                '<div role="region" aria-label="Captions"><div data-caption-id><span data-caption-text>Admitted.</span></div></div>' +
                '<textarea aria-label="Send a message"></textarea><button>Send a message</button>';
              main.lastChild.onclick = () => {
                const draft = main.querySelector('textarea');
                fetch('/reply-' + draft.value);
                draft.value = '';
              };
            }, 1000);
          };
        }, 300);
      };
    </script>`, true, 'automatic');
  await wait('waiting');
  assert.equal(await tab.reply('early', AbortSignal.timeout(2000)), false);
  assert.equal((await wait('live')).captions[0]?.text, 'Admitted.');
  assert.equal(await tab.reply('hello', AbortSignal.timeout(2000)), true);
  await close();
  assert.deepEqual(events.filter(url => url.startsWith('/knock')), ['/knock-true']);
  assert.deepEqual(events.filter(url => url.startsWith('/reply')), ['/reply-hello']);
  assert(events.includes('/automated-true-denied-denied'));
  assert(!events.includes('/unsafe'));
  await open(`
    <button aria-label="Ask to join" onclick="fetch('/knock')">Continue as guest</button>
    <button onclick="fetch('/knock')">Join as guest</button>`, false, 'assisted');
  await wait('guest_window', 'guest');
  await close();
  assert(!events.includes('/knock'));
  for (const [replies, entry] of [[false, 'manual'], [true, 'manual'], [false, 'assisted'], [true, 'assisted']]) {
    await open(`
      <style>input, #skip, #guest { position:fixed; top:30%; height:50%; width:90% }</style>
      <main aria-hidden="true">
        <a>Sign in to join</a>
        <input aria-label="Your name" oninput="fetch('/edit')"><button id="ask">Ask to join</button>
      </main>
      <div role="dialog" id="choice" hidden><button id="guest">Continue as guest</button></div>
      <div role="dialog" id="media"><button id="skip">Continue without microphone and camera</button></div>
      <script>
        const field = document.querySelector('input');
        skip.onclick = () => {
          document.querySelector('#media').remove();
          document.querySelector('#choice').hidden = false;
        };
        guest.onclick = () => {
          document.querySelector('#choice').remove();
          document.querySelector('main').removeAttribute('aria-hidden');
          field.focus();
        };
        Promise.all(['microphone','camera'].map(name=>navigator.permissions.query({name})))
          .then(results=>fetch('/media-' + results.map(p=>p.state).join('-')));
        ask.onclick = event => {
          fetch('/knock-' + (event.isTrusted && field.value === 'Pip (AI Bot) - transcribing'));
          document.body.innerHTML = '<p>Asking to join…</p><button>Leave call</button><button onclick="fetch(\\'/unsafe\\')">Turn on captions</button>';
          setTimeout(() => {
            document.body.innerHTML = '<button>Leave call</button><button aria-label="Turn off captions"></button>' +
              '<div role="region" aria-label="Captions"><div data-caption-id><b data-speaker>Jo</b><span data-caption-text>Friday.</span></div></div>' +
              '<textarea aria-label="Send a message"></textarea><button id="send">Send a message</button>';
            document.querySelector('#send').onclick = () => {
              const draft = document.querySelector('textarea');
              if (draft.value === 'navigate') return location.replace('/outside');
              fetch('/reply-' + draft.value);
              draft.value = '';
            };
          }, 800);
        };
      </script>`, replies, entry);
    const assisted = entry === 'assisted';
    await wait('guest_window', assisted ? 'ready' : 'media');
    const win = focusWindow();
    if (assisted) {
      await wait('guest_window', 'ready');
      assert.deepEqual(events.filter(url => url === '/edit'), ['/edit']);
    } else {
      for (const prompt of ['guest', 'name']) {
        x('mousemove', '--window', win, '400', '450', 'click', '1');
        await delay(300);
        assert.deepEqual(await tab.read(AbortSignal.timeout(2000)), { state: 'guest_window', prompt });
      }
      assert(!events.includes('/edit'));
    }
    assert(!events.some(url => url.startsWith('/knock')));
    assert(events.includes('/media-denied-denied'), events.join(', '));
    x('mousemove', '--window', win, '400', '450', 'click', '1');
    if (assisted) {
      x('key', 'ctrl+a', 'BackSpace');
      await wait('guest_window', 'name');
    }
    x('type', '--delay', '10', 'Pip');
    await wait('guest_window', 'name');
    x('key', 'Tab', 'Return');
    await delay(200);
    assert(!events.some(url => url.startsWith('/knock')));
    x('mousemove', '--window', win, '400', '450', 'click', '1');
    x('key', 'ctrl+a');
    x('type', '--delay', '10', 'Pip (AI Bot) - transcribing');
    x('key', 'Tab', 'Return');
    await wait('waiting');
    assert.equal(await tab.reply('early', AbortSignal.timeout(2000)), false);
    const live = await wait('live');
    assert.equal(live.captions[0]?.text, 'Friday.');
    assert.equal(live.chat, replies);
    assert.equal(await tab.reply('hello', AbortSignal.timeout(2000)), replies);
    if (assisted && replies) {
      // The old document disappears before it can confirm this send.
      assert.equal(await tab.reply('navigate', AbortSignal.timeout(3000)), false);
      await wait('window_closed');
      assert(events.includes('/outside'));
    }
    await close();
    assert.deepEqual(events.filter(url => url.startsWith('/knock')), ['/knock-true']);
    assert.deepEqual(events.filter(url => url.startsWith('/reply')), replies ? ['/reply-hello'] : []);
    assert(!events.includes('/unsafe'));
  }
  await verifyInvitations(browser, hd, lookup, focusWindow, () => x('key', 'ctrl+w'), () => {
    const win = focusWindow();
    x('mousemove', '--window', win, '180', '450', 'click', '1');
    x('type', '--delay', '5', 'Pip (AI Bot) - transcribing');
    x('key', 'Tab', 'Return');
  }, () => x('mousemove', '--window', focusWindow(), '750', '450', 'click', '1'));
  console.log('Passed offline guest refusal, identity gate, blocked media, assisted, automatic and manual join, waiting, corrected captions, chat consent, saved recaps and cleanup.');
} finally {
  await tab?.close();
  server?.closeAllConnections();
  server?.close();
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}

// Run the compiled daemon and the guest reader together with a temporary
// database. Only the HTTPS fixture and the model's text response are simulated.
async function verifyInvitations(browser, avatarFrame, lookup, focusWindow, closeChrome, submitManually, clickPrepared) {
  // This is the private Xvfb child. Keep desktop skills and credentials out
  // of this daemon just as we keep the browser in its disposable profile.
  process.env.HOME = home;
  for (const key of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GROK_HOME', 'OPENCODE_CONFIG_DIR', 'XDG_CONFIG_HOME']) delete process.env[key];
  process.env.DBUS_SESSION_BUS_ADDRESS = 'unix:path=/nonexistent/orbit-tests';
  const { startDaemon } = await built('daemon.js');
  const { ApiClient } = await built('client.js');
  const { openKeychain } = await built('keychain.js');
  const inputs = [];
  const provider = {
    async complete(request) {
      const input = JSON.parse(request.messages[0].content[0].text);
      inputs.push({ ...input, tools: request.tools, allowTools: request.allowTools });
      const text = input.question ? 'On Friday.' : input.captions;
      return { content: [{ type: 'text', text }], stopReason: 'end_turn' };
    },
  };
  writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' } }));
  const daemon = await startDaemon(home, {
    provider, meetBrowser: browser, isBrowsable: () => false,
    openVault: () => openKeychain({ home, backend: 'encrypted-file' }),
  });
  try {
    const api = new ApiClient(daemon.url, daemon.token);
    const { id: sessionId } = await api.call('POST', '/v1/sessions', {});
    const session = '/v1/sessions/' + sessionId;
    const path = '/v1/meetings/bots/bot-pip';
    const view = () => api.call('GET', path);
    await api.call('PUT', '/v1/agents', { agents: [{ id: 'bot-pip', name: 'Pip', instructions: 'You are Pip.', sessionId }] });
    const until = async (label, accept) => {
      const deadline = Date.now() + 20_000;
      let state;
      while (Date.now() < deadline) {
        state = await view();
        if (accept(state)) return state;
        if (!state.active) break;
        await delay(100);
      }
      assert.fail('Expected ' + label + ', got ' + (state.active?.status ?? state.history[0]?.notice));
    };
    const integratedModes = process.env.ORBIT_MEET_ELECTRON ? ['integrated', 'integrated-refused', 'integratedAssisted', 'integratedAssisted-refused'] : [];
    for (const mode of [...integratedModes, 'chrome', 'chrome-refused', 'refused', 'manual-refused', 'assisted-refused', 'assisted', 'notes', 'replies', 'manual-chat', 'manual']) {
      const refused = mode.endsWith('refused');
      const chrome = mode.startsWith('chrome');
      const integrated = mode.startsWith('integrated');
      const assisted = mode.startsWith('assisted') || mode.startsWith('integratedAssisted');
      const automatic = !assisted && !mode.startsWith('manual');
      inputs.length = events.length = 0;
      steps.clear();
      for (const name of ['/admit', '/correct', '/update', '/hold', '/readmit']) steps.set(name, Promise.withResolvers());
      page = refused ? `<!doctype html><title>${title}</title><body>
        <div role="dialog"><button id="media" disabled>Continue without microphone and camera</button></div>
        <main aria-hidden="true"><h1>You can’t join this video call</h1><button>Return to home screen</button></main>
        <script>
          const media = document.querySelector('#media');
          media.onclick = () => {
            media.parentNode.remove();
            document.querySelector('main').removeAttribute('aria-hidden');
          };
          fetch('${lookup}?private=forbidden').then(response => response.text()).then(() => {
            media.disabled = false;
            if (${mode === 'manual-refused'}) media.onclick();
          });
        </script>` : `<!doctype html><title>${title}</title><body>
        <style>input,#ask { position:fixed; top:30%; height:50%; width:40% } input { left:0 } #ask { left:50% }</style>
        ${chrome || integrated ? `
          <h2 id="name">Enter your name to join</h2>
          <input maxlength="60" aria-labelledby="name">
          <button id="ask" disabled><span>Ask to join</span></button>
          <button onclick="fetch('/wrong-control')">Other ways to join</button>
          <button aria-label="Turn off camera" onclick="fetch('/wrong-control')">Video</button>
          <script>
            document.querySelector('input').oninput = () => {
              fetch('/filled');
              setTimeout(() => document.querySelector('#ask').disabled = false, 1100);
            };
          </script>` : '<label>Your name<input></label><button id="ask">Ask to join</button>'}
        <script>
          document.querySelector('#ask').onclick = async event => {
            fetch('/knock-' + (event.isTrusted === ${!automatic} && document.querySelector('input').value === 'Pip (AI Bot) - transcribing'));
            document.body.innerHTML = '<h1>You are in the waiting room</h1><button>Leave call</button><button>Turn off captions</button>' +
              '<div role="region" aria-label="Captions"><div data-caption-text>Waiting room only.</div></div>' +
              '<textarea aria-label="Send a message"></textarea><button id="send">Send a message</button>';
            document.querySelector('#send').onclick = () => {
              const draft = document.querySelector('textarea');
              fetch('/sent-' + encodeURIComponent(draft.value));
              draft.value = '';
            };
            await fetch('/admit');
            document.querySelector('h1').remove();
            document.querySelector('[role=region]').insertAdjacentHTML('beforeend',
              '<div data-caption-id><span data-speaker>Jo</span><span id="line" data-caption-text>We agreed on Thursday.</span></div>');
            await fetch('/correct');
            document.querySelector('#line').textContent = 'We agreed on Friday.';
            document.body.insertAdjacentHTML('beforeend', '<div data-message-id="q"><span data-message-text>Pip, when?</span></div>');
            if (${mode !== 'replies'}) return;
            // A send event precedes the extension's confirmation. Wait for
            // the daemon to complete that read and pick up another draft.
            await fetch('/update');
            document.querySelector('#line').textContent = 'We agreed on Friday at eleven.';
            // Let the caption observer see a last correction while admitted,
            // then move to waiting before the daemon's next read.
            await fetch('/hold');
            document.querySelector('#line').textContent = 'We agreed on Friday at noon.';
            await Promise.resolve();
            document.body.insertAdjacentHTML('afterbegin', '<h1>You were sent to the waiting room</h1>');
            document.querySelector('#line').textContent = 'Private waiting room update.';
            document.body.insertAdjacentHTML('beforeend', '<div data-message-id="held">Pip, private question?</div>');
            await fetch('/readmit');
            document.querySelector('h1').remove();
            document.querySelector('[role=region]').insertAdjacentHTML('beforeend',
              '<div data-caption-id><span data-speaker>Ana</span><span data-caption-text>I will book the room.</span></div>');
          };
        </script>`;
      const link = 'https://meet.google.com/abc-defg-hij';
      let id;
      if (mode === 'manual') {
        await api.call('POST', path + '/join', { link, avatarFrame, consent: true, signedIn: false, replies: false, useModel: false });
        const { active } = await until('manual guest form', state =>
          state.active?.status === 'guest_window' && state.active.guestPrompt === 'name');
        id = active.id;
        assert.equal(active.useModel, false);
        assert.equal(active.avatarVideo, true);
        assert(!('avatarFrame' in active));
        assert(!events.some(url => url.startsWith('/knock')));
        submitManually();
      } else {
        const text = mode === 'refused' ? 'join this metting' + link : link;
        await api.call('POST', session + '/messages', { text });
        const { offer, guestEntry } = await view();
        assert.equal(guestEntry, process.env.ORBIT_MEET_ELECTRON ? 'integrated' : 'automaticChrome');
        assert.deepEqual(offer?.codes, ['abc-defg-hij']);
        assert.deepEqual(inputs, []);
        assert.deepEqual(events, []);
        id = offer.id;
        const decide = () => api.call('POST', path + '/' + id + '/decide', {
          ...(assisted && integrated && { entry: 'integratedAssisted' }),
          ...(automatic && { entry: integrated ? guestEntry : chrome ? 'automaticChrome' : 'automatic' }),
          ...((mode === 'assisted' || mode === 'notes' || mode === 'chrome' || integrated) && { avatarFrame }),
          ...(mode === 'assisted-refused' && { entry: 'assisted' }),
          ...(mode.startsWith('manual-') && { manual: true }),
          mode: mode === 'replies' ? 'replies' : 'notes', token: offer.token, code: offer.codes[0], useModel: true,
        });
        await decide();
        if (mode === 'notes') {
          const { active } = await view();
          assert.equal(active.avatarVideo, true);
          assert(!('avatarFrame' in active));
        }
        await assert.rejects(decide(), /expired/);
        if (assisted && !refused) {
          const { active } = await until('prepared guest name', state =>
            state.active?.status === 'guest_window' && state.active.guestPrompt === 'ready');
          assert.equal(active.assisted, true);
          assert.equal(active.avatarVideo, true);
          assert(!('avatarFrame' in active));
          if (integrated) assert.equal(active.tabVisible, true);
          await delay(1350);
          assert(!events.some(url => url.startsWith('/knock')));
          clickPrepared();
        }
        if (mode === 'manual-chat') {
          await until('manual chat guest form', state =>
            state.active?.status === 'guest_window' && state.active.guestPrompt === 'name');
          assert(!events.some(url => url.startsWith('/knock')));
          submitManually();
        }
      }
      const control = action => api.call('POST', path + '/' + id + '/private-tab', { action });
      let waitingFrame;
      if (integrated) {
        const { active } = await until('integrated tab', state => state.active?.status === (refused ? 'refused' : 'waiting'));
        assert.equal(active.integrated, true);
        assert.equal(active.tabVisible, assisted);
        if (assisted) assert.deepEqual(await control('dock'), { visible: false });
        assert(!('jpeg' in active));
        const frame = await control('preview');
        waitingFrame = frame.jpeg;
        assert.equal(frame.visible, false);
        assert(Buffer.from(frame.jpeg, 'base64').length > 2000);
        assert.equal((await control('preview')).visible, false);
        assert.throws(() => execFileSync('xdotool', ['search', '--onlyvisible', '--name', title]), { status: 1 });
        assert.deepEqual(await control('popOut'), { visible: true });
        const win = focusWindow();
        assert.equal((await view()).active.tabVisible, true);
        if (refused) assert.deepEqual(await control('dock'), { visible: false });
        else execFileSync('xdotool', ['mousemove', '--window', win, '1190', '34', 'click', '1']);
        await until('return to Skydocked', state => state.active?.tabVisible === false);
        assert.equal((await control('preview')).visible, false);
        console.info('Integrated Electron tab stayed docked for preview and survived pop out and return', active.status);
      }
      const sent = () => events.filter(url => url.startsWith('/sent-')).map(url => decodeURIComponent(url.slice(6)));
      if (refused) {
        const { active } = await until('refusal left visible', state => state.active?.status === 'refused');
        assert.match(active.warning, /HTTP 403/);
        assert.equal(active.count, 0);
        const win = !integrated && focusWindow();
        await delay(1700);
        if (!integrated) assert.equal(focusWindow(), win);
        assert.equal((await view()).active?.status, 'refused');
        assert.equal(readdirSync(guests).length, 1);
        if (mode === 'manual-refused') closeChrome();
        else await api.call('POST', path + '/' + id + '/leave', {});
      } else {
        const { active } = await until('waiting', state => state.active?.status === 'waiting');
        assert.equal(active.signedIn, false);
        assert.equal(active.count, 0);
        assert.deepEqual(sent(), []);
        assert.deepEqual(inputs, []);
        steps.get('/admit').resolve();
        await until('draft caption', state => state.active?.recent[0] === 'Jo: We agreed on Thursday.');
        steps.get('/correct').resolve();
        await until('correction and optional reply', state =>
          state.active?.recent[0] === 'Jo: We agreed on Friday.' && (mode !== 'replies' || sent().length >= 2));
        if (integrated) {
          const frame = await control('preview');
          assert.equal(frame.visible, false);
          assert(frame.jpeg && frame.jpeg !== waitingFrame, 'docked preview should update after admission');
        }
        if (mode === 'replies') {
          steps.get('/update').resolve();
          await until('next draft', state => state.active?.recent[0] === 'Jo: We agreed on Friday at eleven.');
          steps.get('/hold').resolve();
          const { active } = await until('back in waiting', state => state.active?.status === 'waiting');
          assert.equal(active.chat, 'unavailable');
          assert.deepEqual(active.recent, ['Jo: We agreed on Friday at noon.']);
          steps.get('/readmit').resolve();
          await until('second admission', state => state.active?.chat === 'ready' && state.active.recent[1] === 'Ana: I will book the room.');
        }
        await api.call('POST', path + '/' + id + '/leave', {});
      }
      const { history: [saved] } = await until('saved meeting', state => !state.active);
      assert.equal(saved.id, id);
      assert.equal(electronPage, !!process.env.ORBIT_MEET_ELECTRON && (integrated || (automatic && !chrome)));
      if (integrated) await assert.rejects(control('preview'), /no longer available/);
      if (mode === 'chrome' || (integrated && !refused)) {
        assert.deepEqual(events.filter(url => url === '/filled' || url === '/wrong-control'), ['/filled']);
        console.info(mode, 'filled the guest name once and waited for admission after', assisted ? 'a user click' : 'one automatic click');
      }
      const record = await api.call('GET', path + '/notes/' + id);
      const chat = await api.call('GET', session + '/events');
      const recaps = chat.events.filter(e => e.kind === 'turn_started' && e.from?.meetingId === id);
      assert.deepEqual(readdirSync(guests), []);
      assert.equal(events.filter(url => url.startsWith('/abc-defg-hij')).length, 1);
      assert.deepEqual(events.filter(url => url.startsWith('/knock')), refused ? [] : ['/knock-true']);
      if (refused) {
        assert.match(saved.notice, /HTTP 403/);
        assert.match(saved.notice, /even when the host allows requests/);
        assert.equal(events.filter(url => url.startsWith(lookup)).length, 1);
        assert.deepEqual(record, { notes: '', captions: '' });
        assert.deepEqual([inputs, recaps, sent()], [[], [], []]);
        continue;
      }
      const expected = { captions: 'Jo: We agreed on Friday.', tools: [], allowTools: false };
      if (mode === 'manual') {
        assert.equal(saved.summary, false);
        assert.deepEqual(record, { notes: 'Decisions\n• ' + expected.captions, captions: expected.captions });
        assert.deepEqual([inputs, recaps, sent()], [[], [], []]);
        continue;
      }
      const captions = mode === 'replies' ? 'Jo: We agreed on Friday at noon.\nAna: I will book the room.' : expected.captions;
      assert.deepEqual(inputs, [...(mode === 'replies' ? [{ ...expected, question: 'when?' }] : []), { ...expected, captions, question: null }]);
      assert.deepEqual(record, { notes: captions, captions });
      assert.equal(saved.summary, true);
      assert.equal(recaps.length, 1);
      assert.equal(saved.notice, mode === 'replies' ? 'Some captions may be missing.' : '');
      assert.ok(recaps[0].text.endsWith(captions + (saved.notice ? '\n\n' + saved.notice : '')));
      assert.equal(sent().length, mode === 'replies' ? 2 : 0);
      if (mode === 'replies') {
        assert.match(sent()[0], /^Pip \(AI\) is here to take notes/);
        assert.equal(sent()[1], 'On Friday.');
      }
    }
  } finally {
    await daemon.stop();
  }
}
