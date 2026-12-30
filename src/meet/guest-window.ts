import { spawn, type ChildProcess } from 'node:child_process';
import { hash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { untilAborted } from '../abort.js';
import { browserFlags, desktopEnvironment, installCAs, type ChromiumOptions } from '../browser/chromium.js';
import { startPublicProxy } from '../browser/proxy.js';
import { kill, ownerEnv } from '../process.js';
import { trustedCAs } from '../trusted-ca.js';
import { avatarBrowser } from './avatar-video.js';
import { installElectronGuest } from './electron-guest.js';
import { hiddenWindow, type HiddenWindow } from './hidden-window.js';
import { LocalSpeech, transcribeLocal, type AudioChunk, type SpeechConfig } from './local-speech.js';
import { MAX_TEXT } from './notes.js';
import { MEET_PAGE } from './page.js';
import { isIntegrated, screenReader, type Join, type LeaveResult, type MeetTab, type Screen, type TabAction, type TabView } from './tab.js';

const HOST = 'org.skydocked.meet';

function guestReader({ code, name, replies, avatarFrame, entry = 'manual' }: Join, speech: boolean) {
  return `
    const reader = (${MEET_PAGE})(...${JSON.stringify([code, name, false, replies, MAX_TEXT, false, entry, !!avatarFrame])});
    port.onMessage.addListener(async ({id, action, text}) => {
      try {
        let result = false;
        if (action === 'read') {
          result = await reader.step(false);
          ${speech ? 'Object.assign(result, speechResult(result, false));' : ''}
        }
        if (action === 'leave') {
          ${speech ? 'const audio = speechResult(null, true);' : ''}
          result = reader.leave();
          ${speech ? 'Object.assign(result, audio);' : ''}
        }
        if (action === 'reply' && reader.write(text) && reader.send()) {
          for (let i = 0; i < 10 && !result; i++) {
            await new Promise(resolve => setTimeout(resolve, 100));
            result = reader.submitted();
          }
        }
        port.postMessage({ id, result });
      } catch { port.postMessage({ id, failed: true }); }
    });
  `;
}

// A fresh extension has access only to this meeting's top-level document.
// It never attaches to an existing browser. A reload ends the connection.
function install(profile: string, socketPath: string, pages: string[], reader: string, video: boolean) {
  const extension = join(profile, 'companion');
  const id = hash('sha256', extension).slice(0, 32).replace(/./g, (digit) => String.fromCharCode(97 + parseInt(digit, 16)));
  const hosts = join(profile, 'NativeMessagingHosts');
  mkdirSync(extension);
  mkdirSync(hosts);
  mkdirSync(join(profile, 'Default'));
  writeFileSync(join(profile, 'Default', 'Preferences'), JSON.stringify({
    signin: { allowed: false }, credentials_enable_service: false,
    profile: {
      default_content_setting_values: { media_stream_mic: 2, media_stream_camera: 2, notifications: 2, automatic_downloads: 2 },
      ...(video && { content_settings: { exceptions: { media_stream_camera: { 'https://meet.google.com:443,*': { setting: 1 } } } } }),
    },
  }));
  writeFileSync(join(extension, 'manifest.json'), JSON.stringify({
    manifest_version: 3, version: '1.0', name: 'Skydocked guest notes',
    permissions: ['nativeMessaging'], background: { service_worker: 'worker.js' },
    content_scripts: [{ matches: pages.flatMap(page => [page, page + '?*']), js: ['meeting.js'], run_at: 'document_start' }],
  }));
  writeFileSync(join(extension, 'worker.js'), `
    let target, page, local, closed = false;
    const pending = new Map();
    function unavailable(id, action) {
      local.postMessage({ id, result: action === 'read'
        ? { state: closed ? 'window_closed' : 'opening' } : false });
    }
    function disconnect() {
      // A navigation can discard the document after a command was sent.
      // Settle every caller without forwarding anything to a new page.
      closed = true;
      for (const [id, action] of pending) unavailable(id, action);
      pending.clear();
    }
    chrome.runtime.onConnect.addListener(port => {
      const sender = port.sender;
      const url = new URL(sender.url);
      if (page || !local || sender.tab?.id !== target || sender.frameId !== 0 ||
          !${JSON.stringify(pages)}.includes(url.origin + url.pathname)) return port.disconnect();
      page = port;
      page.onMessage.addListener(value => {
        if (pending.delete(value.id)) local.postMessage(value);
      });
      page.onDisconnect.addListener(disconnect);
    });
    chrome.runtime.onInstalled.addListener(async () => {
      const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
      target = tab.id;
      local = chrome.runtime.connectNative('${HOST}');
      local.onDisconnect.addListener(() => chrome.tabs.remove(target));
      local.onMessage.addListener(command => {
        if (!page || closed) return unavailable(command.id, command.action);
        pending.set(command.id, command.action);
        try { page.postMessage(command); }
        catch { disconnect(); }
      });
      await chrome.tabs.update(target, {url: ${JSON.stringify(pages[0] + '?hl=en')}});
    });
  `);
  writeFileSync(join(extension, 'meeting.js'), 'const port = chrome.runtime.connect();\n' + reader);
  // Chrome starts this small stdio relay. No browser debugging endpoint or
  // local HTTP listener accepts messages from web pages.
  const relay = join(profile, 'relay.cjs');
  writeFileSync(relay, `#!/usr/bin/env node
const peer = require('node:net').connect(${JSON.stringify(socketPath)});
process.stdin.pipe(peer).pipe(process.stdout);
peer.on('close', () => process.exit());
`, { mode: 0o700 });
  writeFileSync(join(hosts, HOST + '.json'), JSON.stringify({
    name: HOST, description: 'Skydocked guest notes', type: 'stdio', path: relay, allowed_origins: ['chrome-extension://' + id + '/'],
  }));
  return extension;
}

type Answer = { id: number; result: unknown; failed?: boolean };
type Command = { id: number; action: 'read' | 'reply' | 'leave' | TabAction; text?: string | undefined };
type Channel = {
  closed(): boolean;
  listen(answer: (message: Answer) => void, end: () => void): void;
  send(message: Command): void;
};

function electronChannel(child: ChildProcess): Channel {
  return {
    closed: () => !child.connected,
    listen(answer, end) {
      child.on('message', answer);
      child.once('disconnect', end);
    },
    send(message) {
      // The user can close the window between the connected check and send.
      child.send(message, error => { if (error && child.connected) child.disconnect(); });
    },
  };
}

/** Native messaging frames use a four-byte length followed by UTF-8 JSON. */
function chromeChannel(socket: Socket): Channel {
  let pending = Buffer.alloc(0);
  socket.on('error', () => socket.destroy());
  return {
    closed: () => socket.destroyed,
    listen(answer, end) {
      socket.once('close', end);
      socket.on('data', (bytes: Buffer) => {
        pending = Buffer.concat([pending, bytes]);
        while (pending.length >= 4) {
          const length = pending.readUInt32LE();
          if (length > 4_000_000) return socket.destroy();
          if (pending.length < 4 + length) break;
          try {
            answer(JSON.parse(pending.toString('utf8', 4, 4 + length)));
          } catch { return socket.destroy(); }
          pending = pending.subarray(4 + length);
        }
      });
    },
    send(message) {
      const data = Buffer.from(JSON.stringify(message));
      const head = Buffer.alloc(4);
      head.writeUInt32LE(data.length);
      socket.write(Buffer.concat([head, data]));
    },
  };
}

function connect(channel: Channel) {
  let serial = 0;
  const calls = new Map<number, (value?: unknown) => void>();
  channel.listen(({ id, result, failed }) => {
    calls.get(id)?.(failed ? undefined : result);
    calls.delete(id);
  }, () => {
    for (const finish of calls.values()) finish();
    calls.clear();
  });
  return async <T>(action: 'read' | 'reply' | 'leave' | TabAction, signal?: AbortSignal, text?: string) => {
    signal?.throwIfAborted();
    if (channel.closed()) throw new Error('Guest window closed');
    const id = ++serial;
    const answer = new Promise<T>((resolve, reject) => {
      calls.set(id, (value) => value === undefined ? reject(new Error('Guest window unavailable')) : resolve(value as T));
      channel.send({ id, action, text });
    });
    return signal ? untilAborted(signal, answer).finally(() => calls.delete(id)) : answer;
  };
}

export type GuestOptions = ChromiumOptions & { guestElectron?: string | undefined; guestSpeech?: SpeechConfig | undefined };

export async function guestWindow(options: GuestOptions, guests: string, request: Join, signal: AbortSignal): Promise<MeetTab> {
  signal.throwIfAborted();
  if (request.signedIn || !/^[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(request.code)) throw new Error('Expected a guest meeting');
  mkdirSync(guests, { recursive: true, mode: 0o700 });
  const profile = mkdtempSync(join(guests, 'window-'));
  let server: ReturnType<typeof createServer> | undefined;
  let connection: Socket | undefined;
  let proxy: Awaited<ReturnType<typeof startPublicProxy>> | undefined;
  let stop: (() => Promise<void>) | undefined;
  const close = async () => {
    connection?.destroy();
    server?.close();
    proxy?.disconnect();
    await stop?.();
    proxy?.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  };
  try {
    // Pick the browser before starting the guest. All automatic choices
    // use the same disclosed, single-submit reader and automation flag.
    const integrated = isIntegrated(request.entry);
    const electron = (integrated || request.entry === 'automatic') && options.guestElectron;
    if (integrated && !electron) throw new Error('Integrated guest requires Electron');
    const assisted = request.entry === 'integratedAssisted';
    const background = request.entry === 'assistedBackground';
    const entry = assisted || background ? 'assisted' : integrated || request.entry === 'automaticChrome' ? 'automatic' : request.entry ?? 'manual';
    const config = electron && options.guestSpeech;
    const speech = config ? new LocalSpeech((pcm, stop) => transcribeLocal(config, options.home, pcm, stop), options.logger) : null;
    const pages = ['https://meet.google.com/' + request.code, 'https://meet.google.com/meet/' + request.code];
    const script = guestReader({ ...request, entry }, !!speech);
    installCAs(profile, trustedCAs(options.home));
    proxy = await startPublicProxy(options.isAllowed, options.route);
    const flags = [...browserFlags(profile, proxy.url), '--lang=en-US', '--password-store=basic', '--deny-permission-prompts'];
    if (electron || entry === 'automatic') flags.push('--enable-automation');
    // Without it, Chrome opens in front of the user as in ordinary assisted entry.
    let hidden: HiddenWindow | null = background ? await hiddenWindow().catch(() => null) : null;
    let args: string[];
    let main: string | undefined;
    if (electron) {
      // Only the public proxy resolves destinations. A direct connection
      // during Electron network startup must not resolve the meeting host.
      args = [...flags, '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'];
      main = installElectronGuest(profile, pages, script, request.name, !!speech, !!request.avatarFrame, { integrated, assisted });
    } else {
      const socketPath = join(profile, 'notes.sock');
      if (Buffer.byteLength(socketPath) >= 108) throw new Error('Guest folder path too long');
      const extension = install(profile, socketPath, pages, script, !!request.avatarFrame);
      server = createServer();
      server.listen(socketPath);
      await once(server, 'listening');
      args = [...options.args, ...flags.filter(flag => flag !== '--disable-extensions'), '--disable-background-mode',
        '--disable-extensions-except=' + extension, '--load-extension=' + extension, ...(hidden ? [hidden.flag] : [])];
    }
    signal.throwIfAborted();
    const launch = request.avatarFrame ? await avatarBrowser(profile, electron || options.program, args, request.avatarFrame)
      : { program: electron || options.program, args, env: {} };
    signal.throwIfAborted();
    launch.args.push(main ?? 'about:blank');
    const child = spawn(launch.program, launch.args, {
      stdio: electron ? ['ignore', 'ignore', 'ignore', 'ipc'] : 'ignore', cwd: profile, detached: true,
      env: { PATH: dirname(process.execPath) + ':/usr/bin:/bin', ...desktopEnvironment(), ...launch.env, HOME: profile, LANG: 'C.UTF-8', ...ownerEnv(options.home, 'meet') },
    });
    // Chromium helpers can outlive the main process and recreate the
    // disposable profile. As in launchChromium, stop this window's own
    // process group on exit, including when startup failed.
    const killAll = () => { if (child.pid) kill(-child.pid); };
    child.once('exit', killAll);
    const exited = once(child, 'close').catch(() => undefined);
    stop = async () => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
      child.kill('SIGTERM');
      const timer = setTimeout(killAll, 2500);
      await exited;
      clearTimeout(timer);
    };
    const ready = new Promise<Channel>((resolve, reject) => {
      if (server) {
        server.on('connection', socket => {
          if (connection) return socket.destroy();
          connection = socket;
          server?.close();
          resolve(chromeChannel(socket));
        });
      } else {
        child.once('message', (message: { electron?: string }) => {
          if (typeof message?.electron !== 'string' || !/^\d+\.\d+\.\d+$/.test(message.electron)) return reject(new Error('Invalid guest runtime'));
          options.logger.info('Google Meet guest window', { engine: 'electron', version: message.electron, entry: request.entry, privateTab: true, httpCache: integrated ? 'memory' : 'off', localSpeech: !!speech, avatarVideo: !!request.avatarFrame });
          resolve(electronChannel(child));
        });
      }
    });
    let visible = false;
    if (electron) child.on('message', (event: { network?: string; status?: number; failure?: string; revoked?: boolean; visible?: boolean }) => {
      if (integrated && typeof event.visible === 'boolean') visible = event.visible;
      if (event.revoked) speech?.reset();
      if (event.network !== 'document' && event.network !== 'lookup') return;
      if (Number.isInteger(event.status) && event.status && event.status >= 100 && event.status < 600) {
        options.logger.info('Google Meet guest network', { stage: event.network, status: event.status });
      } else if (event.failure && ['proxy', 'tls', 'connection'].includes(event.failure)) {
        options.logger.info('Google Meet guest network', { stage: event.network, failure: event.failure });
      }
    });
    const channel = await untilAborted(signal, Promise.race([ready, exited.then(() => null)]));
    if (!channel) throw new Error('The guest window could not start');
    if (!electron) {
      // The extension answers from inside the window, so Hyprland already lists it. If the rule missed it, the user sees it.
      if (hidden && await hidden.locate().catch(() => false)) hidden = null;
      options.logger.info('Google Meet guest window', { engine: 'chromium', entry: request.entry ?? 'manual', avatarVideo: !!request.avatarFrame, ...(background && { hidden: !!hidden }) });
    }
    const call = connect(channel);
    const reader = screenReader(async () => {
      const screen = await call<Screen & AudioChunk>('read');
      if (!speech) return screen;
      const view = speech.read(screen);
      if (view.state === 'live' && view.localSpeech === 'failed' && child.connected) {
        child.send({ speechFailed: true }, () => {});
      }
      return view;
    });
    let refused = false;
    let tucked = false;
    return {
      ...(integrated && { privateTab: {
        get visible() { return visible; },
        control: (action: TabAction, stop: AbortSignal) => call<TabView>(action, stop),
      } }),
      ...(hidden && { privateTab: {
        get visible() { return hidden!.visible; },
        async control(action: TabAction) {
          if (action !== 'preview') await hidden!.move(action === 'popOut');
          return { visible: hidden!.visible };
        },
      } }),
      async holdRefusal() {
        refused = true;
        proxy?.disconnect();
        await exited;
      },
      async read(stop) {
        if (channel.closed()) return { state: 'window_closed' };
        try {
          const screen = await reader.read(stop);
          // Put Chrome away once, after Meet confirms the user's request. They can bring it back and keep it open.
          if (hidden && !tucked && (screen.state === 'waiting' || screen.state === 'live')) {
            tucked = true;
            await hidden.move(false).catch(() => options.logger.error('could not hide the Google Meet guest window'));
          }
          return screen;
        }
        catch (error) {
          if (channel.closed()) return { state: 'window_closed' };
          throw error;
        }
      },
      reply: (text, stop) => call<boolean>('reply', stop, text),
      outline: async () => [],
      async close() {
        try {
          if (refused) return;
          let last: AudioChunk = {};
          const leave = call<(LeaveResult & AudioChunk) | false>('leave').then(result => {
            if (result) last = result;
            return result;
          });
          const final = await reader.finish(AbortSignal.timeout(1200), leave);
          if (final?.clicked) await delay(200);
          if (!speech || !final) return final;
          return await speech.finish({ ...last, ...final });
        } finally {
          speech?.reset();
          await close();
        }
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
