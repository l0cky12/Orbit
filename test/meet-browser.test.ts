import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { deflateSync } from 'node:zlib';
import { describe, it, vi } from 'vitest';
import { findChromium, type Chromium } from '../src/browser/chromium.js';
import { createLogger } from '../src/logger.js';
import { avatarBrowser, AvatarFrame, AvatarMotion, bubblewrap, type AvatarSource } from '../src/meet/avatar-video.js';
import { launchForMeet } from '../src/meet/browser.js';
import { guestWindow } from '../src/meet/guest-window.js';
import { MeetingNotes } from '../src/meet/notes.js';
import { openTab, screenReader } from '../src/meet/tab.js';
import { program } from './browsing.js';
import { gate } from './cast.js';
import { makeHome, until } from './helpers.js';

const meeting = { name: 'Sam', code: 'abc-defg-hij', signedIn: false, replies: true };
const lobby = `<input aria-label="Your name">
  <button onclick="document.body.dataset.name=document.querySelector('input').value; this.disabled=true">Ask to join</button>`;
const call = `<button aria-label="Leave call"></button>
  <button aria-label="Turn on captions" onclick="this.setAttribute('aria-label','Turn off captions')">CC</button>
  <button aria-label="Chat with everyone" onclick="document.querySelector('textarea').hidden=false">Chat</button>
  <div role="region" aria-label="Captions"></div>
  <div data-message-id="old"><span data-message-text>@Sam what happened earlier?</span></div>
  <textarea hidden aria-label="Send a message" onkeydown="if(event.key==='Enter'){document.body.dataset.reply=this.value;this.value=''}"></textarea>`;

/** Serve the fixture in the tab with DevTools. The network filter denies all connections. */
async function fixture(html: string, signedIn = false, replies = true, savedHome?: string, { frame = '', args = [] as string[], width = 0, avatarFrame = '' as AvatarSource } = {}) {
  const home = savedHome ?? makeHome().path;
  const browser = await launchForMeet({ program: program!, args, home, logger: createLogger((value) => value), isAllowed: () => false }, join(home, 'test-profile'), !!savedHome, avatarFrame || undefined);
  let page = '';
  let click: unknown;
  let hold: Promise<void> | undefined;
  browser.onEvent(({ method, params, sessionId }) => {
    if (method !== 'Fetch.requestPaused') return;
    const { requestId, request } = params as { requestId: string; request: { url: string } };
    void browser.send('Fetch.fulfillRequest', {
      requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/html; charset=utf-8' }],
      body: Buffer.from('<!doctype html><body>' + (request.url.startsWith('https://chat.google.com/') ? frame : html)).toString('base64'),
    }, sessionId);
  });
  const intercepted: Chromium = {
    ...browser,
    async send<T>(method: string, params?: Record<string, unknown>, session?: string) {
      const result = await browser.send<T>(method, params, session);
      if (method === 'Target.attachToTarget') {
        page = (result as { sessionId: string }).sessionId;
        await browser.send('Fetch.enable', { patterns: [{ resourceType: 'Document' }] }, page);
        if (width) {
          const { windowId } = await browser.send<{ windowId: number }>('Browser.getWindowForTarget', { targetId: params?.targetId });
          await browser.send('Browser.setWindowBounds', { windowId, bounds: { width, height: 800 } });
        }
      }
      if (method === 'Runtime.callFunctionOn' && hold) await hold;
      return result;
    },
    async close() {
      try {
        click = await evaluate('document.body.dataset.clicked');
      } finally {
        await browser.close();
      }
    },
  };
  const evaluate = async (expression: string) => {
    const result = await browser.send<{ result: { value: unknown } }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, page);
    return result.result.value;
  };
  const signal = AbortSignal.timeout(15_000);
  try {
    const tab = await openTab(intercepted, { ...meeting, signedIn, replies }, signal);
    return {
      camera: browser.camera, evaluate, read: (stop = signal) => tab.read(stop), send: (message: string) => tab.reply(message, signal), outline: tab.outline,
      async frameProcesses() {
        const { targetInfos } = await browser.send<{ targetInfos: { type: string; url: string }[] }>('Target.getTargets');
        return targetInfos.filter(({ type, url }) => type === 'iframe' && url.startsWith('https://chat.google.com/')).length;
      },
      hold: (wait: Promise<void>) => { hold = wait; }, finish: tab.close,
      async background() {
        const { targetId } = await browser.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
        await browser.send('Target.activateTarget', { targetId });
      },
      close: async () => { await tab.close(); return click; },
    };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

/** Exercise the same named request before installing the in-call fixture. */
async function guestCall(html: string, replies = true, width = 0) {
  const room = await fixture(lobby, false, replies, undefined, { width });
  try {
    await until('guest request', async () => (await room.read()).state === 'requesting');
    await room.evaluate(`document.body.replaceChildren(document.createRange().createContextualFragment(${JSON.stringify(html)}))`);
    return room;
  } catch (error) {
    await room.close();
    throw error;
  }
}

it('keeps the last in-call correction on an interrupted read of the return to waiting', async ({ expect }) => {
  const held = gate();
  const captions = [{ id: 1, speaker: 'Jo', text: 'We agreed on Friday.' }];
  const reader = screenReader(async () => {
    await held.opened;
    return { state: 'waiting', beforeWaiting: { captions, overflow: false } };
  });
  const stop = new AbortController();
  const reading = reader.read(stop.signal);
  stop.abort();
  await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
  held.open();
  expect(await reader.finish(AbortSignal.timeout(1000), Promise.resolve(false))).toEqual({ clicked: false, captions, overflow: false });
});

it.runIf(process.platform === 'linux')('stops guest browser helpers before removing a failed window’s profile', async ({ expect }) => {
  const home = makeHome().path;
  const guests = join(home, 'guests');
  // A browser helper can still flush its cache after the main process exits.
  const helper = `
    process.stdout.write('ready');
    setTimeout(() => require('node:fs').mkdirSync(process.env.HOME, { recursive: true }), 150);
  `;
  const earlyExit = `
    const helper = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(helper)}]);
    helper.stdout.once('data', () => process.exit(1));
  `;
  const failed = guestWindow({
    program: process.execPath, args: ['-e', earlyExit, '--'], home, logger: createLogger(value => value), isAllowed: () => false,
  }, guests, meeting, AbortSignal.timeout(5000));
  await expect(failed).rejects.toThrow('could not start');
  await delay(400);
  expect(readdirSync(guests)).toEqual([]);
});

it.runIf(process.platform === 'linux')('does not start a second browser if the automatic guest runtime fails', async ({ expect }) => {
  const home = makeHome().path;
  const guests = join(home, 'guests');
  const logger = { info: vi.fn(), error: vi.fn() };
  const failed = guestWindow({
    program: process.execPath, args: ['-e', 'process.exit(1)', '--'], guestElectron: join(home, 'missing'),
    home, logger, isAllowed: () => false,
  }, guests, { ...meeting, entry: 'automatic' }, AbortSignal.timeout(5000));
  await expect(failed).rejects.toThrow('could not start');
  expect(logger.info).not.toHaveBeenCalled();
  expect(readdirSync(guests)).toEqual([]);
});

it.runIf(process.platform === 'linux')('mounts just the temporary avatar as the guest video source in a private device tree', async ({ expect }) => {
  const folder = makeHome().path;
  const file = join(folder, 'avatar.y4m');
  const frame = Buffer.alloc(640 * 360 * 3 / 2, 96);
  const launch = await avatarBrowser(folder, '/usr/bin/chromium', ['--lang=en-US'], frame.toString('base64'));
  expect(launch.program).toBe('/usr/bin/bwrap');
  expect(launch.args.join(' ')).toContain('--dev /dev --ro-bind ' + file + ' /dev/skydocked-avatar.y4m -- /usr/bin/chromium');
  expect(launch.args).toContain('--use-file-for-fake-video-capture=/dev/skydocked-avatar.y4m');
  expect(launch.args).not.toContain('--use-fake-ui-for-media-stream');
  expect(statSync(file).mode & 0o777).toBe(0o600);
  const contents = readFileSync(file);
  expect(contents.subarray(0, -frame.length).toString()).toBe('YUV4MPEG2 W640 H360 F5:1 Ip A1:1 C420jpeg\nFRAME\n');
  expect(contents.subarray(-frame.length).equals(frame)).toBe(true);
});

it('composes a bounded six-second avatar loop with a fixed background, moving body and blinking eyes', async ({ expect }) => {
  const folder = makeHome().path;
  const size = 640 * 360 * 3 / 2;
  const body = Buffer.alloc(220 * 220 * 3, 255);
  body.fill(90, 0, body.length / 2);
  body[body.length / 2] = 0;
  const rest = { x: 210, y: 40, gazeX: 0, gazeY: 0, eyeRows: 60 };
  const eyes = { x: 38, y: 80, pixels: Buffer.alloc(144 * 60 * 3, 255).toString('base64') };
  const poses = Array.from({ length: 120 }, () => rest);
  poses[1] = { ...rest, y: 20, gazeX: 10, eyeRows: 4 };
  const source = { background: Buffer.alloc(size, 16).toString('base64'), body: body.toString('base64'), eyes, poses };
  for (const invalid of [
    { file: '/tmp/other' }, { body: source.body.slice(4) }, { eyes: { ...eyes, x: 77 } },
    { poses: poses.slice(1) }, { poses: [...poses, rest] },
    ...[{ x: 300 }, { y: -1 }, { eyeRows: 0 }, { gazeX: 13 }].map(change => ({
      poses: [{ ...rest, ...change }, ...poses.slice(1)],
    })),
  ]) expect(AvatarFrame.safeParse({ ...source, ...invalid }).success).toBe(false);
  await avatarBrowser(folder, 'chromium', [], source);
  const header = 'YUV4MPEG2 W640 H360 F20:1 Ip A1:1 C420jpeg\n';
  const bytes = readFileSync(join(folder, 'avatar.y4m'));
  expect(bytes.length).toBe(header.length + 120 * (size + 6));
  expect(bytes.subarray(0, header.length).toString()).toBe(header);
  for (let i = 0; i < 120; i++) {
    const start = header.length + i * (size + 6);
    expect(bytes.subarray(start, start + 6).toString()).toBe('FRAME\n');
    const pixel = (x: number, y: number) => bytes[start + 6 + y * 640 + x];
    expect(pixel(320, 300)).toBe(16);
    expect(pixel(210, poses[i]!.y)).toBe(16);
    expect(pixel(320, 30)).toBe(i === 1 ? 90 : 16);
    expect(pixel(250, 130)).toBe(i === 1 ? 90 : 255);
    expect(pixel(260, 130)).toBe(255);
    expect(pixel(260, 132)).toBe(i === 1 ? 90 : 255);
  }
});

const idlePose = { x: 420, y: 76, gazeX: 0, gazeY: 0, eyeRows: 120 };
const hdPoses = {
  poses: Array.from({ length: 180 }, () => idlePose),
  reaction: Array.from({ length: 60 }, (_, i) => ({ ...idlePose, x: 430 + i, gazeX: 22 })),
};

it('reacts only to live words, eases between speakers and keeps floating during a long turn', ({ expect }) => {
  const motion = new AvatarMotion();
  const at = (time: number) => motion.pose(hdPoses, time);
  const hear = (time: number, avatarTurn: number) => motion.update({
    state: 'live', enabled: true, avatarTurn, captions: [], chat: false,
    messages: [], overflow: false, shortcut: false, people: 3,
  }, time);
  motion.cue(1, 0); // ignored before admission
  expect(at(300)).toEqual(idlePose);
  hear(500, 1); // first read can recover a missed cue
  expect(at(600)).toMatchObject({ x: 433, gazeX: 22 });
  expect(at(1000)).toMatchObject({ x: 445, gazeX: 22 });
  hear(1000, 1);
  expect(at(1500)).toMatchObject({ x: 460, gazeX: 22 });
  motion.cue(2, 1500);
  hear(1700, 2);
  expect(at(1500)).toMatchObject({ x: 460, gazeX: 22 });
  expect(at(2000)).toMatchObject({ x: 395, gazeX: -22 });
  hear(2600, 2);
  expect(at(3600)).toMatchObject({ x: 420, gazeX: -22 });
  expect(at(4200)).toEqual(idlePose);
  hear(4900, 3);
  expect(at(5400)).toMatchObject({ x: 445, gazeX: 22 });
  motion.update({ state: 'waiting' }, 5500);
  motion.cue(4, 5500);
  expect(at(5700)).toEqual(idlePose);
});

it('uses only active incoming speech and ignores delayed recognition, revocation and hold', ({ expect }) => {
  const motion = new AvatarMotion();
  const at = (time: number) => motion.pose(hdPoses, time);
  const live = {
    state: 'live' as const, enabled: true, chat: false, captions: [], messages: [],
    overflow: false, shortcut: false, people: 3,
  };
  motion.update(live, 0);
  motion.voice(50);
  expect(at(200)).toEqual(idlePose);
  const listening = { ...live, localSpeech: 'active' as const };
  motion.update(listening, 300);
  motion.voice(400);
  expect(at(500)).toMatchObject({ gazeX: 22 });
  motion.voice(1000);
  expect(at(1100)).toMatchObject({ gazeX: 22 });
  motion.update({ ...listening, captions: [{ id: -1, text: 'Late', speaker: '' }] }, 4000);
  expect(at(4200)).toEqual(idlePose);
  motion.voice(4500);
  expect(at(4700)).toMatchObject({ gazeX: -22 });
  motion.stopVoice();
  motion.voice(4800);
  expect(at(5000)).toEqual(idlePose);
  motion.update(listening, 5100);
  motion.update({ state: 'waiting' }, 5200);
  motion.voice(5300);
  expect(at(5500)).toEqual(idlePose);
});

it.runIf(process.platform === 'linux')('bounds compressed HD layers and exposes one private, disposable camera frame', async ({ expect }) => {
  const folder = makeHome().path;
  const size = 1280 * 720 * 3 / 2;
  const pack = (bytes: number, value = 16) => deflateSync(Buffer.alloc(bytes, value)).toString('base64');
  const source = { ...hdPoses, hd: true as const, background: pack(size), body: pack(440 * 440 * 3, 255) };
  for (const invalid of [
    { hd: false }, { file: '/tmp/other' }, { reaction: source.reaction.slice(1) },
    { poses: source.poses.slice(1) }, { body: 'broken' },
    { reaction: [{ ...idlePose, x: 491 }, ...source.reaction.slice(1)] },
  ]) expect(AvatarFrame.safeParse({ ...source, ...invalid }).success).toBe(false);
  for (const body of [pack(25), pack(440 * 440 * 3 + 1), 'AAAA']) {
    await expect(avatarBrowser(folder, 'chrome', [], { ...source, body })).rejects.toThrow();
  }
  const header = 'YUV4MPEG2 W1280 H720 F30:1 Ip A1:1 C420jpeg\nFRAME\n';
  const { camera } = await avatarBrowser(folder, 'chrome', [], source);
  try {
    expect(statSync(camera!.file).mode & 0o777).toBe(0o600);
    const data = readFileSync(camera!.file);
    expect(data.length).toBe(header.length + size);
    expect(data.subarray(0, header.length).toString()).toBe(header);
    expect(data[header.length + 1280 * 200 + 640]).toBe(255);
    expect(data[header.length + 1280 * 610 + 640]).toBe(16);
    camera!.update({ state: 'opening' });
    expect(existsSync(camera!.file)).toBe(false);
  } finally {
    camera!.close();
  }
  const early = await avatarBrowser(folder, 'chrome', [], source);
  early.camera!.close();
  expect(existsSync(early.camera!.file)).toBe(false);
  const still = await avatarBrowser(folder, 'chrome', [], { hd: true, still: source.background });
  expect(still.camera).toBeUndefined();
  expect(statSync(join(folder, 'avatar.y4m')).size).toBe(header.length + size);
});

it.runIf(process.platform === 'linux')('blends HD edges on every plane and handles complex opacity masks', async ({ expect }) => {
  const pack = (value: Buffer) => deflateSync(value).toString('base64');
  const background = pack(Buffer.alloc(1280 * 720 * 3 / 2, 16));
  for (const alpha of [0, 127]) {
    const body = Buffer.alloc(440 * 440 * 3, 216);
    const opacity = body.subarray(body.length / 2).fill(alpha);
    for (const offset of [0, 440 * 440, 440 * 440 * 5 / 4]) opacity.set([0, 128, 255, 255, 0], offset);
    const { camera } = await avatarBrowser(makeHome().path, 'chrome', [], {
      ...hdPoses, hd: true, background, body: pack(body),
    });
    try {
      const pixels = readFileSync(camera!.file).subarray(-1280 * 720 * 3 / 2);
      for (const offset of [76 * 1280 + 420, 1280 * 720 + 38 * 640 + 210, 1280 * 720 * 5 / 4 + 38 * 640 + 210]) {
        expect([...pixels.subarray(offset, offset + 5)]).toEqual([16, 116, 216, 216, 16]);
      }
    } finally {
      camera!.close();
    }
  }
});

it.runIf(process.platform === 'linux')('cleans up the frame when the avatar browser cannot start', async ({ expect }) => {
  const home = makeHome().path;
  const guests = join(home, 'guests');
  const failed = guestWindow({
    program: join(home, 'missing'), args: [], home, logger: createLogger(value => value), isAllowed: () => false,
  }, guests, { ...meeting, avatarFrame: Buffer.alloc(640 * 360 * 3 / 2).toString('base64') }, AbortSignal.timeout(5000));
  await expect(failed).rejects.toThrow('could not start');
  expect(readdirSync(guests)).toEqual([]);
});

it('prefers desktop Chrome for Meet and honors a configured path', ({ expect }) => {
  const folder = makeHome().path;
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const desktop = join(folder, 'google-chrome' + suffix);
  const headless = join(folder, 'chrome-headless-shell' + suffix);
  for (const file of [desktop, headless]) writeFileSync(file, '', { mode: 0o700 });
  vi.stubEnv('PATH', folder);
  try {
    expect(findChromium(undefined, true)).toBe(desktop);
    expect(findChromium(undefined)).toBe(headless);
    expect(findChromium(headless, true)).toBe(headless);
  } finally {
    vi.unstubAllEnvs();
  }
});

describe.skipIf(!program || process.platform === 'win32')('a local Meet participant in sandboxed Chromium', () => {
  it.runIf(process.platform === 'linux' && existsSync(bubblewrap))('uses only the avatar camera for a background guest', async ({ expect }) => {
    const pixels = Buffer.alloc(640 * 360 * 3 / 2, 81);
    pixels.fill(90, 640 * 360, 640 * 360 * 5 / 4);
    pixels.fill(240, 640 * 360 * 5 / 4);
    const room = await fixture(lobby + '<button onclick="document.body.dataset.off=1">Turn off camera</button>',
      false, false, undefined, { avatarFrame: pixels.toString('base64') });
    try {
      await until('guest request with avatar', async () => (await room.read()).state === 'requesting');
      expect(await room.evaluate('document.body.dataset.off')).toBeUndefined();
      expect(await room.evaluate('navigator.permissions.query({name:"microphone"}).then(p => p.state)')).toBe('denied');
      expect(await room.evaluate(`(async () => {
        const video = document.createElement('video');
        video.srcObject = await navigator.mediaDevices.getUserMedia({video: true});
        await video.play();
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.drawImage(video, 0, 0);
        video.srcObject.getTracks().forEach(track => track.stop());
        const [r, g, b] = ctx.getImageData(10, 10, 1, 1).data;
        return r > 220 && g < 20 && b < 20;
      })()`)).toBe(true);
    } finally {
      await room.close();
    }
  });

  it.runIf(process.platform === 'linux' && existsSync(bubblewrap))('pushes background turns only from the isolated reader without draining captions', async ({ expect }) => {
    const pack = (size: number) => deflateSync(Buffer.alloc(size, 16)).toString('base64');
    const avatarFrame = { ...hdPoses, hd: true as const, background: pack(1280 * 720 * 3 / 2), body: pack(440 * 440 * 3) };
    const room = await fixture(lobby, false, false, undefined, { avatarFrame });
    try {
      const cue = vi.spyOn(room.camera!, 'cue');
      await until('request', async () => (await room.read()).state === 'requesting');
      await room.evaluate(`document.body.innerHTML = ${JSON.stringify(call)}`);
      expect((await room.read()).state).toBe('live');
      expect(await room.evaluate('typeof globalThis.orbitAvatarTurn')).toBe('undefined');
      await room.evaluate(`document.querySelector('[role=region]').innerHTML =
        '<div data-caption-id><b data-speaker>Jo</b><span data-caption-text>Friday</span></div>'`);
      await until('first caption cue', async () => cue.mock.calls.length > 0);
      await room.evaluate(`document.querySelector('[data-caption-text]').textContent = 'Friday.'`);
      expect(await room.read()).toMatchObject({ avatarTurn: 1, captions: [{ speaker: 'Jo', text: 'Friday.' }] });
      expect(cue.mock.calls).toEqual([[1]]);
      await room.evaluate(`document.body.insertAdjacentHTML('beforeend','<h1>You are in the waiting room</h1>');
        document.querySelector('[data-speaker]').textContent = 'Ana'`);
      expect((await room.read()).state).toBe('waiting');
      expect(cue.mock.calls).toEqual([[1]]);
    } finally {
      await room.close();
    }
  });

  it('can reopen the same saved Chrome profile without sharing it with a guest', async ({ expect }) => {
    const home = makeHome().path;
    const first = await fixture(call, true, false, home);
    try {
      await first.evaluate('document.cookie="fixture=orbit; Secure; Max-Age=600"');
    } finally {
      await first.close();
    }
    for (const saved of [true, false]) {
      const next = await fixture(call, saved, false, saved ? home : undefined);
      try {
        expect(await next.evaluate('document.cookie === "fixture=orbit"')).toBe(saved);
      } finally {
        await next.close();
      }
    }
  });

  it('starts an ordinary browser without a window, a screen or a changed name', async ({ expect }) => {
    // A browser that asked these displays for a window would not start.
    vi.stubEnv('DISPLAY', ':4099');
    vi.stubEnv('WAYLAND_DISPLAY', 'wayland-none');
    try {
      const room = await guestCall(call + '<button>3</button>');
      try {
        await until('the call', async () => (await room.read()).state === 'live');
        expect(await room.read()).toMatchObject({ state: 'live', people: 3 });
        expect(await room.evaluate('navigator.userAgent.includes("Headless")')).toBe(process.platform !== 'linux' || program!.includes('headless'));
        expect(await room.evaluate('[document.visibilityState, innerWidth, navigator.webdriver].join()')).toBe('visible,1280,true');
      } finally {
        await room.close();
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('opens the chat in a window that the desktop made narrow', async ({ expect }) => {
    const narrow = '<style>@media (max-width: 800px) { [aria-label="Chat with everyone"] { display: none } }</style>';
    const room = await guestCall(narrow + call, true, 503);
    try {
      expect(await room.evaluate('outerWidth')).toBe(503);
      await until('the chat', async () => {
        const view = await room.read();
        return view.state === 'live' && view.chat;
      });
      expect(await room.send('Here.')).toBe(true);
      expect(await room.evaluate('document.body.dataset.reply')).toBe('Here.');
    } finally {
      await room.close();
    }
  });

  it.for([
    'You’re in the waiting room', 'Asking to join…', 'You’ll join the call when someone lets you in',
    'You were sent to the waiting room', 'Your request to join has been sent', 'Waiting for the host',
    'Waiting for a host', 'Wait until your host arrives', 'Someone will let you in soon',
  ])('keeps the guest out of chat and captions while Meet says %s, even with call controls visible', async (status, { expect }) => {
    const room = await fixture(lobby);
    try {
      await until('guest request', async () => (await room.read()).state === 'requesting');
      const held = `<h1>${status}</h1><button>Leave call</button><textarea aria-label="Send a message"></textarea>
        <button aria-label="Turn on captions" onclick="document.title='captions'">CC</button>`;
      await room.evaluate('document.body.innerHTML = ' + JSON.stringify(held));
      expect(await room.read()).toEqual({ state: 'waiting' });
      expect(await room.evaluate('document.title')).toBe('');
      expect(await room.send('too soon')).toBe(false);
      await room.evaluate('document.body.innerHTML = ' + JSON.stringify(call));
      expect(await room.read()).toMatchObject({ state: 'live' });
    } finally {
      await room.close();
    }
  });

  it('waits for a placeholder-only guest form after an optional sign-in link and knocks once', async ({ expect }) => {
    const room = await fixture('<a>Sign in to join faster</a>');
    try {
      expect(await room.read()).toEqual({ state: 'opening' });
      await room.evaluate(`document.body.insertAdjacentHTML('beforeend',
        '<input placeholder="Enter your name"><button aria-label="Ask to join (Ctrl + Enter)">Request</button>');
        document.querySelector("button").onclick = () => document.title += document.querySelector("input").value;`);
      await until('requesting admission', async () => (await room.read()).state === 'requesting');
      expect(await room.read()).toEqual({ state: 'requesting' });
      expect(await room.evaluate('document.title')).toBe('Sam (AI Bot) - transcribing');
    } finally {
      await room.close();
    }
  });

  it('allows the name field to load after bare sign-in text and ignores instructions about waiting', async ({ expect }) => {
    const room = await fixture('Sign in to join');
    try {
      expect(await room.read()).toEqual({ state: 'opening' });
      await room.evaluate('document.body.innerHTML = ' + JSON.stringify(lobby + '<p>After you ask, someone will let you in.</p>'));
      expect(await room.read()).toEqual({ state: 'opening' });
      expect(await room.read()).toEqual({ state: 'requesting' });
      expect(await room.evaluate('document.body.dataset.name')).toBe('Sam (AI Bot) - transcribing');
      expect(await room.read()).toEqual({ state: 'requesting' });
    } finally {
      await room.close();
    }
  });

  it('does not treat a sign-in requirement for another feature as a guest refusal', async ({ expect }) => {
    const room = await fixture('<p>You need to sign in to use effects.</p>');
    try {
      expect(await room.read()).toEqual({ state: 'opening' });
      await room.evaluate('document.body.innerHTML = ' + JSON.stringify(lobby));
      await until('guest request', async () => (await room.read()).state === 'requesting');
    } finally {
      await room.close();
    }
  });

  it('requires more than a Leave call button before using the meeting chat', async ({ expect }) => {
    const room = await fixture(lobby);
    try {
      await until('requesting admission', async () => (await room.read()).state === 'requesting');
      await room.evaluate(`document.body.innerHTML = '<button>Leave call</button><button disabled>Turn on captions</button><textarea aria-label="Send a message"></textarea>'`);
      expect(await room.read()).toEqual({ state: 'requesting' });
      expect(await room.send('too soon')).toBe(false);
      await room.evaluate(`document.body.insertAdjacentHTML('afterbegin', '<h1>You were denied entry</h1>')`);
      expect(await room.read()).toEqual({ state: 'denied' });
    } finally {
      await room.close();
    }
  });

  it.for([
    ['no_response', '<h1>No one responded to your request</h1>'],
    ['guests_blocked', '<div role="alert">Anonymous users cannot join this video call</div>'],
    ['blocked', '<h2>You are not allowed to join this video call</h2>'],
    ['denied', '<div role="dialog">Your request to join was declined</div>'],
    ['login', '<h1>You must be signed in to join this meeting</h1>'],
  ] as const)('honors %s despite leftover call controls', async ([state, notice], { expect }) => {
    const room = await fixture(lobby);
    try {
      await until('guest request', async () => (await room.read()).state === 'requesting');
      const stopped = notice + `<button>Leave call</button><textarea aria-label="Send a message"></textarea>
        <button onclick="document.title='captions'">Turn on captions</button>`;
      await room.evaluate('document.body.innerHTML = ' + JSON.stringify(stopped));
      expect(await room.read()).toEqual({ state });
      expect(await room.evaluate('document.title')).toBe('');
      expect(await room.send('too soon')).toBe(false);
    } finally {
      await room.close();
    }
  });

  it('stops on a mandatory sign-in notice over a stale guest form', async ({ expect }) => {
    const room = await fixture('<h1>You must sign in to join this meeting</h1>' + lobby);
    try {
      expect(await room.read()).toEqual({ state: 'login' });
      expect(await room.evaluate('document.querySelector("input").value')).toBe('');
    } finally {
      await room.close();
    }
  });

  it('ignores an inaccessible old sign-in screen and recognizes an associated guest label', async ({ expect }) => {
    const room = await fixture(`<section aria-hidden="true"><h1>You must sign in to join this meeting</h1></section>
      <label for="name">Your name</label><input id="name">
      <button onclick="document.title+=document.querySelector('input').value">Ask to join</button>`);
    try {
      expect(await room.read()).toEqual({ state: 'opening' });
      expect(await room.read()).toEqual({ state: 'requesting' });
      expect(await room.evaluate('document.title')).toBe('Sam (AI Bot) - transcribing');
    } finally {
      await room.close();
    }
  });

  it('keeps the guest in pre-join while the name form remains alongside early call controls', async ({ expect }) => {
    const room = await fixture(lobby + call);
    try {
      expect(await room.read()).toEqual({ state: 'opening' });
      expect(await room.read()).toEqual({ state: 'requesting' });
      expect(await room.read()).toEqual({ state: 'requesting' });
      expect(await room.evaluate('document.querySelector("textarea").hidden')).toBe(true);
      expect(await room.evaluate('document.body.dataset.name')).toBe('Sam (AI Bot) - transcribing');
      await room.evaluate('document.querySelector("input").remove(); document.querySelector("button").disabled = false');
      expect(await room.read()).toEqual({ state: 'requesting' });
      expect(await room.evaluate('document.querySelector("textarea").hidden')).toBe(true);
      await room.evaluate('document.body.innerHTML = ' + JSON.stringify(call));
      expect(await room.read()).toMatchObject({ state: 'live' });
    } finally {
      await room.close();
    }
  });

  it('recognizes a guest field named by visible aria-labelledby text', async ({ expect }) => {
    const room = await fixture(`<span id="name">Your name</span><input aria-labelledby="name">
      <button onclick="document.title+=document.querySelector('input').value">Ask to join</button>`);
    try {
      expect(await room.read()).toEqual({ state: 'opening' });
      expect(await room.read()).toEqual({ state: 'requesting' });
      expect(await room.evaluate('document.title')).toBe('Sam (AI Bot) - transcribing');
    } finally {
      await room.close();
    }
  });

  it('uses an accessible join button with a separate visible label, once', async ({ expect }) => {
    const room = await fixture(`<input placeholder="Your name"><span id="join">Ask to join</span>
      <button aria-labelledby="join" onclick="document.title+=document.querySelector('input').value">→</button>`);
    try {
      expect(await room.read()).toEqual({ state: 'opening' });
      expect(await room.read()).toEqual({ state: 'requesting' });
      expect(await room.read()).toEqual({ state: 'requesting' });
      expect(await room.evaluate('document.title')).toBe('Sam (AI Bot) - transcribing');
    } finally {
      await room.close();
    }
  });

  it('distinguishes quoted waiting messages in the call from actual admission notices', async ({ expect }) => {
    const room = await guestCall(call + `<div data-message-id="x"><h1>Asking to join</h1></div>
      <div class="Ge9Kpc" aria-live="polite">You were sent to the waiting room</div>`);
    try {
      expect(await room.read()).toMatchObject({ state: 'live', messages: [] });
      await room.evaluate(`document.body.insertAdjacentHTML('beforeend', '<div role="status">Jo is asking to join</div>')`);
      expect(await room.read()).toMatchObject({ state: 'live', messages: [] });
      await room.evaluate(`document.body.insertAdjacentHTML('afterbegin', '<h1>You were removed from this meeting</h1>')`);
      expect(await room.send('after removal')).toBe(false);
      expect(await room.read()).toEqual({ state: 'removed' });
    } finally {
      await room.close();
    }
  });

  it('ignores new waiting-room caption nodes inserted between the waiting and admission reads', async ({ expect }) => {
    const room = await guestCall('<h1>You are in the waiting room</h1>' + call);
    try {
      expect(await room.read()).toEqual({ state: 'waiting' });
      await room.evaluate(`document.querySelector('[role=region]').innerHTML =
        '<div><span data-caption-text>Only in the waiting room.</span></div>'`);
      await room.evaluate(`document.querySelector('h1').remove();
        document.querySelector('[role=region]').insertAdjacentHTML('beforeend',
          '<div><span data-caption-text>First admitted words.</span></div>')`);
      expect(await room.read()).toMatchObject({ state: 'live', captions: [{ text: 'First admitted words.' }] });
      await room.evaluate(`document.querySelector('[data-caption-text]').appendChild(document.createElement('i'))`);
      expect(await room.read()).toMatchObject({ state: 'live', captions: [] });
      await room.evaluate(`document.querySelector('[data-caption-text]').append('New sentence.')`);
      expect(await room.read()).toMatchObject({ state: 'live', captions: [{ text: 'New sentence.' }] });
    } finally {
      await room.close();
    }
  });

  it('reads a reused text node only after Meet clears its waiting-room words in the call', async ({ expect }) => {
    const room = await guestCall('<h1>Waiting for the host</h1>' + call);
    try {
      await room.evaluate(`document.querySelector('[role=region]').innerHTML =
        '<div data-caption-text>Private waiting-room text.</div>'`);
      expect(await room.read()).toEqual({ state: 'waiting' });
      await room.evaluate('document.querySelector("h1").remove()');
      expect(await room.read()).toMatchObject({ state: 'live', captions: [] });
      await room.evaluate(`document.querySelector('[data-caption-text]').firstChild.appendData(' Still private.')`);
      expect(await room.read()).toMatchObject({ state: 'live', captions: [] });
      await room.evaluate(`const words = document.querySelector('[data-caption-text]').firstChild;
        words.data = ''; words.data = 'We agreed to release on Friday.'`);
      expect(await room.read()).toMatchObject({ state: 'live', captions: [{ text: 'We agreed to release on Friday.' }] });
    } finally {
      await room.close();
    }
  });

  it('stops after the host ends the call even if controls remain on screen', async ({ expect }) => {
    const room = await guestCall(call);
    try {
      expect(await room.read()).toMatchObject({ state: 'live' });
      await room.evaluate(`document.body.insertAdjacentHTML('beforeend', '<h1>The host ended the meeting for everyone</h1>');
        document.querySelector('[aria-label="Leave call"]').onclick = () => document.body.dataset.clicked = 'left'`);
      expect(await room.read()).toEqual({ state: 'ended' });
      expect(await room.send('after ending')).toBe(false);
    } finally {
      expect(await room.close()).toBeUndefined();
    }
  });

  it('never chooses the signed-in Join here too option for a guest', async ({ expect }) => {
    const room = await fixture('<input placeholder="Your name"><button onclick="document.title=1">Join here too</button>');
    try {
      await room.read();
      expect(await room.read()).toEqual({ state: 'opening' });
      expect(await room.evaluate('document.title')).toBe('');
    } finally {
      await room.close();
    }
  });

  it('requires a verified guest request even in the background browser', async ({ expect }) => {
    const room = await fixture(call);
    try {
      expect(await room.read()).toEqual({ state: 'wrong_guest' });
      expect(await room.evaluate('document.querySelector("textarea").hidden')).toBe(true);
      expect(await room.send('unverified')).toBe(false);
    } finally {
      await room.close();
    }
  });

  it('uses the visible guest option and field, then Join now with a shortcut hint', async ({ expect }) => {
    const form = `<input aria-label="Your name" style="visibility:hidden"><input placeholder="Your name">
      <button style="visibility:hidden" onclick="document.title='stale'">Ask to join</button>
      <button onclick="document.title+=this.previousElementSibling.previousElementSibling.value">Join now (Ctrl + Enter)</button>`;
    const room = await fixture('<button aria-label="Other options">Continue as guest</button>');
    try {
      await room.evaluate('document.querySelector("button").onclick = () => document.body.innerHTML = ' + JSON.stringify(form));
      expect(await room.read()).toEqual({ state: 'opening' });
      expect(await room.evaluate('document.querySelectorAll("input").length')).toBe(2);
      expect(await room.read()).toEqual({ state: 'opening' });
      expect(await room.read()).toEqual({ state: 'requesting' });
      expect(await room.read()).toEqual({ state: 'requesting' });
      expect(await room.evaluate('document.title')).toBe('Sam (AI Bot) - transcribing');
    } finally {
      await room.close();
    }
  });

  it('will not shorten the disclosure to fit a guest name field', async ({ expect }) => {
    const room = await fixture('<input placeholder="Your name" maxlength="12"><button onclick="document.title=1">Ask to join</button>');
    try {
      expect(await room.read()).toEqual({ state: 'wrong_guest' });
      expect(await room.evaluate('document.querySelector("input").value')).toBe('');
      expect(await room.evaluate('document.title')).toBe('');
    } finally {
      await room.close();
    }
  });

  it('reads only visible caption regions and rows after admission', async ({ expect }) => {
    const room = await fixture(lobby);
    try {
      await until('guest request', async () => (await room.read()).state === 'requesting');
      await room.evaluate(`document.body.innerHTML = ${JSON.stringify(call)};
        const area = document.querySelector('[role=region]');
        area.insertAdjacentHTML('beforebegin', '<div role="region" aria-label="Captions" hidden><div data-caption-text>Private lobby</div></div>');
        area.innerHTML = '<div aria-hidden="true"><span data-caption-text>Hidden</span></div><div><span data-caption-text>We agreed.</span></div>'`);
      expect(await room.read()).toMatchObject({ state: 'live', captions: [{ text: 'We agreed.' }] });
      await room.evaluate(`document.querySelector('[aria-hidden=true]').firstChild.textContent = 'Still hidden'`);
      expect(await room.read()).toMatchObject({ captions: [] });
      await room.evaluate(`document.querySelector('[aria-hidden=true]').removeAttribute('aria-hidden')`);
      expect(await room.read()).toMatchObject({ captions: [{ text: 'Still hidden' }] });
    } finally {
      expect(await room.finish()).toMatchObject({ captions: [] });
    }
  });

  it('excludes a hidden earlier draft inside a caption, including after visibility changes', async ({ expect }) => {
    const room = await guestCall(call);
    try {
      await room.evaluate(`document.querySelector('[role=region]').innerHTML =
        '<div data-caption-text><span id="old" aria-hidden="true">Thursday.</span><span id="new">Friday.</span></div>'`);
      expect(await room.read()).toMatchObject({ captions: [{ text: 'Friday.' }] });
      await room.evaluate(`document.querySelector('#old').removeAttribute('aria-hidden');
        document.querySelector('#new').setAttribute('inert', '')`);
      expect(await room.read()).toMatchObject({ captions: [{ text: 'Thursday.' }] });
    } finally {
      await room.close();
    }
  });

  it('suspends chat and captions if sent back to the waiting room, then resumes without another request', async ({ expect }) => {
    const room = await fixture(lobby);
    try {
      await until('guest request', async () => (await room.read()).state === 'requesting');
      await room.evaluate(`document.body.innerHTML = ${JSON.stringify(call)};
        document.querySelector('textarea').hidden = false;
        document.querySelector('[role=region]').innerHTML = '<div><span data-caption-text>First decision.</span></div>'`);
      expect(await room.read()).toMatchObject({ state: 'live', chat: true, captions: [{ text: 'First decision.' }] });
      await room.evaluate(`document.body.insertAdjacentHTML('afterbegin', '<h1>You were sent to the waiting room</h1>');
        document.querySelector('[data-caption-text]').textContent = 'Private waiting room';
        document.body.insertAdjacentHTML('beforeend', '<div data-message-id="held">@Sam private question</div>')`);
      expect(await room.send('not in the call')).toBe(false);
      expect(await room.read()).toEqual({ state: 'waiting' });
      await room.evaluate('document.querySelector("h1").remove()');
      expect(await room.read()).toMatchObject({ state: 'live', captions: [], messages: [] });
      await room.evaluate(`document.querySelector('[data-caption-text]').textContent = 'Back in the call.'`);
      expect(await room.read()).toMatchObject({ captions: [{ text: 'Back in the call.' }] });
      await room.evaluate(`document.body.insertAdjacentHTML('afterbegin', '<h1>You’re in the waiting room</h1>');
        document.querySelector('[data-caption-text]').textContent = 'Private on exit'`);
    } finally {
      expect(await room.finish()).toMatchObject({ captions: [] });
    }
  });

  it('delivers the last in-call correction when the host sends the Bot back to waiting between reads', async ({ expect }) => {
    const room = await guestCall(call);
    try {
      await room.evaluate(`document.querySelector('[role=region]').innerHTML =
        '<div data-caption-text>We agreed on Thursday.</div>'`);
      const first = await room.read();
      if (first.state !== 'live') throw new Error('Expected admission');
      await room.evaluate(`document.querySelector('[data-caption-text]').textContent = 'We agreed on Friday.'`);
      await room.evaluate(`document.body.insertAdjacentHTML('afterbegin', '<h1>You’re in the waiting room</h1>');
        document.querySelector('[data-caption-text]').textContent = 'Private waiting message.'`);
      expect(await room.read()).toEqual({ state: 'waiting', beforeWaiting: {
        captions: [{ ...first.captions[0], text: 'We agreed on Friday.' }], overflow: false,
      } });
      expect(await room.read()).toEqual({ state: 'waiting' });
      await room.evaluate('document.querySelector("h1").remove()');
      expect(await room.read()).toMatchObject({ state: 'live', captions: [] });
    } finally {
      await room.close();
    }
  });

  it('waits for the host in a waiting room that has the controls of a call', async ({ expect }) => {
    const held = `<p>Please wait until a meeting host brings you into the call</p><button aria-label="Leave call"></button>
      <button aria-label="Chat with everyone" onclick="document.body.dataset.opened=1"></button><h2>Messages from the host</h2><textarea aria-label="Send a message"></textarea>`;
    const room = await fixture(`<button onclick='document.body.innerHTML=${JSON.stringify(held).replaceAll("'", '&#39;')}'>Ask to join</button>`, true);
    try {
      await until('the request', async () => (await room.read()).state === 'waiting');
      for (let i = 0; i < 3; i++) expect(await room.read()).toEqual({ state: 'waiting' });
      expect(await room.evaluate('document.body.dataset.opened')).toBeUndefined();
      await room.evaluate(`document.body.innerHTML=${JSON.stringify(call)}`);
      expect(await room.read()).toMatchObject({ state: 'live' });
      // Someone in the call can write the same words.
      await room.evaluate(`document.body.insertAdjacentHTML('beforeend','<p>Please wait until a meeting host brings you into the call</p>')`);
      expect(await room.read()).toMatchObject({ state: 'live' });
    } finally {
      await room.close();
    }
  });

  it('turns on captions after the chat took the cursor, but never types into a draft', async ({ expect }) => {
    const room = await guestCall(`<button aria-label="Leave call"></button><button aria-label="Captions and translation" aria-pressed="false"></button>
      <textarea aria-label="Send a message"></textarea><script>
        document.querySelector('textarea').focus();
        addEventListener('keydown', ({ key, target }) => {
          if (key === 'c' && target === document.body) document.body.insertAdjacentHTML('beforeend', '<div role="region" aria-label="Captions"></div>');
        });
      </script>`);
    try {
      await room.evaluate(`document.querySelector('textarea').value = 'A draft'`);
      expect(await room.read()).toMatchObject({ state: 'live', enabled: false, shortcut: false });
      expect(await room.evaluate(`document.querySelector('textarea').value`)).toBe('A draft');
      await room.evaluate(`document.querySelector('textarea').value = ''`);
      await until('captions', async () => {
        const view = await room.read();
        return view.state === 'live' && view.enabled;
      }, 10_000);
      expect(await room.evaluate(`document.querySelector('textarea').value`)).toBe('');
    } finally {
      await room.close();
    }
  });

  it('knocks once, watches revised captions and posts only to an empty Meet chat input', async ({ expect }) => {
    const room = await fixture(lobby);
    try {
      await until('requesting admission', async () => (await room.read()).state === 'requesting');
      expect(await room.evaluate('document.body.dataset.name')).toBe('Sam (AI Bot) - transcribing');
      expect(await room.evaluate('navigator.permissions.query({name:"microphone"}).then(p => p.state)')).toBe('denied');
      expect(await room.evaluate('navigator.permissions.query({name:"camera"}).then(p => p.state)')).toBe('denied');
      expect(await room.send('too soon')).toBe(false);
      await room.evaluate('document.body.innerHTML = "<h1>Asking to join</h1>"');
      expect(await room.read()).toEqual({ state: 'waiting' });
      await room.evaluate(`document.body.innerHTML=${JSON.stringify(call)}`);
      expect(await room.read()).toMatchObject({ state: 'live', chat: false });
      expect(await room.read()).toMatchObject({ state: 'live', enabled: true, chat: true, messages: [] });
      await room.evaluate(`document.querySelector('[role=region]').innerHTML='<div class="nMcdL"><span class="NWpY1d">Jo</span><span class="ygicle">We decided</span></div>'`);
      const partial = await room.read();
      if (partial.state !== 'live') throw new Error('did not enter');
      expect(partial.captions).toMatchObject([{ speaker: 'Jo', text: 'We decided' }]);
      await room.evaluate(`document.querySelector('.ygicle').textContent='We decided on Friday.';
        document.body.insertAdjacentHTML('beforeend','<div data-message-id="a">Hello</div><div data-message-id="b" data-is-self="true">@Sam, from the owner?</div><div data-message-id="c"><span class="poVWob">@Sam, when?</span></div>');`);
      expect(await room.read()).toMatchObject({
        captions: [{ id: partial.captions[0]?.id, speaker: 'Jo', text: 'We decided on Friday.' }], messages: ['@Sam, from the owner?', '@Sam, when?'],
      });
      expect(await room.read()).toMatchObject({ captions: [], messages: [] });
      expect(await room.send('Jo said "Friday".')).toBe(true);
      expect(await room.evaluate('document.body.dataset.reply')).toBe('Jo said "Friday".');
      await room.evaluate('document.querySelector("textarea").value="draft"');
      expect(await room.send('do not overwrite')).toBe(false);
      await room.evaluate('history.pushState({}, "", "/different")');
      expect((await room.read()).state).toBe('redirect');
      expect(await room.send('wrong room')).toBe(false);
    } finally {
      await room.close();
    }
  });

  it('sends each reply in its own room even when another window has focus', async ({ expect }) => {
    // Chrome can consume Enter when focus changes. Meet also offers a Send button.
    const roomHtml = call + `<button aria-label="Send message"
      onclick="const field=this.previousElementSibling;document.body.dataset.reply=field.value;field.value=''">Send</button>`;
    const first = await guestCall(roomHtml);
    try {
      const second = await guestCall(roomHtml);
      try {
        for (const room of [first, second]) {
          await until('opened chat', async () => {
            const screen = await room.read();
            return screen.state === 'live' && screen.chat;
          });
        }
        await first.background();
        expect(await Promise.all([first.send('Lime'), second.send('Peach')])).toEqual([true, true]);
        expect(await first.evaluate('document.body.dataset.reply')).toBe('Lime');
        expect(await second.evaluate('document.body.dataset.reply')).toBe('Peach');
      } finally {
        await second.close();
      }
    } finally {
      await first.close();
    }
  });

  it('replaces only an untouched reply left by a failed send', async ({ expect }) => {
    const room = await guestCall(call);
    try {
      await until('chat ready', async () => {
        const screen = await room.read();
        return screen.state === 'live' && screen.chat;
      });
      await room.evaluate(`window.chat = document.querySelector('textarea');
        window.send = chat.onkeydown; chat.onkeydown = (event) => event.preventDefault()`);
      expect(await room.send('Unsent reply')).toBe(false);
      expect(await room.evaluate('chat.value')).toBe('Unsent reply');
      await room.evaluate('chat.onkeydown = window.send');
      expect(await room.send('Next answer')).toBe(true);
      expect(await room.evaluate('document.body.dataset.reply')).toBe('Next answer');
      await room.evaluate('chat.onkeydown = (event) => event.preventDefault()');
      expect(await room.send('Another reply')).toBe(false);
      await room.evaluate(`chat.value = ''; chat.dispatchEvent(new Event('input')); chat.value = 'Another reply';
        chat.onkeydown = window.send`);
      expect(await room.send('Do not overwrite a user edit')).toBe(false);
      expect(await room.evaluate('chat.value')).toBe('Another reply');
      expect(await room.evaluate('document.body.dataset.reply')).toBe('Next answer');
    } finally {
      await room.close();
    }
  });

  it('handles multiple messages from a sender and ignores history on a reopened chat', async ({ expect }) => {
    const room = await fixture(`
      <button aria-label="Leave call"></button><button aria-label="Turn off captions (c)"></button>
      <button data-panel-id="2" onclick="document.querySelector('[role=textbox]').hidden=false">forum</button>
      <div class="Ge9Kpc" role="list" aria-live="polite">
        <div class="Ss4fHf"><span class="poVWob">Jo</span><p jsname="dTKtvb">@Sam before admission</p></div>
      </div>
      <div hidden contenteditable="true" role="textbox" aria-label="Send a message to everyone"
        onkeydown="if(event.key==='Enter'){event.preventDefault();this.nextElementSibling.click()}"></div>
      <button aria-label="Send message"
        onclick="const field=this.previousElementSibling;document.body.dataset.reply=field.textContent;field.textContent=''">Send</button>
    `, true);
    try {
      await until('chat panel', async () => {
        const screen = await room.read();
        return screen.state === 'live' && screen.chat;
      });
      expect(await room.read()).toMatchObject({ messages: [] });
      await room.evaluate(`
        document.querySelector('.Ss4fHf').insertAdjacentHTML('beforeend', '<p jsname="dTKtvb">hello</p><p jsname="dTKtvb">@Sam recap</p>');
        document.querySelector('[role=list]').insertAdjacentHTML('beforeend',
          '<div class="Ss4fHf"><span class="poVWob">You</span><p jsname="dTKtvb">Sam: my own question</p></div>' +
          '<div data-message-id="42"><p jsname="dTKtvb">@Sam what did we agree on?</p></div>' +
          '<div data-message-id="43">@Sam what about lunch?</div>' +
          '<div data-message-id="44">@Samuel recap</div>');`);
      expect(await room.read()).toMatchObject({ messages: ['@Sam recap', 'Sam: my own question', '@Sam what did we agree on?', '@Sam what about lunch?'] });
      expect(await room.send('The next step is a demo.')).toBe(true);
      expect(await room.evaluate('document.body.dataset.reply')).toBe('The next step is a demo.');
      expect(await room.read()).toMatchObject({ messages: [] });
      await room.evaluate('document.body.innerHTML = document.body.innerHTML');
      expect(await room.read()).toMatchObject({ chat: true, messages: [] });
    } finally {
      await room.close();
    }
  });

  // Meet's chat in a call of a Workspace account. Chrome versions differ in whether the frame shares the process of Meet.
  it.for<[string, number, string[]]>([['in its own process', 1, ['--isolate-origins=https://chat.google.com']], ['in the process of Meet', 0, []]])(
    'answers in the frame of Google Chat %s, not to its history or its own replies', async ([, processes, args], { expect }) => {
      const row = (id: string, text: string) => `<div role="listitem" data-message-id="${id}"><div>Liam</div><div>2:31 PM</div><div>${text}</div><button data-message-id="${id}">Pin</button></div>`;
      const frame = `<div role="list">${row('old', '@Sam what about last week?')}</div>
        <div contenteditable role="textbox" aria-label="History is on"></div><button aria-label="Send message">Send</button>
        <script>const field = document.querySelector('[role=textbox]');
          document.querySelector('[aria-label="Send message"]').onclick = () => { document.body.dataset.reply = field.textContent; field.textContent = ''; };
          addEventListener('message', ({ data }) => document.querySelector('[role=list]').insertAdjacentHTML('beforeend', data));
          setInterval(() => parent.postMessage(document.body.dataset.reply ?? '', '*'), 50)</script>`;
      const room = await fixture(`<button aria-label="Leave call"></button><button aria-label="Turn off captions"></button>
        <button aria-label="Chat with everyone" onclick="document.body.dataset.presses = Number(document.body.dataset.presses ?? 0) + 1;
          if (!document.querySelector('iframe')) document.body.insertAdjacentHTML('beforeend', '<iframe src=&quot;https://chat.google.com/embed/space/x&quot; style=&quot;width:400px;height:300px&quot;></iframe>')"></button>
        <script>addEventListener('message', ({ data }) => (document.body.dataset.reply = data))</script>`, true, true, undefined, { frame, args: ['--disable-features=OriginKeyedProcessesByDefault', ...args] });
      try {
        await until('the chat in the frame', async () => {
          const screen = await room.read();
          return screen.state === 'live' && screen.chat;
        });
        expect(await room.frameProcesses()).toBe(processes);
        const heard: string[] = [];
        const listen = async () => {
          const screen = await room.read();
          if (screen.state === 'live') heard.push(...screen.messages);
          return heard.length > 0;
        };
        const from = Date.now();
        await until('the history to pass', async () => { await listen(); return Date.now() - from > 3_000; });
        expect(heard).toEqual([]);
        await room.evaluate(`document.querySelector('iframe').contentWindow.postMessage(${JSON.stringify(row('own', 'Sam (AI): hello') + row('new', '@Sam what did we decide?'))}, '*')`);
        await until('the question', listen);
        expect(heard).toEqual(['@Sam what did we decide?']);
        expect(await room.send('Sam (AI): Friday.')).toBe(true);
        await until('the reply', async () => await room.evaluate('document.body.dataset.reply') === 'Sam (AI): Friday.');
        expect(await room.evaluate('document.body.dataset.presses')).toBe('1');
        expect(await room.outline()).toMatchObject([{ host: 'meet.google.com', isNamed: false, frames: 1 }, { host: 'chat.google.com', isNamed: true }]);
      } finally {
        await room.close();
      }
    });

  it('finds a field that is named by the element around it', async ({ expect }) => {
    const room = await guestCall(`<button aria-label="Leave call"></button><button aria-label="Turn off captions"></button>
      <div aria-label="Send a message to everyone"><div contenteditable="true"></div></div><div aria-label="Notes"><div contenteditable="true"></div></div>`);
    try {
      expect(await room.read()).toMatchObject({ state: 'live', chat: true });
    } finally {
      await room.close();
    }
  });

  it('reads multi-part captions without opening chat when replies are off', async ({ expect }) => {
    const room = await guestCall(call, false);
    try {
      await until('captions enabled', async () => {
        const screen = await room.read();
        return screen.state === 'live' && screen.enabled;
      });
      await room.evaluate(`document.querySelector('[role=region]').innerHTML =
        '<div class="TBMuR"><b class="zs7s8d">Ana</b><span class="iTTPOb">I will</span><span class="iTTPOb">follow up.</span></div>'`);
      expect(await room.read()).toMatchObject({ chat: false, captions: [{ speaker: 'Ana', text: 'I will follow up.' }] });
      await room.evaluate(`document.querySelector('[role=region]').insertAdjacentHTML('beforeend',
        '<div class="nMcdL"><span class="NWpY1d">Ali</span><div class="ygicle"><span class="bh44bd">Thanks</span></div></div>')`);
      expect(await room.read()).toMatchObject({ captions: [{ speaker: 'Ali', text: 'Thanks' }] });
      expect(await room.evaluate('document.querySelector("textarea").hidden')).toBe(true);
      expect(await room.send('do not post')).toBe(false);
    } finally {
      await room.close();
    }
  });

  it('keeps both speakers when Meet reuses a caption row between reads', async ({ expect }) => {
    const room = await guestCall(call, false);
    try {
      await until('admitted', async () => (await room.read()).state === 'live');
      await room.evaluate(`document.querySelector('[role=region]').innerHTML =
        '<div class="nMcdL"><span class="NWpY1d">Ana</span><span class="ygicle">We agreed on Friday.</span></div>'`);
      await room.evaluate(`document.querySelector('.NWpY1d').textContent = 'Jo';
        document.querySelector('.ygicle').textContent = 'I will invite';`);
      const result = await room.read();
      if (result.state !== 'live') throw new Error('did not enter');
      expect(result.captions).toMatchObject([
        { speaker: 'Ana', text: 'We agreed on Friday.' }, { speaker: 'Jo', text: 'I will invite' },
      ]);
      const id = result.captions[1]!.id;
      expect(id).not.toBe(result.captions[0]!.id);
      await room.evaluate(`document.querySelector('.ygicle').textContent = 'I will invite Pat.'`);
      expect(await room.read()).toMatchObject({ captions: [{ id, speaker: 'Jo', text: 'I will invite Pat.' }] });
      await room.evaluate(`document.querySelector('[role=region]').innerHTML =
        '<div class="nMcdL"><span class="NWpY1d"></span><span class="ygicle">Thank you.</span></div>'`);
      const unnamed = await room.read();
      if (unnamed.state !== 'live') throw new Error('call ended');
      await room.evaluate(`document.querySelector('.NWpY1d').textContent = 'Pat'`);
      expect(await room.read()).toMatchObject({
        captions: [{ id: unnamed.captions[0]!.id, speaker: 'Pat', text: 'Thank you.' }],
      });
    } finally {
      await room.close();
    }
  });

  it.for(['', 'Ana'])('keeps the earlier decision when the next speaker still reads "%s" for a frame', async (interim, { expect }) => {
    const room = await guestCall(call, false);
    const notes = new MeetingNotes({ redact: (text) => text });
    try {
      await until('admitted', async () => (await room.read()).state === 'live');
      await room.evaluate(`document.querySelector('[role=region]').innerHTML =
        '<div class="nMcdL"><span class="NWpY1d"></span><span class="ygicle"></span></div>'`);
      const frame = async (speaker: string, words: string) => {
        await room.evaluate(`document.querySelector('.NWpY1d').textContent = ${JSON.stringify(speaker)};
          document.querySelector('.ygicle').textContent = ${JSON.stringify(words)}`);
        const result = await room.read();
        if (result.state !== 'live') throw new Error('call ended');
        notes.add(result.captions);
      };
      await frame('Ana', 'We agreed on Friday.');
      await frame(interim, 'I will invite');
      await frame('Jo', 'I will invite');
      await frame('Jo', 'I will invite Pat.');
      expect(notes.transcript()).toBe('Ana: We agreed on Friday.\nJo: I will invite Pat.');
      expect(notes.answer('What did we decide?')).toBe('Ana: We agreed on Friday.');
    } finally {
      await room.close();
    }
  });

  it('keeps sentences that scroll off a single caption row while the rest is revised', async ({ expect }) => {
    const room = await guestCall(call, false);
    try {
      await until('admitted', async () => (await room.read()).state === 'live');
      await room.evaluate(`document.querySelector('[role=region]').innerHTML =
        '<div class="nMcdL"><span class="NWpY1d">Jo</span><span class="ygicle">We chose A. Kai will send the prototype by noon.</span></div>'`);
      const first = await room.read();
      if (first.state !== 'live') throw new Error('Expected an active call');
      const id = first.captions[0]!.id;
      const revise = (text: string) => room.evaluate('document.querySelector(".ygicle").textContent = ' + JSON.stringify(text));
      await revise('Kai will send the prototype by noon. Can Jo review it?');
      await revise('Kai will send the prototype by noon. Can Sam review it?');
      expect(await room.read()).toMatchObject({ captions: [{ id, text: 'We chose A. Kai will send the prototype by noon. Can Sam review it?' }] });
      await revise('Can Sam review it? We will follow up.');
      const whole = 'We chose A. Kai will send the prototype by noon. Can Sam review it? We will follow up.';
      expect(await room.read()).toMatchObject({ captions: [{ id, text: whole }] });
      await revise(whole);
      expect(await room.read()).toMatchObject({ captions: [{ id, text: whole }] });
      await revise('Okay. So we ship');
      await revise('So we ship Friday. Okay. Sounds good');
      await revise('Okay. Sounds good then');
      expect(await room.read()).toMatchObject({ captions: [{ id, text: 'Okay. So we ship Friday. Okay. Sounds good then' }] });
    } finally {
      await room.close();
    }
  });

  it('keeps a decision when a scroll and a correction arrive together', async ({ expect }) => {
    const room = await guestCall(call, false);
    try {
      await until('admitted', async () => (await room.read()).state === 'live');
      await room.evaluate(`document.querySelector('[role=region]').innerHTML =
        '<div class="nMcdL"><span class="ygicle">Okay. So we ship</span></div>'`);
      const revise = (text: string) => room.evaluate('document.querySelector(".ygicle").textContent = ' + JSON.stringify(text));
      await revise('So we ship Friday. Okay. Sounds good');
      await revise('Okay. Sounds great');
      const final = 'Okay. So we ship Friday. Okay. Sounds great';
      expect(await room.read()).toMatchObject({ captions: [{ text: final }] });
      await revise(final);
      expect(await room.read()).toMatchObject({ captions: [{ text: final }] });
    } finally {
      await room.close();
    }
  });

  it('prefers a longer overlap when consecutive sentences start with the same words', async ({ expect }) => {
    const room = await guestCall(call, false);
    try {
      await until('admitted', async () => (await room.read()).state === 'live');
      await room.evaluate(`document.querySelector('[role=region]').innerHTML =
        '<div class="nMcdL"><span class="ygicle">We will send the contract. We will call you</span></div>'`);
      await room.evaluate(`document.querySelector('.ygicle').textContent = 'We will call Sam tomorrow.'`);
      expect(await room.read()).toMatchObject({
        captions: [{ text: 'We will send the contract. We will call Sam tomorrow.' }],
      });
    } finally {
      await room.close();
    }
  });

  it('tells a hidden control bar apart from removal or a normal end', async ({ expect }) => {
    const room = await guestCall(call, false);
    try {
      await until('admitted', async () => (await room.read()).state === 'live');
      await room.evaluate(`document.querySelector('button').hidden = true;
        document.body.insertAdjacentHTML('beforeend','<div data-message-id="x"><h2>You were removed from the meeting</h2></div>')`);
      expect((await room.read()).state).toBe('gone');
      await room.evaluate("document.querySelector('button').hidden = false");
      expect((await room.read()).state).toBe('live');
      await room.evaluate('document.body.innerHTML = "<h1>The host ended the meeting for everyone</h1>"');
      expect((await room.read()).state).toBe('ended');
      await room.evaluate('document.body.innerHTML = "<h1>You were removed from the meeting</h1>"');
      expect((await room.read()).state).toBe('removed');
    } finally {
      await room.close();
    }
  });

  it('recognizes a sign-in redirect that replaces the document after opening', async ({ expect }) => {
    const room = await fixture(lobby);
    try {
      await until('initial page', async () => (await room.evaluate('location.origin')) === 'https://meet.google.com');
      await room.evaluate('location.href="https://accounts.google.com/ServiceLogin"');
      await until('login page', async () => (await room.evaluate('location.origin')) === 'https://accounts.google.com');
      expect((await room.read()).state).toBe('login');
      expect(await room.evaluate('document.querySelector("input").value')).toBe('');
    } finally {
      await room.close();
    }
  });

  it('never repeats an unacknowledged join click or a join on a reloaded page', async ({ expect }) => {
    const room = await fixture('<input aria-label="Your name"><button onclick="document.title += 1">Ask to join</button>');
    try {
      await until('first knock', async () => (await room.read()).state === 'requesting');
      expect((await room.read()).state).toBe('requesting');
      expect((await room.read()).state).toBe('requesting');
      expect(await room.evaluate('document.title')).toBe('1');
      await room.evaluate('location.reload()');
      await until('replacement document', async () => await room.evaluate('document.title === "" && !!document.querySelector("input")'));
      expect((await room.read()).state).toBe('reloaded');
      expect(await room.evaluate('document.querySelector("input").value')).toBe('');
    } finally {
      await room.close();
    }
  });

  it('keeps a long presentation through a slow read and hangs up when asked', async ({ expect }) => {
    const room = await guestCall(call, false);
    const waiting = gate();
    try {
      await until('in the call', async () => (await room.read()).state === 'live');
      await room.evaluate(`
        document.querySelector('[aria-label="Leave call"]').onclick = () => document.body.dataset.clicked = 'left';
        document.querySelector('[role=region]').innerHTML =
          '<div class="nMcdL"><span class="ygicle">' + 'the slides '.repeat(1000) + 'Friday.</span></div>';`);
      room.hold(waiting.opened);
      await expect(room.read(AbortSignal.timeout(25))).rejects.toMatchObject({ name: 'TimeoutError' });
      waiting.open();
      const next = await room.read();
      expect(next).toMatchObject({ state: 'live', overflow: false, captions: [{ text: 'the slides '.repeat(1000) + 'Friday.' }] });
      expect(await room.read()).toMatchObject({ captions: [] });
    } finally {
      waiting.open();
      expect(await room.close()).toBe('left');
    }
  });

  it('accepts the no-media confirmation even when Meet shows it after asking to join', async ({ expect }) => {
    const room = await fixture(lobby);
    try {
      await until('asked to join', async () => (await room.read()).state === 'requesting');
      await room.evaluate(`document.body.innerHTML =
        '<button onclick="this.remove()">Join without microphone and camera</button>'`);
      await room.read();
      expect(await room.evaluate('document.querySelector("button") === null')).toBe(true);
      expect((await room.read()).state).toBe('requesting');
    } finally {
      await room.close();
    }
  });

  it('handles the no-media confirmation before trusting call controls behind it', async ({ expect }) => {
    const room = await guestCall(`<div role="dialog"><button onclick="document.title += 1">
      Join without microphone and camera</button></div>` + call);
    try {
      expect(await room.read()).toEqual({ state: 'requesting' });
      expect(await room.read()).toEqual({ state: 'requesting' });
      expect(await room.evaluate('document.title')).toBe('1');
      expect(await room.evaluate('document.querySelector("textarea").hidden')).toBe(true);
      expect(await room.send('too soon')).toBe(false);
      await room.evaluate('document.querySelector("[role=dialog]").remove()');
      expect(await room.read()).toMatchObject({ state: 'live' });
    } finally {
      await room.close();
    }
  });

  it('returns a final correction if the call ends between reads', async ({ expect }) => {
    const room = await guestCall(call, false);
    let final;
    try {
      await until('entered', async () => (await room.read()).state === 'live');
      await room.evaluate(`document.querySelector('[role=region]').innerHTML =
        '<div class="nMcdL"><span class="NWpY1d">Jo</span><span class="ygicle">We agreed</span></div>'`);
      expect(await room.read()).toMatchObject({ captions: [{ text: 'We agreed' }] });
      await room.evaluate(`document.querySelector('.ygicle').textContent = 'We agreed on Monday.';
        document.querySelector('[aria-label="Leave call"]').remove();`);
      expect((await room.read()).state).toBe('gone');
    } finally {
      final = await room.finish();
    }
    expect(final).toMatchObject({ captions: [{ speaker: 'Jo', text: 'We agreed on Monday.' }] });
  });

  it('keeps the last words if Meet replaces the caption region just before leaving', async ({ expect }) => {
    const room = await guestCall(call, false);
    try {
      expect(await room.read()).toMatchObject({ state: 'live', captions: [] });
      await room.evaluate(`document.querySelector('[role=region]').outerHTML =
        '<div role="region" aria-label="Captions"><div data-caption-text>Correction, Friday.</div></div>'`);
    } finally {
      expect(await room.finish()).toMatchObject({ captions: [{ text: 'Correction, Friday.' }] });
    }
  });

  it.for(['Continue as guest', 'Join as a guest'])('chooses %s before entering its name, but never for a signed-in Bot', async (label, { expect }) => {
    const choice = `<h1>Sign in to join with your account</h1><button>Sign in with Google</button>
      <button onclick='document.body.dataset.guest="yes"; document.body.innerHTML=${JSON.stringify(lobby).replaceAll("'", '&#39;')}'>${label}</button>`;
    const guest = await fixture(choice);
    try {
      await until('requesting admission', async () => (await guest.read()).state === 'requesting');
      expect(await guest.evaluate('document.body.dataset.name')).toBe('Sam (AI Bot) - transcribing');
    } finally {
      await guest.close();
    }
    const account = await fixture(choice, true);
    try {
      expect(await account.read()).toEqual({ state: 'login' });
      expect(await account.evaluate('document.body.dataset.guest')).toBeUndefined();
    } finally {
      await account.close();
    }
  });

  it.for(['button', 'menuitem'])('joins beside an account that is already in the call, using a %s, without taking the call over', async (role, { expect }) => {
    const log = (name: string) => `document.body.dataset.log=(document.body.dataset.log||'')+'${name} '`;
    const room = await fixture(`<button aria-label="Turn off microphone" onclick="${log('mute')}; this.remove()"></button>
      <button onclick="${log('switch')}">Switch here</button>
      <button onclick="${log('more')}; setTimeout(() => document.querySelector('#beside').hidden=false, 50)">Other ways to join</button>
      <div role="${role}" id="beside" tabindex="0" hidden onclick="${log('beside')}; this.remove()">Join here too</div>`, true);
    try {
      await until('waiting for the call', async () => (await room.read()).state === 'requesting');
      expect(await room.evaluate('document.body.dataset.log')).toBe('mute more beside ');
    } finally {
      await room.close();
    }
  });

  it('presses each lobby step once, even if Meet is slow to move on', async ({ expect }) => {
    const count = (name: string) => `document.body.dataset.${name}=Number(document.body.dataset.${name}||0)+1`;
    const guest = await fixture(`<button onclick="${count('guest')}">Continue as guest</button>`);
    try {
      for (let i = 0; i < 4; i++) expect(await guest.read()).toEqual({ state: 'opening' });
      expect(await guest.evaluate('document.body.dataset.guest')).toBe('1');
    } finally {
      await guest.close();
    }
    const camera = await fixture(`<button aria-label="Turn off camera" onclick="${count('camera')}"></button><button>Join now</button>`, true);
    try {
      for (let i = 0; i < 4; i++) expect(await camera.read()).toEqual({ state: 'opening' });
      expect(await camera.evaluate('document.body.dataset.camera')).toBe('1');
    } finally {
      await camera.close();
    }
    const beside = await fixture(`<button onclick="${count('entry')}; document.querySelector('#media').hidden=false">Join here too</button>
      <button id="media" hidden onclick="${count('media')}">Join without microphone and camera</button>`, true);
    try {
      for (let i = 0; i < 4; i++) await beside.read();
      expect(await beside.evaluate('document.body.dataset.entry + document.body.dataset.media')).toBe('11');
    } finally {
      await beside.close();
    }
  });

  it('tries a lobby step again when Meet draws the control before it works', async ({ expect }) => {
    const room = await fixture(`<button>Switch here</button><button id="more">Other ways to join</button>
      <button id="beside" hidden onclick="this.remove()">Join here too</button>`, true);
    try {
      expect(await room.read()).toEqual({ state: 'opening' });
      await room.evaluate('document.querySelector("#more").onclick = () => { document.querySelector("#beside").hidden = false }');
      await until('joining beside', async () => (await room.read()).state === 'requesting');
    } finally {
      await room.close();
    }
  });

  it('turns the camera off even when the microphone control is disabled', async ({ expect }) => {
    const room = await fixture(`<button aria-label="Turn off microphone" disabled></button>
      <button aria-label="Turn off camera" onclick="document.body.dataset.camera='off'; this.remove()"></button>
      <button onclick="document.body.dataset.joined=document.body.dataset.camera||'on'; this.remove()">Join now</button>`, true);
    try {
      await until('joining', async () => (await room.read()).state === 'requesting');
      expect(await room.evaluate('document.body.dataset.joined')).toBe('off');
    } finally {
      await room.close();
    }
  });

  it('turns off both media controls by their visible actions before submitting the guest name', async ({ expect }) => {
    const room = await fixture(`<button aria-label="Microphone" onclick="document.title+='mic-'; this.remove()">Turn off microphone</button>
      <button aria-label="Camera" onclick="document.title+='camera-'; this.remove()">Turn off your camera</button>
      <input placeholder="Your name"><button onclick="document.title+=document.querySelector('input').value">Ask to join</button>`);
    try {
      await until('requesting admission', async () => (await room.read()).state === 'requesting');
      expect(await room.evaluate('document.title')).toBe('mic-camera-Sam (AI Bot) - transcribing');
    } finally {
      await room.close();
    }
  });

  it('leaves other ways to join alone on a normal lobby', async ({ expect }) => {
    const room = await fixture('<button onclick="document.body.dataset.more=1">Other ways to join</button><button onclick="this.disabled=true">Join now</button>', true);
    try {
      expect(await room.read()).toEqual({ state: 'requesting' });
      expect(await room.evaluate('document.body.dataset.more')).toBeUndefined();
    } finally {
      await room.close();
    }
  });

  it('waits for a document body instead of losing contact while Meet loads', async ({ expect }) => {
    const room = await fixture(lobby);
    try {
      await room.evaluate('window.lobby = document.body; document.body.remove()');
      expect(await room.read()).toEqual({ state: 'opening' });
      await room.evaluate('document.documentElement.append(window.lobby)');
      expect(await room.read()).toEqual({ state: 'opening' });
      expect(await room.read()).toEqual({ state: 'requesting' });
    } finally {
      await room.close();
    }
  });

  // The media dialog hid the actual result from the accessibility tree.
  const refused = `<h1>You can't join this video call</h1><button>Return to home screen</button><button>Submit feedback</button>
    <h2>Your meeting is safe</h2><p>No one can join a meeting unless invited or admitted by the host</p>`;
  const mediaDialog = `<div role="dialog" aria-modal="true"><button onclick="document.querySelector('main').removeAttribute('aria-hidden');this.parentNode.remove()">Continue without microphone and camera</button></div>`;

  it('recognizes a guest refusal before Google offered a request, even behind the media dialog', async ({ expect }) => {
    const room = await fixture(`<main aria-hidden="true">${refused}</main>${mediaDialog}`);
    try {
      await room.evaluate('document.addEventListener("click", e => document.title += e.target.innerText)');
      expect(await room.read()).toEqual({ state: 'opening' });
      expect(await room.read()).toEqual({ state: 'no_guest_entry' });
      expect(await room.evaluate('document.title')).toBe('Continue without microphone and camera');
    } finally {
      await room.close();
    }
  });

  it('reports a pre-form refusal even if stale call controls are present', async ({ expect }) => {
    const room = await fixture(refused + call);
    try {
      expect(await room.read()).toEqual({ state: 'no_guest_entry' });
      expect(await room.send('never admitted')).toBe(false);
      expect(await room.evaluate('document.querySelector("textarea").hidden')).toBe(true);
    } finally {
      await room.close();
    }
  });

  it('uses an available guest form despite incidental help text and distinguishes a later refusal', async ({ expect }) => {
    const room = await fixture(`<main aria-hidden="true">${lobby}<a>If you can’t join, check your setup</a></main>${mediaDialog}`);
    try {
      expect(await room.read()).toEqual({ state: 'opening' });
      expect(await room.read()).toEqual({ state: 'opening' });
      expect(await room.read()).toEqual({ state: 'requesting' });
      expect(await room.evaluate('document.body.dataset.name')).toBe('Sam (AI Bot) - transcribing');
      expect(await room.read()).toEqual({ state: 'requesting' });
      await room.evaluate('document.body.innerHTML = ' + JSON.stringify(refused));
      expect(await room.read()).toEqual({ state: 'blocked' });
    } finally {
      await room.close();
    }
  });

  it.for([
    '<div role="alert">You can’t join this video call</div>',
    '<p>You are not allowed to join this video call</p>',
    '<p>Only people in this organization can join</p>',
  ])('stops on an explicit refusal even with a stale guest form, %s', async (notice, { expect }) => {
    const room = await fixture(notice + lobby);
    try {
      expect(await room.read()).toEqual({ state: 'blocked' });
      expect(await room.evaluate('document.querySelector("input").value')).toBe('');
    } finally {
      await room.close();
    }
  });

  it.for([
    // Copied from Meet on 2026-12-27 for a guest and a code that matches no meeting.
    ['blocked', refused],
    ['unsupported', '<h1>Your browser is not supported</h1>'],
    ['unsupported', '<h1>Your browser is not supported</h1><button>Continue as guest</button>'],
    ['blocked', "<h1>You can't join this video call</h1><button>Continue as guest</button>"],
  ] as const)('reports a page that is %s', async ([state, html], { expect }) => {
    const room = await fixture(html, true);
    try {
      expect(await room.read()).toEqual({ state });
    } finally {
      await room.close();
    }
  });

  it('withdraws a pending join request before closing Chrome', async ({ expect }) => {
    const room = await fixture(lobby + '<button onclick="document.body.dataset.clicked=\'cancelled\'">Cancel request</button>');
    try {
      await until('asked to join', async () => (await room.read()).state === 'requesting');
    } finally {
      expect(await room.close()).toBe('cancelled');
    }
  });

  it.each([
    ['sign-in required', 'Sign in to join', false, 'login'],
    ['guests prohibited', 'Anonymous users cannot join this video call', false, 'guests_blocked'],
    ['no answer', 'No one responded to your request', false, 'no_response'],
    ['guest declined', 'Your request to join was denied', false, 'denied'],
    ['signed-out profile', lobby, true, 'login'],
    ['denied by the host', 'Someone denied your request', false, 'denied'],
    ['blocked in this browser', 'You can’t join this video call', false, 'blocked'],
    ['invalid link', 'Check your meeting code', false, 'invalid'],
  ] as const)('detects %s before taking notes', async (_reason, page, signedIn, expected) => {
    const room = await fixture(page, signedIn);
    try {
      await until('a terminal result', async () => (await room.read()).state === expected);
    } finally {
      await room.close();
    }
  });
});
