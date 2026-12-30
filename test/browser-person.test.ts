import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, it } from 'vitest';
import type { BrowserView } from '../src/browser/browser.js';
import type { Chromium } from '../src/browser/chromium.js';
import { Page, type Frame } from '../src/browser/page.js';
import type { Daemon } from '../src/daemon.js';
import { FakeProvider } from '../src/fake.js';
import { chromiumsOf, control, isTestSite, MARLOW, PIP, program, run, startBrowsing } from './browsing.js';
import { call, expectPrivateFile, makeHome, onFileFinished, Session, startInProcess, until } from './helpers.js';

const PASSWORD = 'correct "horse" battery';

it('reserves Google Meet calls for the owner even when the Bot follows a link from another site', async ({ expect }) => {
  const url = 'https://meet.google.com/abc-defg-hij?authuser=1';
  const sent: string[] = [];
  const page = new Page({
    async send<Result>(method: string) {
      sent.push(method);
      return (method === 'Page.getNavigationHistory' ? { currentIndex: 0, entries: [{ id: 1, url, title: 'Meet' }] } : {}) as Result;
    },
    onEvent() {}, exited: new Promise(() => {}), async close() {},
  }, 'tab', 'session');
  const signal = new AbortController().signal;
  await expect(page.open(url, signal)).rejects.toThrow('Google Meet card');
  await expect(page.click({ site: 'meet.google.com', element: 1, label: 'Join now' }, signal)).rejects.toThrow('Google Meet card');
  expect(sent).not.toContain('Page.navigate');
  expect(sent).not.toContain('Input.dispatchMouseEvent');
});

it('rejects input after Chromium confirms navigation and before the new document arrives', async ({ expect }) => {
  const sent: string[] = [];
  let navigate: () => object = () => ({ loaderId: 'next' });
  const chromium: Chromium = {
    async send<Result>(method: string) {
      sent.push(method);
      return (method === 'Page.navigate' ? navigate() : {}) as Result;
    },
    onEvent() {},
    exited: new Promise(() => {}),
    async close() {},
  };
  const page = new Page(chromium, 'tab', 'session');
  const signal = new AbortController().signal;
  const enter = (seen: string) => page.perform({ kind: 'key', key: 'Enter' }, () => page.id === seen, signal);
  const before = page.id;
  await page.open('https://example.com/', signal);
  page.receive({ method: 'Page.frameNavigated', params: { frame: { id: 'child' } } });
  await expect(enter(before)).rejects.toThrow('the browser shows another page now');
  expect(sent).not.toContain('Input.dispatchKeyEvent');

  page.receive({ method: 'Page.frameNavigated', params: { frame: { id: 'tab', loaderId: 'next' } } });
  await expect(enter(before)).rejects.toThrow('the browser shows another page now');
  const current = page.id;
  await enter(current);
  navigate = () => ({});
  await page.open('https://example.com/#section', signal);
  await enter(current);
  navigate = () => ({ loaderId: 'file', isDownload: true });
  await page.open('https://example.com/file', signal);
  await enter(current);

  navigate = () => {
    page.receive({ method: 'Page.frameNavigated', params: { frame: { id: 'tab', loaderId: 'early' } } });
    return { loaderId: 'early' };
  };
  await page.open('https://example.com/early', signal);
  await enter(page.id);
  expect(sent).toContain('Input.dispatchKeyEvent');
});

it('asks for the picture of a page again when Chromium sent it before it named the page', async ({ expect }) => {
  const sent: string[] = [];
  let isPainted = false;
  const answers: Record<string, () => unknown> = {
    'Page.createIsolatedWorld': () => ({ executionContextId: 1 }),
    'Page.getNavigationHistory': () => ({ currentIndex: 0, entries: [{ id: 1, url: 'https://example.com/', title: 'Example' }] }),
    'Runtime.evaluate': () => ({ result: { value: isPainted } }),
  };
  const chromium: Chromium = {
    exited: new Promise(() => {}),
    onEvent: () => {},
    send: async <Result>(method: string) => {
      sent.push(method);
      return (answers[method]?.() ?? {}) as Result;
    },
    async close() {},
  };
  const page = new Page(chromium, 'tab', 'session');
  const seen: Frame[] = [];
  const stop = page.watch((frame) => seen.push(frame));
  const picture = (data: string) => page.receive({ method: 'Page.screencastFrame', params: { data, metadata: { deviceWidth: 1, deviceHeight: 1 }, sessionId: 1 } });
  const starts = () => sent.filter((method) => method === 'Page.startScreencast').length;
  try {
    picture('new page');
    page.receive({ method: 'Page.frameNavigated', params: { frame: { id: 'tab' } } });
    await until('two looks at the page', () => sent.filter((method) => method === 'Runtime.evaluate').length >= 2);
    expect(starts()).toBe(1);
    isPainted = true;
    await until('a second start', () => starts() === 2);
    picture('new page again');
    await until('the picture', () => seen.at(-1)?.image === 'new page again');
    expect(seen.at(-1)).toMatchObject({ page: page.id, title: 'Example' });
    await sleep(1_200);
    expect(starts()).toBe(2);
  } finally {
    stop();
  }
});

function watch({ url, token }: Daemon, bot = PIP.id) {
  const stop = new AbortController();
  onFileFinished(async () => stop.abort());
  const views: BrowserView[] = [];
  const reading = (async () => {
    const response = await fetch(`${url}/v1/browser/bots/${bot}/stream`, { headers: { authorization: `Bearer ${token}` }, signal: stop.signal });
    let text = '';
    for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
      text += chunk;
      const parts = text.split('\n\n');
      text = parts.pop() ?? '';
      for (const part of parts) if (part.startsWith('event: view\ndata: ')) views.push(JSON.parse(part.slice('event: view\ndata: '.length)) as BrowserView);
    }
  })();
  reading.catch(() => {});
  const shows = async (title: string) => {
    await until(`the view to show ${title}`, () => {
      const view = views.at(-1);
      return view?.kind === 'page' && view.title === title;
    });
    return views.at(-1) as Extract<BrowserView, { kind: 'page' }>;
  };
  const isClosed = () => until('the view to be closed', () => views.at(-1)?.kind === 'closed');
  return { views, shows, isClosed, stop: () => stop.abort() };
}

const filesUnder = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));

describe.skipIf(program === null)('the live view of a browser', { concurrent: process.platform !== 'win32' }, () => {
  it('shows what a Bot does, to the people who watch this Bot', async ({ expect }) => {
    const { api, daemon, url } = await startBrowsing();
    const pip = watch(daemon);
    const marlow = watch(daemon, MARLOW.id);
    await pip.isClosed();
    const session = await Session.create(api);
    await run(api, session, 'browser_open', { url }, PIP);
    const view = await pip.shows('Shop');
    expect(Buffer.from(view.image, 'base64').subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    expect(view).toMatchObject({ url: `${url}/`, canGoBack: false, canGoForward: false });
    expect(marlow.views).toEqual([{ kind: 'closed' }]);
  });

  it('lets a person open a page, click, write, press keys, scroll and go back', async ({ expect }) => {
    const { api, daemon, url, home } = await startBrowsing();
    const view = watch(daemon);
    const act = (page: string | null, action: unknown) => api.call('POST', `/v1/browser/bots/${PIP.id}/actions`, { page, action });
    await view.isClosed();
    expect(chromiumsOf(home)).toEqual([]);
    await act(null, { kind: 'open', url: `${url}/write` });
    const { page } = await view.shows('Write');
    await act(page, { kind: 'click', x: 50, y: 25, count: 1 });
    await act(page, { kind: 'text', text: 'Ünïcode 猫' });
    await act(page, { kind: 'key', key: 'Backspace' });
    await act(page, { kind: 'key', key: 'Enter' });
    await view.shows('wrote Ünïcode');
    await act(page, { kind: 'click', x: 50, y: 75, count: 1 });
    await view.shows('clicked');
    await act(page, { kind: 'scroll', x: 50, y: 300, deltaX: 0, deltaY: 400 });
    expect(await view.shows('scrolled')).toMatchObject({ page });
    await act(page, { kind: 'open', url: `${url}/pears` });
    const pears = await view.shows('Pears');
    expect(pears.canGoBack).toBe(true);
    await act(pears.page, { kind: 'open', url });
    await act((await view.shows('Shop')).page, { kind: 'back' });
    const again = await view.shows('Pears');
    expect(again.canGoForward).toBe(true);
    await act(again.page, { kind: 'forward' });
    await view.shows('Shop');
  });

  it('shows a page that was loaded again, so that a person can go on with it', async ({ expect }) => {
    const { api, daemon, url } = await startBrowsing();
    const view = watch(daemon);
    const act = (page: string | null, action: unknown) => api.call('POST', `/v1/browser/bots/${PIP.id}/actions`, { page, action });
    await act(null, { kind: 'open', url: `${url}/write` });
    const { page } = await view.shows('Write');
    await act(page, { kind: 'reload' });
    await until('the new document', () => {
      const last = view.views.at(-1);
      return last?.kind === 'page' && last.page !== page && last.title === 'Write';
    });
    await expect(act(page, { kind: 'click', x: 50, y: 75, count: 1 })).rejects.toThrow('the browser shows another page now');
    await act((await view.shows('Write')).page, { kind: 'click', x: 50, y: 75, count: 1 });
    await view.shows('clicked');
  });

  it('refuses a click on the document before, although the tab is the same', async ({ expect }) => {
    const { api, daemon, url } = await startBrowsing();
    const view = watch(daemon);
    const session = await Session.create(api);
    await run(api, session, 'browser_open', { url: `${url}/pears` }, PIP);
    const { page } = await view.shows('Pears');
    await run(api, session, 'browser_open', { url: `${url}/write` }, PIP);
    await expect(api.call('POST', `/v1/browser/bots/${PIP.id}/actions`, { page, action: { kind: 'click', x: 50, y: 75, count: 1 } })).rejects.toThrow('the browser shows another page now');
    expect((await run(api, session, 'browser_read', {}, PIP)).output).toContain('Title: Write');
  });

  it('hides a saved password in the title and the address', async ({ expect }) => {
    const { api, daemon, url } = await startBrowsing();
    await api.call('PUT', '/v1/browser/logins/shop.example', { username: 'ada', password: 'apples-and-pears-9' });
    const { views } = watch(daemon);
    await run(api, await Session.create(api), 'browser_open', { url: `${url}/titled-secret?was=apples-and-pears-9` }, PIP);
    const titled = () => views.flatMap((view) => (view.kind === 'page' && view.title.startsWith('You wrote') ? [view] : []))[0];
    await until('the page', () => titled() !== undefined);
    expect(titled()?.title).toContain('[redacted:');
    expect(JSON.stringify(views)).not.toContain('apples-and-pears-9');
  });

  it('lets a person leave a page that never draws', async ({ expect }) => {
    const { api, daemon, url } = await startBrowsing();
    const view = watch(daemon);
    const act = (page: string | null, action: unknown) => api.call('POST', `/v1/browser/bots/${PIP.id}/actions`, { page, action });
    await act(null, { kind: 'open', url: `${url}/pears` });
    const { page } = await view.shows('Pears');
    await act(page, { kind: 'open', url: `${url}/never-draws` });
    await expect(act(page, { kind: 'key', key: 'Enter' })).rejects.toThrow('the browser shows another page now');
    await act(page, { kind: 'open', url });
    await view.shows('Shop');
  });

  it('sends few pictures of a page that never stops moving', async ({ expect }) => {
    const { api, daemon, url } = await startBrowsing();
    const view = watch(daemon);
    await run(api, await Session.create(api), 'browser_open', { url: `${url}/moving` }, PIP);
    await view.shows('Moving');
    const before = view.views.length;
    await sleep(2_000);
    expect(view.views.length - before).toBeLessThan(25);
    // A busy computer can draw one picture in that time, but they have to go on.
    await until('two more pictures', () => view.views.length >= before + 2);
  });

  it('refuses an action on a page that the person did not see, and addresses that are not public', async ({ expect }) => {
    const { api, url } = await startBrowsing({}, {}, (address) => isTestSite(address));
    const act = (page: string | null, action: unknown) => api.call('POST', `/v1/browser/bots/${PIP.id}/actions`, { page, action });
    await expect(act(null, { kind: 'click', x: 1, y: 1, count: 1 })).rejects.toThrow('no page is open');
    await act(null, { kind: 'open', url });
    await expect(act(null, { kind: 'open', url: `${url}/pears` })).rejects.toThrow('the browser shows another page now');
    await expect(act('0123', { kind: 'click', x: 1, y: 1, count: 1 })).rejects.toThrow('the browser shows another page now');
    await expect(act(null, { kind: 'open', url: 'file:///etc/passwd' })).rejects.toThrow('400');
  });

  it('gives the Bot the page that a person opened for it, and no other Bot', async ({ expect }) => {
    const { api, url } = await startBrowsing();
    await api.call('POST', `/v1/browser/bots/${PIP.id}/actions`, { page: null, action: { kind: 'open', url: `${url}/pears` } });
    const other = await Session.create(api);
    expect(await run(api, other, 'browser_read', {}, MARLOW)).toMatchObject({ status: 'error', output: expect.stringContaining('no page is open') });
    const session = await Session.create(api);
    expect((await run(api, session, 'browser_read', {}, PIP)).output).toContain('Pears cost 4 euros.');
  });

  it('closes an idle page although somebody watches it', async ({ expect }) => {
    const { api, daemon, url, home } = await startBrowsing({ idleMs: 1_000 });
    const view = watch(daemon);
    await run(api, await Session.create(api), 'browser_open', { url }, PIP);
    await view.shows('Shop');
    await view.isClosed();
    await until('Chromium to stop', () => chromiumsOf(home).length === 0);
    expect(view.views.at(-1)).toEqual({ kind: 'closed' });
  });

  it('works on for the Bot after the person stops watching', async ({ expect }) => {
    const { api, daemon, url } = await startBrowsing();
    const view = watch(daemon);
    const session = await Session.create(api);
    await run(api, session, 'browser_open', { url }, PIP);
    await view.shows('Shop');
    view.stop();
    expect((await run(api, session, 'browser_open', { url: `${url}/pears` }, PIP)).output).toContain('Pears cost 4 euros.');
    await watch(daemon).shows('Pears');
  });
});

describe('the live view without a Chromium', () => {
  it('says that there is none', async ({ expect }) => {
    const { api, daemon } = await startInProcess(makeHome({ browser: { path: '/missing' } }));
    const { views } = watch(daemon);
    await until('the view', () => views.length > 0);
    expect(views).toEqual([{ kind: 'missing' }]);
    await expect(api.call('POST', `/v1/browser/bots/${PIP.id}/actions`, { page: null, action: { kind: 'reload' } })).rejects.toThrow('no Chromium');
  });
});

describe.skipIf(program === null)('a screenshot', { concurrent: true }, () => {
  it('reaches the model as a picture, without asking the user', async ({ expect }) => {
    const provider = new FakeProvider();
    const { api, url, home } = await startBrowsing({}, {}, isTestSite, provider);
    const session = await Session.create(api);
    await run(api, session, 'browser_open', { url: `${url}/chart` });
    const shot = await session.send(call('browser_screenshot', {}));
    expect(shot.approvals).toEqual([]);
    const output = (await session.results()).at(-1)?.output ?? '';
    const path = /^Attached file: (attachments\/\S+\.jpg) \(image\/jpeg, \d+ KB\)$/m.exec(output)?.[1] ?? '';
    const picture = readFileSync(join(home.path, 'workspace', path));
    expect(picture.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    const images = provider.requests.at(-1)?.messages.flatMap(({ content }) => (content as { type: string; data?: string }[]).filter(({ type }) => type === 'image'));
    expect(images).toEqual([{ type: 'image', mediaType: 'image/jpeg', data: picture.toString('base64') }]);
  });

  it('is refused when the page shows a secret', async ({ expect }) => {
    const { api, url } = await startBrowsing();
    await api.call('PUT', '/v1/browser/logins/shop.example', { username: 'ada', password: 'apples-and-pears-9' });
    const session = await Session.create(api);
    await run(api, session, 'browser_open', { url: `${url}/shows-a-secret` });
    expect(await run(api, session, 'browser_screenshot', {})).toMatchObject({ status: 'error', output: expect.stringContaining('the page shows a secret') });
  });
});

describe('the logins for websites', { concurrent: true }, () => {
  it('are listed without the password, and stored encrypted', async ({ expect }) => {
    const home = makeHome({ browser: { path: '/missing' } });
    const { api } = await startInProcess(home);
    await api.call('PUT', `/v1/browser/logins/${encodeURIComponent('https://Shop.example/login')}`, { username: 'ada@example.com', password: PASSWORD });
    const listed = await api.call('GET', '/v1/browser/logins');
    expect(listed).toEqual({ store: 'encrypted-file', logins: [{ site: 'shop.example', username: 'ada@example.com' }] });
    for (const file of filesUnder(home.path)) for (const hidden of ['horse', 'ada@example.com']) expect(readFileSync(file).includes(hidden), file).toBe(false);
    expectPrivateFile(join(home.path, 'keychain', 'secrets.enc'));
    await api.call('DELETE', '/v1/browser/logins/shop.example');
    expect(await api.call('GET', '/v1/browser/logins')).toMatchObject({ logins: [] });
    await expect(api.call('DELETE', '/v1/browser/logins/shop.example')).rejects.toThrow('404');
  });

  it('refuse a short password and a site without https, and do not repeat the password', async ({ expect }) => {
    const { api } = await startInProcess(makeHome({ browser: { path: '/missing' } }));
    const save = (site: string, password: string) => api.call('PUT', `/v1/browser/logins/${encodeURIComponent(site)}`, { username: 'ada', password }).then(() => 'saved', String);
    const short = await save('shop.example', 'pears7!');
    expect(short).toContain('at least 8 characters');
    expect(short).not.toContain('pears7!');
    for (const site of ['http://shop.example', 'https://ada:secret@shop.example', 'shop example', '[::1]']) {
      const refused = await save(site, PASSWORD);
      expect(refused).toContain('must be the address of an https site');
      expect(refused).not.toContain('horse');
    }
  });

  describe.skipIf(program === null)('in the browser', { concurrent: true }, () => {
    it('fill in the page after approval, and the password reaches only the site', async ({ expect }) => {
      const provider = new FakeProvider();
      const { api, url, site, posts, home, daemon } = await startBrowsing({}, {}, isTestSite, provider);
      await api.call('PUT', `/v1/browser/logins/${encodeURIComponent(site)}`, { username: 'ada', password: PASSWORD });
      const session = await Session.create(api);
      const { output } = await run(api, session, 'browser_open', { url: `${url}/sign-in` });
      const asked = await session.send(call('browser_sign_in', { site, username: control(output, 'Email'), password: control(output, 'Password') }));
      expect(asked.approvals).toMatchObject([{ tool: 'browser_sign_in' }]);
      expect(posts).toEqual([]);
      await session.approveAll();
      expect((await session.results()).at(-1)).toMatchObject({ status: 'ok', output: expect.stringContaining('/signed-in') });
      expect(Object.fromEntries(new URLSearchParams(posts[0]))).toEqual({ email: 'ada', password: PASSWORD, notes: '' });
      expect(JSON.stringify([provider.requests, await session.results()])).not.toContain('horse');
      await daemon.stop();
      for (const file of filesUnder(home.path)) expect(readFileSync(file).includes('horse'), file).toBe(false);
    });

    it('do not show the user name that they filled in to the Bot, as text or as a picture', async ({ expect }) => {
      const { api, url, site } = await startBrowsing();
      await api.call('PUT', `/v1/browser/logins/${encodeURIComponent(site)}`, { username: 'ada', password: PASSWORD });
      const session = await Session.create(api);
      const { output } = await run(api, session, 'browser_open', { url: `${url}/prefilled` });
      const filled = await run(api, session, 'browser_sign_in', { site, username: control(output, 'Email') });
      expect(filled.output.match(/value "[^"]*"/g)).toEqual(Array(2).fill('value "(from the saved login)"'));
      expect((await run(api, session, 'browser_screenshot', {})).output).toContain('no picture was taken');
    });

    it('do not go into a field that starts to show its text when it gets the focus', async ({ expect }) => {
      const { api, url, site } = await startBrowsing();
      await api.call('PUT', `/v1/browser/logins/${encodeURIComponent(site)}`, { username: 'ada', password: PASSWORD });
      const session = await Session.create(api);
      const { output } = await run(api, session, 'browser_open', { url: `${url}/unmasks` });
      expect((await run(api, session, 'browser_sign_in', { site, password: control(output, 'Password') })).output).toContain('this is not a password field');
      expect((await run(api, session, 'browser_read', {})).output).not.toContain('redacted');
    });

    it('do not go into a field that shows the text, or to a site without a login', async ({ expect }) => {
      const { api, url, site, posts } = await startBrowsing();
      const session = await Session.create(api);
      const { output } = await run(api, session, 'browser_open', { url: `${url}/sign-in` });
      const signIn = (label: string) => run(api, session, 'browser_sign_in', { site, password: control(output, label) });
      expect((await signIn('Password')).output).toContain(`the user saved no login for ${site}`);
      await api.call('PUT', `/v1/browser/logins/${encodeURIComponent(site)}`, { username: 'ada', password: PASSWORD });
      expect((await signIn('Notes')).output).toContain('this is not a password field');
      expect((await run(api, session, 'browser_read', {})).output).not.toContain('value');
      expect(posts).toEqual([]);
    });
  });
});
