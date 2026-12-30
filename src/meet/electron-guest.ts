import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GUEST_AUDIO } from './guest-audio.js';

// Local chrome lives in a separate document. No scripts, media or remote
// assets. The Meet tab cannot draw over the consent control or change it.
const HEADER = `<!doctype html><html lang="en">
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
body{margin:0;background:#151b26;color:#f4f6fc;font:14px system-ui;display:flex;align-items:center;height:68px;gap:12px;padding:0 20px}
b{display:grid;place-items:center;background:#b9dbff;color:#142d4b;font-size:17px;border-radius:50%;width:38px;height:38px;flex:none}
div{min-width:0}strong,small{display:block;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
small{color:#b6c6db;margin-top:3px;font-size:12px}label{margin-left:auto;cursor:pointer;flex:none}
input{vertical-align:middle;accent-color:#91caff}
button{background:#253549;color:inherit;border:1px solid #516780;border-radius:18px;padding:8px 14px;cursor:pointer;white-space:nowrap}
label[hidden]+button{margin-left:auto}
</style>
<body><b></b><div><strong></strong><small></small></div>
<label hidden><input type="checkbox"> Allow local speech if CC is off
<small>Only with everyone’s consent · No audio saved</small></label>
<button hidden>Return to Skydocked</button></body></html>`;

/** A fresh Electron process owns one private tab. Only the main
 * process talks to the daemon. Neither document exposes an IPC bridge. */
export function installElectronGuest(profile: string, pages: string[], reader: string, name: string, speech: boolean, avatarVideo: boolean,
  { integrated, assisted }: { integrated: boolean; assisted: boolean }) {
  const main = join(profile, 'main.cjs');
  const preload = join(profile, 'reader.cjs');
  const header = join(profile, 'header.cjs');
  writeFileSync(header, `
    const { ipcRenderer } = require('electron');
    window.addEventListener('DOMContentLoaded', () => {
      const name = ${JSON.stringify(name)};
      document.querySelector('b').textContent = Array.from(name)[0]?.toUpperCase() || 'AI';
      document.querySelector('strong').textContent = name + ' (AI Bot) · Skydocked';
      const status = ${JSON.stringify(avatarVideo ? 'Private tab · Avatar video · Mic off' : 'Private tab · Mic and camera off')};
      document.querySelector('small').textContent = status;
      document.querySelector('label').hidden = ${!speech};
      const dock = document.querySelector('button');
      dock.hidden = ${!integrated};
      dock.addEventListener('click', event => {
        if (event.isTrusted) ipcRenderer.send('dock');
      });
      const input = document.querySelector('input');
      input.addEventListener('change', event => {
        if (event.isTrusted) ipcRenderer.send('consent', input.checked);
      });
      ipcRenderer.on('status', (_, label) => {
        document.querySelector('small').textContent = status + ' · ' + label;
      });
    });
  `);
  writeFileSync(preload, `
    const { ipcRenderer } = require('electron');
    if (process.isMainFrame && ${JSON.stringify(pages)}.includes(location.origin + location.pathname)) {
      if (!process.sandboxed || !process.contextIsolated || navigator.webdriver !== true) {
        throw new Error('Guest isolation or automation indicator missing');
      }
      const port = {
        postMessage: value => ipcRenderer.send('answer', value),
        onMessage: { addListener: handle => ipcRenderer.on('command', (_, message) => handle(message)) },
      };
      ${speech ? GUEST_AUDIO : ''}
      ${reader}
      ipcRenderer.on('lookup-denied', () => reader.denyLookup());
      ipcRenderer.send('ready');
    }
  `);
  writeFileSync(main, `
    const { app, BrowserWindow, WebContentsView, session, Menu } = require('electron');
    const pages = ${JSON.stringify(pages)};
    const allowed = address => {
      const url = URL.parse(address);
      return url && pages.includes(url.origin + url.pathname);
    };
    const stop = () => app.exit();
    process.once('disconnect', stop);
    app.enableSandbox();
    app.on('login', (event, _contents, _details, _auth, cancel) => { event.preventDefault(); cancel(); });
    app.whenReady().then(async () => {
      Menu.setApplicationMenu(null);
      const isolated = {
        sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
        devTools: false, disableDialogs: true, backgroundThrottling: false,
      };
      const title = ${JSON.stringify(assisted ? 'Skydocked assisted guest' : 'Skydocked automatic guest')};
      const window = new BrowserWindow({
        width: 1280, height: 968, minWidth: 760, minHeight: 480, title,
        backgroundColor: '#151b26', show: false,
        webPreferences: { ...isolated, partition: 'header', preload: ${JSON.stringify(header)} },
      });
      window.once('closed', stop);
      const bar = window.webContents;
      bar.once('preload-error', stop);
      bar.once('render-process-gone', stop);
      bar.on('will-navigate', event => event.preventDefault());
      bar.setWindowOpenHandler(() => ({ action: 'deny' }));
      await bar.loadURL(${JSON.stringify('data:text/html;charset=utf-8,' + encodeURIComponent(HEADER))});
      // Only the integrated browser reuses cacheable resources within
      // this meeting. A fresh, non-persistent partition dies with the process.
      const integrated = ${integrated};
      const guest = session.fromPartition('guest', { cache: integrated });
      if (guest.isPersistent()) return app.exit(1);
      // The session can still use DIRECT while its network context starts.
      // Resolve routes locally, with no HTTP request, before loading any page.
      const proxyRules = app.commandLine.getSwitchValue('proxy-server');
      const proxy = new URL(proxyRules);
      if (proxy.hostname !== '127.0.0.1' || !proxy.port) return app.exit(1);
      await guest.setProxy({ mode: 'fixed_servers', proxyRules, proxyBypassRules: '<-loopback>' });
      const expected = 'PROXY ' + proxy.host;
      for (const address of [pages[0], 'https://meetings.googleapis.com/', 'https://meetings.clients6.google.com/', 'http://127.0.0.1/']) {
        if (await guest.resolveProxy(address) !== expected) return app.exit(1);
      }
      guest.setUserAgent(guest.getUserAgent() + ' SkydockedMeetBot/1.0');
      guest.setDisplayMediaRequestHandler((_request, decide) => decide({}));
      guest.on('will-download', event => event.preventDefault());
      // A WebContentsView defaults to no initial paint. Give the tab its
      // own rendered surface even while the native window stays hidden.
      const view = new WebContentsView({
        webPreferences: { ...isolated, show: integrated, session: guest, preload: ${JSON.stringify(preload)} },
      });
      const tab = view.webContents;
      if (tab.session !== guest) return app.exit(1);
      // Only the selected meeting in this isolated process may use the file
      // camera. Deny mixed audio/video requests, subframes and other origins.
      const canUseAvatar = (contents, permission) =>
        ${avatarVideo} && permission === 'media' && contents === tab && allowed(tab.getURL());
      guest.setPermissionRequestHandler((contents, permission, decide, details) => {
        decide(canUseAvatar(contents, permission) && details.isMainFrame && allowed(details.requestingUrl) &&
          details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'video');
      });
      guest.setPermissionCheckHandler((contents, permission, origin, details) =>
        canUseAvatar(contents, permission) && URL.parse(origin)?.origin === 'https://meet.google.com' && details.mediaType === 'video');
      window.contentView.addChildView(view);
      const resize = () => {
        const [width, height] = window.getContentSize();
        view.setBounds({ x: 0, y: 68, width, height: Math.max(0, height - 68) });
      };
      window.on('resize', resize);
      resize();
      if (integrated) {
        window.on('show', () => process.send({ visible: true }));
        window.on('hide', () => process.send({ visible: false }));
      }
      const popOut = () => {
        if (window.isMinimized()) window.restore();
        window.show();
        tab.focus();
      };
      if (!integrated) popOut();
      bar.ipc.on('dock', event => {
        if (integrated && event.senderFrame === bar.mainFrame) window.hide();
      });
      tab.on('page-title-updated', (_event, pageTitle) => window.setTitle(title + ' · ' + pageTitle));
      tab.setAudioMuted(true);
      tab.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
      tab.setWindowOpenHandler(() => ({ action: 'deny' }));
      tab.once('render-process-gone', stop);
      tab.once('preload-error', stop);
      let ready = false;
      let terminal;
      let consent = false;
      let lookupStatus;
      let speechFailed = false;
      // Observe response headers before a streaming body completes. Never
      // collect the URL, headers or body. Ignore subframes and preflights.
      const observed = new Set();
      function stageOf(details) {
        if (details.webContentsId !== tab.id) return;
        if (details.resourceType === 'mainFrame' && allowed(details.url)) return 'document';
        if (details.frame !== tab.mainFrame || details.resourceType !== 'xhr' || !['GET', 'POST'].includes(details.method)) return;
        const url = URL.parse(details.url);
        if (url && ['https://meet.google.com','https://meetings.googleapis.com','https://meetings.clients6.google.com'].includes(url.origin) &&
            /[./]MeetingSpaceService[./]ResolveMeetingSpace$/.test(url.pathname)) return 'lookup';
      }
      guest.webRequest.onResponseStarted(details => {
        const network = stageOf(details);
        const status = details.statusCode;
        if (!network || !Number.isInteger(status) || status < 100 || status >= 600) return;
        if (!observed.has(network) || (network === 'lookup' && status === 403 && lookupStatus !== 403)) {
          observed.add(network);
          process.send({ network, status });
        }
        if (network !== 'lookup' || lookupStatus === 403) return;
        lookupStatus = status;
        if (ready && status === 403) tab.send('lookup-denied');
      });
      guest.webRequest.onErrorOccurred(details => {
        const network = stageOf(details);
        if (!network || observed.has(network) || details.error === 'net::ERR_ABORTED') return;
        observed.add(network);
        const failure = /PROXY|TUNNEL/.test(details.error) ? 'proxy'
          : /CERT|SSL/.test(details.error) ? 'tls' : 'connection';
        process.send({ network, failure });
      });
      bar.ipc.on('consent', (event, value) => {
        if (!${speech} || event.senderFrame !== bar.mainFrame || terminal) return;
        consent = value === true;
        speechFailed = false;
        if (ready) tab.send('speech-consent', consent);
        if (!consent && ready) process.send({ revoked: true });
      });
      const finish = state => { terminal ??= state; };
      // One document only. No reload, sign-in flow, or second meeting.
      tab.on('will-navigate', event => {
        event.preventDefault();
        finish('window_closed');
      });
      tab.on('will-redirect', (event, url, _inPlace, mainFrame) => {
        if (mainFrame && !allowed(url)) {
          event.preventDefault();
          finish(URL.parse(url)?.origin === 'https://accounts.google.com' ? 'login' : 'redirect');
        }
      });
      tab.on('did-start-navigation', (_event, url, inPlace, mainFrame) => {
        if (mainFrame && ready && (!inPlace || !allowed(url))) stop();
      });
      const fromGuest = event => event.senderFrame === tab.mainFrame && allowed(event.senderFrame.url);
      tab.ipc.on('ready', event => {
        if (!fromGuest(event) || ready) return stop();
        ready = true;
        if (lookupStatus === 403) tab.send('lookup-denied');
        if (consent) tab.send('speech-consent', true);
      });
      tab.ipc.on('answer', (event, message) => {
        if (!fromGuest(event) || !ready) return;
        if (message.voice) {
          if (consent && !speechFailed && !terminal && ${avatarVideo}) process.send({ voice: true });
          return;
        }
        if (message.turn !== undefined) {
          if (!terminal && ${avatarVideo} && Number.isSafeInteger(message.turn) && message.turn > 0) process.send({ turn: message.turn });
          return;
        }
        const result = message.result;
        if (result && (!consent || speechFailed)) {
          delete result.pcm;
          delete result.listening;
        }
        if (result?.state === 'no_guest_entry' && lookupStatus) result.lookupStatus = lookupStatus;
        if (result?.state) {
          const status = result.state === 'waiting' ? 'Waiting for host'
            : result.state === 'requesting' ? 'Requesting admission'
            : result.state === 'live' ? (result.enabled ? 'Meet captions' : speechFailed ? 'Local speech failed · Turn on CC' : result.listening ? 'Local speech' : 'Waiting for captions or audio')
            : result.state === 'guest_window' ? (result.prompt === 'ready' ? 'Check the name and click to join' : 'Preparing guest form')
            : result.state === 'opening' ? 'Opening Meet' : 'Stopped';
          bar.send('status', status);
        }
        process.send(message);
      });
      // Tauri displays the guest surface without giving the remote document
      // a desktop bridge. Render only on demand and never capture the desktop.
      let painting = false;
      async function present({ id, action }) {
        if (!integrated) return process.send({ id, failed: true });
        if (action === 'popOut') popOut();
        if (action === 'dock') window.hide();
        const result = { visible: window.isVisible() };
        if (action === 'preview' && ready && !painting && allowed(tab.getURL())) {
          painting = true;
          try {
            const frame = await tab.capturePage();
            if (!frame.isEmpty() && allowed(tab.getURL())) {
              const { width, height } = frame.getSize();
              const scale = Math.min(1, 800 / width, 600 / height);
              const jpeg = frame.resize({ width: Math.max(1, Math.round(scale * width)) }).toJPEG(78);
              if (jpeg.length <= 512_000) result.jpeg = jpeg.toString('base64');
            }
          } finally { painting = false; }
        }
        process.send({ id, result });
      }
      process.on('message', message => {
        if (['preview', 'popOut', 'dock'].includes(message.action)) {
          present(message).catch(() => process.send({ id: message.id, failed: true }));
          return;
        }
        if (message.speechFailed) {
          speechFailed = true;
          if (ready) tab.send('speech-consent', false);
          return;
        }
        if (ready && !terminal) tab.send('command', message);
        else process.send({ id: message.id, result: message.action === 'read'
          ? { state: terminal ?? 'opening' } : false });
      });
      process.send({ electron: process.versions.electron });
      if (${assisted}) popOut();
      await tab.loadURL(pages[0] + '?hl=en').catch(() => finish('window_closed'));
    }).catch(() => app.exit(1));
  `);
  return main;
}
