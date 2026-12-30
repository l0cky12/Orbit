import { untilAborted } from '../abort.js';
import { errorMessage } from '../logger.js';
import type { Secrets } from '../secrets.js';
import { endedSessionIn, PageClosed, type CdpEvent } from './cdp.js';
import { launchChromium, type Chromium, type ChromiumOptions } from './chromium.js';
import { Page, type Frame, type PageText } from './page.js';
import { RULES, type PersonAction } from './person.js';

/** Cookies and storage belong to `profile`, one for each Bot. */
export type Owner = { profile: string; chat: string };
export const profileOf = (bot: string) => `bot:${bot}`;
/** A visible window on one screen, with a profile that keeps the sign-ins of its Bot. */
export type Screen = { profile: string; env: () => Promise<Record<string, string>> };
/** `program` is asked before each start, because a browser can be installed or updated in between. */
export type BrowserOptions = Omit<ChromiumOptions, 'program'> & { program(): string | null; idleMs: number; secrets: Pick<Secrets, 'redact'>; screen?: Screen };
/** `missing` means that this computer has no Chromium. */
export type BrowserView = { kind: 'missing' } | { kind: 'closed' } | ({ kind: 'page' } & Frame);
type Act = (page: Page, signal: AbortSignal) => Promise<void>;
type Work<Result> = (tab: Tab, signal: AbortSignal) => Promise<Result>;

/** A page that a person opened has no chat until a chat uses it. */
type Tab = { profile: string; chat: string | null; contextId: string | null; pages: Page[]; uses: number; lastUse: number; queue: Promise<unknown>; idle?: NodeJS.Timeout };
type Watcher = { profile: string; emit(view: BrowserView): void; page: Page | null | undefined; stop(): void };
type Attached = { sessionId: string; targetInfo: { type: string; targetId: string; browserContextId?: string; openerId?: string } };

const NO_BROWSER = 'there is no browser on this computer yet. Ask the user to choose Set up browser in the Browser tab next to this chat, then try again.';
const MAX_TABS = 6;
const MAX_PAGES = 4;
const ACTION_MS = 45_000;

/** One Chromium for every Bot. It runs only while a page is open. */
export class Browser {
  readonly #options: BrowserOptions;
  #chromium: Chromium | null = null;
  readonly #tabs = new Set<Tab>();
  readonly #watchers = new Set<Watcher>();
  #opening: Tab | null = null;
  #uses = 0;
  #lifecycle: Promise<unknown> = Promise.resolve();
  #isClosed = false;

  constructor(options: BrowserOptions) {
    this.#options = options;
  }

  open = (owner: Owner, signal: AbortSignal, act: Act) =>
    this.#use(
      owner,
      signal,
      (tab, both) => {
        this.#keepNewest(tab, 1);
        return actThenRead(tab, both, act);
      },
      () => this.#newTab(owner.profile, owner.chat),
    );

  use = (owner: Owner, signal: AbortSignal, act: Act) => this.#useOpen(owner, signal, (tab, both) => actThenRead(tab, both, act));

  screenshot = (owner: Owner, signal: AbortSignal) => this.#useOpen(owner, signal, (tab, both) => frontPage(tab).screenshot(both));

  /** Watching neither starts Chromium nor keeps a page open. */
  watch(profile: string, emit: (view: BrowserView) => void): () => void {
    const watcher: Watcher = { profile, emit, page: undefined, stop: () => {} };
    this.#watchers.add(watcher);
    this.#follow(watcher);
    return () => {
      this.#watchers.delete(watcher);
      watcher.stop();
    };
  }

  /** Tells who watches without a page whether there is a browser now. */
  recheck(): void {
    for (const watcher of this.#watchers) {
      if (watcher.page !== null) continue;
      watcher.page = undefined;
      this.#follow(watcher);
    }
  }

  /** `seen` is the page that the person saw, or null when none was open. */
  async perform(profile: string, seen: string | null, action: PersonAction, signal: AbortSignal): Promise<void> {
    if (this.#options.program() === null) throw new Error('there is no Chromium on this computer');
    const { limitMs, isInput } = RULES[action.kind];
    const deadline = AbortSignal.timeout(limitMs);
    const both = AbortSignal.any([signal, deadline]);
    let expected = seen;
    const isSeen = () => {
      const page = this.#shownTab(profile)?.pages.at(-1);
      return isInput ? page?.id === expected : page?.targetId === expected?.split('.')[0];
    };
    try {
      const tab = await this.#hold(both, async () => {
        const shown = this.#shownTab(profile);
        if (shown) return shown;
        if (seen !== null || action.kind !== 'open') throw new Error('no page is open');
        const opened = await this.#newTab(profile, null);
        expected = frontPage(opened).id;
        return opened;
      });
      try {
        await frontPage(tab).perform(action, isSeen, both);
      } finally {
        this.#release(tab);
      }
    } catch (error) {
      if (!deadline.aborted) throw error;
      throw new Error(`the page did not answer in ${limitMs / 1_000} seconds`, { cause: error });
    }
  }

  async reloadTrust(): Promise<void> {
    await this.#inTurn(() => this.#stop());
  }

  async close(): Promise<void> {
    this.#isClosed = true;
    await this.#chromium?.close();
    await this.#inTurn(() => this.#stop());
  }

  #useOpen<Result>(owner: Owner, signal: AbortSignal, work: Work<Result>): Promise<Result> {
    return this.#use(owner, signal, work, async () => {
      const opened = [...this.#tabs].find(({ profile, chat }) => profile === owner.profile && chat === null);
      if (!opened) throw new Error('no page is open in this chat. A page closes when it is not used for a while. Call browser_open first.');
      opened.chat = owner.chat;
      return opened;
    });
  }

  async #use<Result>({ profile, chat }: Owner, signal: AbortSignal, work: Work<Result>, otherwise: () => Promise<Tab>): Promise<Result> {
    const deadline = AbortSignal.timeout(ACTION_MS);
    const both = AbortSignal.any([signal, deadline]);
    const tab = await this.#hold(both, async () => {
      const old = [...this.#tabs].find((each) => each.chat === chat);
      if (old && old.pages.length > 0 && old.profile === profile) return old;
      if (old) await this.#closeTab(old);
      return otherwise();
    });
    const result = tab.queue.then(() => work(tab, both));
    tab.queue = result.catch(() => {});
    try {
      return await result;
    } catch (error) {
      if (signal.aborted) for (const page of tab.pages) page.stopLoading();
      if (!deadline.aborted) throw error;
      await this.#inTurn(() => this.#closeTab(tab));
      throw new Error(`the page did not answer in ${ACTION_MS / 1_000} seconds, so it was closed`, { cause: error });
    } finally {
      this.#release(tab);
    }
  }

  /** A held tab does not close for being idle. The caller must release it. */
  async #hold(signal: AbortSignal, find: () => Promise<Tab>): Promise<Tab> {
    const held = this.#inTurn(async () => {
      signal.throwIfAborted();
      const tab = await find();
      tab.uses++;
      tab.lastUse = ++this.#uses;
      this.#showNewest();
      return tab;
    });
    try {
      return await untilAborted(signal, held);
    } catch (error) {
      held.then((tab) => this.#release(tab)).catch(() => {});
      throw error;
    }
  }

  #release(tab: Tab): void {
    tab.uses--;
    this.#closeWhenIdle(tab);
  }

  /** Without a page, a tab holds only the sign-ins of the Bot, so it closes at once. */
  #closeWhenIdle(tab: Tab): void {
    clearTimeout(tab.idle);
    if (tab.uses > 0) return;
    const closeIfIdle = () => this.#inTurn(async () => (tab.uses === 0 ? this.#closeTab(tab) : undefined));
    tab.idle = setTimeout(() => void closeIfIdle(), tab.pages.length === 0 ? 0 : this.#options.idleMs).unref();
  }

  #shownTab(profile: string): Tab | undefined {
    const tabs = [...this.#tabs].filter((tab) => tab.profile === profile && tab.pages.length > 0);
    return tabs.sort((a, b) => b.lastUse - a.lastUse)[0];
  }

  #showNewest(): void {
    for (const watcher of this.#watchers) this.#follow(watcher);
  }

  #follow(watcher: Watcher): void {
    const page = this.#shownTab(watcher.profile)?.pages.at(-1) ?? null;
    if (page === watcher.page) return;
    watcher.stop();
    watcher.page = page;
    const { redact } = this.#options.secrets;
    watcher.stop = page?.watch((frame) => watcher.emit({ kind: 'page', ...frame, url: redact(frame.url), title: redact(frame.title) })) ?? (() => {});
    if (!page) watcher.emit({ kind: this.#options.program() === null ? 'missing' : 'closed' });
  }

  #inTurn<Result>(step: () => Promise<Result>): Promise<Result> {
    const result = this.#lifecycle.then(step);
    this.#lifecycle = result.catch(() => {});
    return result;
  }

  async #newTab(profile: string, chat: string | null): Promise<Tab> {
    if (this.#isClosed) throw new Error('agentd is stopping');
    if (this.#tabs.size >= MAX_TABS) await this.#closeLeastRecent();
    const chromium = this.#chromium ?? (await this.#start());
    const shared = [...this.#tabs].find((tab) => tab.profile === profile)?.contextId;
    /* The own context of Chromium is the only one that it writes to disk. */
    const contextId = this.#options.screen ? null : shared ?? (await this.#newContext(chromium));
    const tab: Tab = { profile, chat, contextId, pages: [], uses: 0, lastUse: 0, queue: Promise.resolve() };
    this.#tabs.add(tab);
    this.#opening = tab;
    try {
      // In one window, full Chromium stops drawing a page when another one opens.
      await chromium.send('Target.createTarget', { url: 'about:blank', ...(contextId !== null && { browserContextId: contextId }), newWindow: true });
      if (tab.pages.length === 0) throw new Error('Chromium did not open a page');
      return tab;
    } catch (error) {
      await this.#closeTab(tab);
      throw error;
    } finally {
      this.#opening = null;
    }
  }

  async #newContext(chromium: Chromium): Promise<string> {
    try {
      const { browserContextId } = await chromium.send<{ browserContextId: string }>('Target.createBrowserContext');
      await chromium.send('Browser.setDownloadBehavior', { behavior: 'deny', browserContextId });
      return browserContextId;
    } catch (error) {
      if (this.#tabs.size === 0) await this.#stop();
      throw error;
    }
  }

  async #start(): Promise<Chromium> {
    const { logger } = this.#options;
    const { screen } = this.#options;
    const program = this.#options.program();
    if (program === null) throw new Error(NO_BROWSER);
    const chromium = await launchChromium({ ...this.#options, program }, screen && { profile: screen.profile, keep: true, window: await screen.env() });
    this.#chromium = chromium;
    chromium.onEvent((event) => this.#receive(chromium, event));
    void chromium.exited.then(() => {
      logger.info('browser stopped');
      if (this.#chromium === chromium) this.#forget();
    });
    try {
      if (this.#isClosed) throw new Error('agentd is stopping');
      if (screen) await chromium.send('Browser.setDownloadBehavior', { behavior: 'deny' });
      await chromium.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    } catch (error) {
      await chromium.close();
      throw error;
    }
    logger.info('browser started');
    return chromium;
  }

  #receive(chromium: Chromium, event: CdpEvent): void {
    if (event.method === 'Target.attachedToTarget') return this.#attach(chromium, event.params as Attached);
    const gone = endedSessionIn(event);
    for (const tab of this.#tabs) {
      const page = tab.pages.find(({ sessionId }) => sessionId === (gone ?? event.sessionId));
      if (!page) continue;
      if (gone === undefined) return page.receive(event);
      tab.pages = tab.pages.filter((other) => other !== page);
      // A crashed page stays open until it is closed.
      chromium.send('Target.closeTarget', { targetId: page.targetId }).catch(() => {});
      if (tab.pages.length === 0) this.#closeWhenIdle(tab);
      return this.#showNewest();
    }
  }

  #attach(chromium: Chromium, { sessionId, targetInfo }: Attached): void {
    const { type, targetId, browserContextId, openerId } = targetInfo;
    const tab = openerId === undefined ? this.#opening : [...this.#tabs].find(({ pages }) => pages.some((page) => page.targetId === openerId));
    if (type === 'page' && tab && (tab.contextId === null || tab.contextId === browserContextId)) {
      tab.pages.push(new Page(chromium, targetId, sessionId));
      this.#keepNewest(tab, MAX_PAGES);
      return this.#showNewest();
    }
    const refuse = type === 'page' ? chromium.send('Target.closeTarget', { targetId }) : chromium.send('Runtime.runIfWaitingForDebugger', {}, sessionId);
    refuse.catch(() => {});
  }

  #keepNewest({ pages }: Tab, count: number): void {
    for (const { targetId } of pages.splice(0, pages.length - count)) this.#chromium?.send('Target.closeTarget', { targetId }).catch(() => {});
  }

  async #closeLeastRecent(): Promise<void> {
    const [oldest] = [...this.#tabs].filter(({ uses }) => uses === 0).sort((a, b) => a.lastUse - b.lastUse);
    if (!oldest) throw new Error(`${MAX_TABS} chats are using the browser, which is the most it serves at once. Try again later.`);
    await this.#closeTab(oldest);
  }

  async #closeTab(tab: Tab): Promise<void> {
    clearTimeout(tab.idle);
    const chromium = this.#chromium;
    if (!this.#tabs.delete(tab) || !chromium) return;
    this.#showNewest();
    if (this.#tabs.size === 0) return this.#stop();
    const isShared = [...this.#tabs].some(({ contextId }) => contextId === tab.contextId);
    const steps = isShared || tab.contextId === null
      ? tab.pages.map(({ targetId }) => chromium.send('Target.closeTarget', { targetId }))
      : [chromium.send('Target.disposeBrowserContext', { browserContextId: tab.contextId })];
    await Promise.all(steps).catch((error: unknown) => this.#options.logger.info('a page did not close', { error: errorMessage(error) }));
  }

  async #stop(): Promise<void> {
    const chromium = this.#chromium;
    this.#forget();
    await chromium?.close();
  }

  #forget(): void {
    for (const { idle } of this.#tabs) clearTimeout(idle);
    this.#chromium = null;
    this.#tabs.clear();
    this.#showNewest();
  }
}

function frontPage(tab: Tab): Page {
  const page = tab.pages.at(-1);
  if (!page) throw new Error('the page closed itself or crashed. Call browser_open to open it again.');
  return page;
}

/** Null means that the last page closed itself or crashed. */
async function actThenRead(tab: Tab, signal: AbortSignal, act: Act): Promise<PageText | null> {
  await act(frontPage(tab), signal);
  for (let page = tab.pages.at(-1); page; page = tab.pages.at(-1)) {
    try {
      await page.settle(signal);
      if (page === tab.pages.at(-1)) return await page.read(signal);
    } catch (error) {
      if (!(error instanceof PageClosed)) throw error;
    }
  }
  return null;
}
