import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, vi } from 'vitest';
import { findChromium, type Chromium } from '../src/browser/chromium.js';
import { createLogger } from '../src/logger.js';
import { launchForMeet } from '../src/meet/browser.js';
import { MeetingNotes } from '../src/meet/notes.js';
import { openTab } from '../src/meet/tab.js';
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
async function fixture(html: string, signedIn = false, replies = true, savedHome?: string, { frame = '', args = [] as string[], width = 0 } = {}) {
  const home = savedHome ?? makeHome().path;
  const browser = await launchForMeet({ program: program!, args, home, logger: createLogger((value) => value), isAllowed: () => false }, join(home, 'test-profile'), !!savedHome);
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
      evaluate, read: (stop = signal) => tab.read(stop), send: (message: string) => tab.reply(message, signal), outline: tab.outline,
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
  it('can reopen the same saved Chrome profile without sharing it with a guest', async ({ expect }) => {
    const home = makeHome().path;
    const first = await fixture(call, true, false, home);
    try {
      await first.evaluate('document.cookie="fixture=skydocked; Secure; Max-Age=600"');
    } finally {
      await first.close();
    }
    for (const saved of [true, false]) {
      const next = await fixture(call, saved, false, saved ? home : undefined);
      try {
        expect(await next.evaluate('document.cookie === "fixture=skydocked"')).toBe(saved);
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
      const room = await fixture(call + '<button>3</button>');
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
    const room = await fixture(narrow + call, false, true, undefined, { width: 503 });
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
    const room = await fixture(`<button aria-label="Leave call"></button><button aria-label="Captions and translation" aria-pressed="false"></button>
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
      await until('waiting for admission', async () => (await room.read()).state === 'waiting');
      expect(await room.evaluate('document.body.dataset.name')).toBe('Sam (notes)');
      expect(await room.evaluate('navigator.permissions.query({name:"microphone"}).then(p => p.state)')).toBe('denied');
      expect(await room.evaluate('navigator.permissions.query({name:"camera"}).then(p => p.state)')).toBe('denied');
      expect(await room.send('too soon')).toBe(false);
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
    const first = await fixture(roomHtml);
    try {
      const second = await fixture(roomHtml);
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
    const room = await fixture(call);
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
    const room = await fixture(`<button aria-label="Leave call"></button><button aria-label="Turn off captions"></button>
      <div aria-label="Send a message to everyone"><div contenteditable="true"></div></div><div aria-label="Notes"><div contenteditable="true"></div></div>`);
    try {
      expect(await room.read()).toMatchObject({ state: 'live', chat: true });
    } finally {
      await room.close();
    }
  });

  it('reads multi-part captions without opening chat when replies are off', async ({ expect }) => {
    const room = await fixture(call, false, false);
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
    const room = await fixture(call, false, false);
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
    const room = await fixture(call, false, false);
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
    const room = await fixture(call, false, false);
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
    const room = await fixture(call, false, false);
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
    const room = await fixture(call, false, false);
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
    const room = await fixture(call, false, false);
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
      await until('first knock', async () => (await room.read()).state === 'waiting');
      expect((await room.read()).state).toBe('opening');
      expect((await room.read()).state).toBe('opening');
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
    const room = await fixture(call, false, false);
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
      await until('asked to join', async () => (await room.read()).state === 'waiting');
      await room.evaluate(`document.body.innerHTML =
        '<button onclick="this.remove()">Join without microphone and camera</button>'`);
      await room.read();
      expect(await room.evaluate('document.querySelector("button") === null')).toBe(true);
      expect((await room.read()).state).toBe('waiting');
    } finally {
      await room.close();
    }
  });

  it('returns a final correction if the call ends between reads', async ({ expect }) => {
    const room = await fixture(call, false, false);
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

  it('chooses the guest step before entering its name, but never for a Bot that should be signed in', async ({ expect }) => {
    const choice = `<h1>Sign in to join with your account</h1><button>Sign in with Google</button>
      <button onclick='document.body.dataset.guest="yes"; document.body.innerHTML=${JSON.stringify(lobby).replaceAll("'", '&#39;')}'>Continue as guest</button>`;
    const guest = await fixture(choice);
    try {
      await until('waiting for admission', async () => (await guest.read()).state === 'waiting');
      expect(await guest.evaluate('document.body.dataset.name')).toBe('Sam (notes)');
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
      await until('waiting for the call', async () => (await room.read()).state === 'waiting');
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
      await until('joining beside', async () => (await room.read()).state === 'waiting');
    } finally {
      await room.close();
    }
  });

  it('turns the camera off even when the microphone control is disabled', async ({ expect }) => {
    const room = await fixture(`<button aria-label="Turn off microphone" disabled></button>
      <button aria-label="Turn off camera" onclick="document.body.dataset.camera='off'; this.remove()"></button>
      <button onclick="document.body.dataset.joined=document.body.dataset.camera||'on'; this.remove()">Join now</button>`, true);
    try {
      await until('joining', async () => (await room.read()).state === 'waiting');
      expect(await room.evaluate('document.body.dataset.joined')).toBe('off');
    } finally {
      await room.close();
    }
  });

  it('leaves other ways to join alone on a normal lobby', async ({ expect }) => {
    const room = await fixture('<button onclick="document.body.dataset.more=1">Other ways to join</button><button onclick="this.disabled=true">Join now</button>', true);
    try {
      expect(await room.read()).toEqual({ state: 'waiting' });
      expect(await room.evaluate('document.body.dataset.more')).toBeUndefined();
    } finally {
      await room.close();
    }
  });

  it.for([
    // Copied from Meet on 2026-12-27 for a guest and a code that matches no meeting.
    ['blocked', `<h1>You can't join this video call</h1><button>Return to home screen</button><button>Submit feedback</button>
      <h2>Your meeting is safe</h2><p>No one can join a meeting unless invited or admitted by the host</p>`],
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
      await until('asked to join', async () => (await room.read()).state === 'waiting');
    } finally {
      expect(await room.close()).toBe('cancelled');
    }
  });

  it.each([
    ['sign-in required', 'Sign in to join', false, 'login'],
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
