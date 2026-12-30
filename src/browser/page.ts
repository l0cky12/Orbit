import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { untilAborted } from '../abort.js';
import { MeetLink } from '../meet/invitation.js';
import { PageClosed, type CdpEvent } from './cdp.js';
import type { Chromium } from './chromium.js';
import { HAS_FOCUS, HAS_PAINTED, IS_LOADED, IS_ON_TOP, PUT_TEXT, type Login } from './page-scripts.js';
import { inOneLine, isControl, labelOf, pageLines, type AxNode, type ControlRef } from './page-text.js';
import { keyEvent, RULES, type PersonAction } from './person.js';

export type PageText = { url: string; site: string; title: string; lines: string[]; dialogs: string[]; isLoading: boolean };
export type Target = ControlRef & { site: string };
export type SignIn = { site: string; fields: { control: ControlRef; value: string; isPassword: boolean }[] };
type Location = { url: string; title: string; canGoBack: boolean; canGoForward: boolean };
/** `page` is the `id` of what the image shows. `image` is a JPEG in base64. The size is that of the page, not of the image. */
type Picture = { page: string; image: string; width: number; height: number };
export type Frame = Location & Picture;
type Screencast = { data: string; metadata: { deviceWidth: number; deviceHeight: number }; sessionId: number };
type History = { currentIndex: number; entries: { id: number; url: string; title: string }[] };
type Navigation = { errorText?: string; loaderId?: string; isDownload?: boolean };
type Node = { backendNodeId: number };

const POLL_MS = 100;
const QUIET_MS = 500;
const LOAD_MS = 15_000;
const FRAME_MS = 100;
const LOCATION_MS = 500;
const REDRAW_MS = 3_000;
const SCREENCAST = { format: 'jpeg', quality: 60 };
const SCREENSHOT = { format: 'jpeg', quality: 70 };
const DIALOGS_KEPT = 5;
const DIALOG_LENGTH = 500;
const BLANK = 'about:blank';

const siteOf = (url: string) => URL.parse(url)?.host || url;

// Only the owner can invite a meeting participant. This also covers a call reached through a redirect.
function checkBotPage(url: string) {
  const location = URL.parse(url);
  if (location?.hostname === 'meet.google.com' && MeetLink.safeParse(location.origin + location.pathname).success) {
    throw new Error('Ask the user to paste the Meet link in private chat and choose a mode on the Google Meet card.');
  }
}

export class Page {
  readonly targetId: string;
  readonly sessionId: string;
  readonly #chromium: Chromium;
  readonly #ready: Promise<unknown>;
  readonly #watchers = new Set<(frame: Frame) => void>();
  #documents = 0;
  #awaitingDocument = false;
  #picture: Picture | null = null;
  #frame: Frame | null = null;
  #lookingForLocation: NodeJS.Timeout | undefined;
  #nextRedraw = 0;
  #lastAnswer: Promise<unknown> = Promise.resolve();
  #lastInput: Promise<unknown> = Promise.resolve();
  #isLoading = false;
  #dialogs: string[] = [];
  readonly #filledIn = new Set<string>();

  constructor(chromium: Chromium, targetId: string, sessionId: string) {
    this.#chromium = chromium;
    this.targetId = targetId;
    this.sessionId = sessionId;
    const send = (method: string, params?: Record<string, unknown>) => chromium.send(method, params, sessionId);
    this.#ready = Promise.all([send('Page.enable'), send('Emulation.setFocusEmulationEnabled', { enabled: true }), send('Runtime.runIfWaitingForDebugger')]);
    this.#ready.catch(() => {});
  }

  /** Another document in the same page has another id. */
  get id(): string {
    return `${this.targetId}.${this.#documents}`;
  }

  receive({ method, params }: CdpEvent): void {
    if (method === 'Page.frameNavigated' && (params.frame as { id: string }).id === this.targetId) {
      this.#documents++;
      this.#awaitingDocument = false;
    }
    if (method === 'Page.frameStartedLoading' && params.frameId === this.targetId) this.#isLoading = true;
    if (method === 'Page.frameStoppedLoading' && params.frameId === this.targetId) this.#isLoading = false;
    if (method === 'Page.screencastFrame') this.#receiveFrame(params as Screencast);
    if (method === 'Page.javascriptDialogOpening') {
      const isLeaving = params.type === 'beforeunload';
      if (!isLeaving && this.#dialogs.length < DIALOGS_KEPT) this.#dialogs.push(String(params.message).slice(0, DIALOG_LENGTH));
      this.#tell('Page.handleJavaScriptDialog', { accept: isLeaving });
    }
  }

  watch(emit: (frame: Frame) => void): () => void {
    this.#watchers.add(emit);
    if (this.#watchers.size === 1) {
      this.#tell('Page.startScreencast', SCREENCAST);
      // Chromium sends no frame and no event for a new title.
      this.#lookingForLocation = setInterval(() => {
        this.#show();
        this.#replaceOldPicture().catch(() => {});
      }, LOCATION_MS).unref();
    } else if (this.#frame) emit(this.#frame);
    return () => {
      if (!this.#watchers.delete(emit) || this.#watchers.size > 0) return;
      clearInterval(this.#lookingForLocation);
      this.#picture = null;
      this.#frame = null;
      this.#tell('Page.stopScreencast');
    };
  }

  /**
   * Chromium can send the first picture of a document before the event that names it, and a page that stands still sends no other one.
   * A new screencast begins with a picture. It is only asked for when the document is drawn, so that it cannot show the one before.
   */
  async #replaceOldPicture(): Promise<void> {
    const { id } = this;
    const isOld = () => this.#picture !== null && this.#picture.page !== id && this.id === id;
    if (!isOld() || Date.now() < this.#nextRedraw || !(await this.#says(AbortSignal.timeout(REDRAW_MS), HAS_PAINTED)) || !isOld()) return;
    this.#nextRedraw = Date.now() + REDRAW_MS;
    this.#tell('Page.stopScreencast');
    this.#tell('Page.startScreencast', SCREENCAST);
  }

  #receiveFrame({ data, metadata, sessionId }: Screencast): void {
    this.#picture = { page: this.id, image: data, width: metadata.deviceWidth, height: metadata.deviceHeight };
    this.#show();
    // Chromium has a few frames on their way at once, so the answers keep a distance from each other. Without it, a video uses the whole processor.
    this.#lastAnswer = this.#lastAnswer.then(async () => {
      await sleep(FRAME_MS);
      this.#tell('Page.screencastFrameAck', { sessionId });
    });
  }

  #show(): void {
    const show = (history: History) => {
      // Until a new document is drawn, the picture is still of the one before.
      if (this.#picture?.page !== this.id) return;
      const frame = { ...locationIn(history), ...this.#picture };
      if (isDeepStrictEqual(frame, this.#frame)) return;
      this.#frame = frame;
      for (const emit of this.#watchers) emit(frame);
    };
    this.#chromium.send<History>('Page.getNavigationHistory', {}, this.sessionId).then(show, () => {});
  }

  /** It waits for its turn, but while the site is slow the page can be used, or sent to another address. */
  async open(url: string, signal: AbortSignal, isSeen?: () => boolean): Promise<void> {
    if (!isSeen) checkBotPage(url);
    const { before, loaded } = await this.#alone(signal, async () => ({ before: this.id, loaded: this.#send<Navigation>(signal, 'Page.navigate', { url }) }), isSeen);
    const { errorText, loaderId, isDownload } = await loaded;
    if (errorText) throw new Error(`${errorText}. The site did not answer, or its address is not on the public internet, which is all the browser can reach.`);
    // Chromium can acknowledge a new document before frameNavigated retires the old page ID.
    if (loaderId && !isDownload && this.id === before) this.#awaitingDocument = true;
  }

  stopLoading(): void {
    this.#tell('Page.stopLoading');
  }

  async settle(signal: AbortSignal): Promise<void> {
    const deadline = Date.now() + LOAD_MS;
    for (let quiet = 0; Date.now() < deadline; ) {
      await sleep(POLL_MS, undefined, { signal });
      quiet = this.#isLoading ? 0 : quiet + POLL_MS;
      if (quiet >= QUIET_MS && (await this.#says(signal, IS_LOADED))) return;
    }
  }

  async read(signal: AbortSignal): Promise<PageText> {
    const { url, title } = await this.#location(signal);
    const isLoading = !(await this.#says(signal, IS_LOADED));
    const lines = await this.#lines(signal);
    const dialogs = this.#dialogs;
    this.#dialogs = [];
    return { url, site: siteOf(url), title, lines, dialogs, isLoading };
  }

  /** `text` is what the same document said just before and just after, so that the caller can tell from it what the picture shows. */
  async screenshot(signal: AbortSignal): Promise<{ url: string; site: string; text: string; picture: Buffer }> {
    await this.settle(signal);
    const { id } = this;
    const before = await this.#lines(signal);
    const { data } = await this.#send<{ data: string }>(signal, 'Page.captureScreenshot', SCREENSHOT);
    const after = await this.#lines(signal);
    const { url, title } = await this.#location(signal);
    if (this.id !== id) throw new Error('the page changed at that moment, so no picture was taken. Try again.');
    return { url, site: siteOf(url), text: [title, ...before, ...after].join('\n'), picture: Buffer.from(data, 'base64') };
  }

  async #lines(signal: AbortSignal): Promise<string[]> {
    const { nodes } = await this.#send<{ nodes: AxNode[] }>(signal, 'Accessibility.getFullAXTree');
    return pageLines(nodes, this.#filledIn);
  }

  click(target: Target, signal: AbortSignal): Promise<void> {
    return this.#alone(signal, async () => {
      const node = await this.#findApproved(target, signal);
      await this.#send(signal, 'DOM.scrollIntoViewIfNeeded', node);
      const { quads } = await this.#send<{ quads: number[][] }>(signal, 'DOM.getContentQuads', node);
      const [left = 0, top = 0, , , right = 0, bottom = 0] = quads[0] ?? [];
      const [x, y] = [(left + right) / 2, (top + bottom) / 2];
      // The page can react to the pointer, so the control is checked again once the pointer is there.
      await this.#send(signal, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await this.#findApproved(target, signal);
      if ((await this.#isFrameAt(signal, x, y)) || !(await this.#callOn<boolean>(signal, node, IS_ON_TOP, [x, y, target.label]))) throw new Error('something else on the page covers this element. Read the page, and close what covers it first.');
      await this.#pressMouse(signal, x, y, 1);
    });
  }

  type(target: Target, text: string, submit: boolean, signal: AbortSignal): Promise<void> {
    return this.#alone(signal, async () => {
      const node = await this.#putText(target, text, signal);
      if (submit) await this.#submit(node, signal);
    });
  }

  signIn({ site, fields }: SignIn, signal: AbortSignal): Promise<void> {
    return this.#alone(signal, async () => {
      let last: Node | undefined;
      for (const { control, value, isPassword } of fields) {
        this.#filledIn.add(inOneLine(value));
        last = await this.#putText({ site, ...control }, value, signal, { site, isPassword });
      }
      if (last) await this.#submit(last, signal);
    });
  }

  /** `isSeen` tells whether the person still sees what they acted on. */
  perform(action: PersonAction, isSeen: () => boolean, signal: AbortSignal): Promise<void> {
    if (action.kind === 'open') return this.open(action.url, signal, isSeen);
    const canAct = () => isSeen() && !(RULES[action.kind].isInput && this.#awaitingDocument);
    return this.#alone(signal, () => this.#performNow(action, signal), canAct);
  }

  async #performNow(action: Exclude<PersonAction, { kind: 'open' }>, signal: AbortSignal): Promise<void> {
    switch (action.kind) {
      case 'reload':
        return void (await this.#send(signal, 'Page.reload'));
      case 'back':
      case 'forward': {
        const { currentIndex, entries } = await this.#history(signal);
        const entry = entries[currentIndex + (action.kind === 'back' ? -1 : 1)];
        if (entry && entry.url !== BLANK) await this.#send(signal, 'Page.navigateToHistoryEntry', { entryId: entry.id });
        return;
      }
      case 'click':
        await this.#send(signal, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: action.x, y: action.y });
        return this.#pressMouse(signal, action.x, action.y, action.count);
      case 'scroll': {
        const { kind, ...wheel } = action;
        return this.#input(signal, 'Input.dispatchMouseEvent', { type: 'mouseWheel', ...wheel });
      }
      case 'text':
        return this.#input(signal, 'Input.insertText', { text: action.text });
      case 'key':
        return this.#press(signal, keyEvent(action.key));
    }
  }

  /** The Bot and the person share the pointer and the focus, so each step of one ends before the other goes on. */
  #alone<Result>(signal: AbortSignal, step: () => Promise<Result>, isSeen = () => true): Promise<Result> {
    const done = this.#lastInput.then(() => {
      signal.throwIfAborted();
      if (!isSeen()) throw new Error('the browser shows another page now, so nothing was done');
      return step();
    });
    this.#lastInput = done.catch(() => {});
    return untilAborted(signal, done);
  }

  async #putText(target: Target, text: string, signal: AbortSignal, login?: Login): Promise<Node> {
    const node = await this.#findApproved(target, signal);
    const problem = await this.#callOn<string>(signal, node, PUT_TEXT, [text, login]);
    if (problem) throw new Error(problem);
    return node;
  }

  async #submit(node: Node, signal: AbortSignal): Promise<void> {
    if (!(await this.#callOn<boolean>(signal, node, HAS_FOCUS))) throw new Error('the page moved the focus to something else, so Enter was not pressed. Call browser_read to see the page now.');
    await this.#press(signal, keyEvent('Enter'));
  }

  /** A frame belongs to another page, which can put any button of its own inside a control that the user approved. */
  async #isFrameAt(signal: AbortSignal, x: number, y: number): Promise<boolean> {
    const { cssVisualViewport: view } = await this.#send<{ cssVisualViewport: { pageX: number; pageY: number } }>(signal, 'Page.getLayoutMetrics');
    const point = { x: Math.round(x + view.pageX), y: Math.round(y + view.pageY) };
    const { backendNodeId, frameId } = await this.#send<{ backendNodeId: number; frameId: string }>(signal, 'DOM.getNodeForLocation', point);
    const { node } = await this.#send<{ node: { frameId?: string } }>(signal, 'DOM.describeNode', { backendNodeId });
    return frameId !== this.targetId || node.frameId !== undefined;
  }

  async #pressMouse(signal: AbortSignal, x: number, y: number, clickCount: number): Promise<void> {
    const press = { x, y, button: 'left', clickCount };
    await this.#input(signal, 'Input.dispatchMouseEvent', { type: 'mousePressed', ...press }, { type: 'mouseReleased', ...press });
  }

  async #press(signal: AbortSignal, key: Record<string, unknown>): Promise<void> {
    await this.#input(signal, 'Input.dispatchKeyEvent', { type: 'text' in key ? 'keyDown' : 'rawKeyDown', ...key }, { type: 'keyUp', key: key.key, code: key.code });
  }

  /** Input that closes the page did its work, though Chromium then does not answer it. */
  async #input(signal: AbortSignal, method: string, ...events: Record<string, unknown>[]): Promise<void> {
    try {
      for (const event of events) await this.#send(signal, method, event);
    } catch (error) {
      if (!(error instanceof PageClosed)) throw error;
    }
  }

  async #findApproved({ site, element, label }: Target, signal: AbortSignal): Promise<Node> {
    const { url } = await this.#location(signal);
    checkBotPage(url);
    if (siteOf(url) !== site) throw new Error(`the open page is on ${siteOf(url)}, not on ${site}`);
    const found = await this.#send<{ nodes: AxNode[] }>(signal, 'Accessibility.getPartialAXTree', { backendNodeId: element, fetchRelatives: false }).catch(() => {
      signal.throwIfAborted();
      return { nodes: [] };
    });
    const node = found.nodes.find(({ backendDOMNodeId }) => backendDOMNodeId === element);
    if (!node || !isControl(node)) throw new Error(`the page has no control ${element} now. Call browser_read to see what it has.`);
    if (labelOf(node) !== label) throw new Error(`control ${element} is labelled ${JSON.stringify(labelOf(node))} now, not ${JSON.stringify(label)}`);
    return { backendNodeId: element };
  }

  #history = (signal: AbortSignal) => this.#send<History>(signal, 'Page.getNavigationHistory');

  async #location(signal: AbortSignal): Promise<Location> {
    return locationIn(await this.#history(signal));
  }

  async #says(signal: AbortSignal, expression: string): Promise<boolean> {
    try {
      const { result } = await this.#send<{ result: { value?: unknown } }>(signal, 'Runtime.evaluate', { expression, contextId: await this.#ownWorld(signal) });
      return result.value === true;
    } catch (error) {
      if (signal.aborted || error instanceof PageClosed) throw error;
      return false;
    }
  }

  async #ownWorld(signal: AbortSignal): Promise<number> {
    const { executionContextId } = await this.#send<{ executionContextId: number }>(signal, 'Page.createIsolatedWorld', { frameId: this.targetId, worldName: 'agentd' });
    return executionContextId;
  }

  async #callOn<Result>(signal: AbortSignal, node: Node, functionDeclaration: string, values: unknown[] = []): Promise<Result> {
    const executionContextId = await this.#ownWorld(signal);
    const { object } = await this.#send<{ object: { objectId: string } }>(signal, 'DOM.resolveNode', { ...node, executionContextId });
    const call = { objectId: object.objectId, functionDeclaration, arguments: values.map((value) => ({ value })), returnByValue: true };
    const { result, exceptionDetails } = await this.#send<{ result: { value: Result }; exceptionDetails?: unknown }>(signal, 'Runtime.callFunctionOn', call);
    if (exceptionDetails) throw new Error('the page changed at that moment. Call browser_read to see the page now.');
    return result.value;
  }

  async #send<Result = unknown>(signal: AbortSignal, method: string, params?: Record<string, unknown>): Promise<Result> {
    await untilAborted(signal, this.#ready);
    signal.throwIfAborted();
    return untilAborted(signal, this.#chromium.send<Result>(method, params, this.sessionId));
  }

  #tell(method: string, params?: Record<string, unknown>): void {
    this.#chromium.send(method, params, this.sessionId).catch(() => {});
  }
}

function locationIn({ currentIndex, entries }: History): Location {
  const { url, title } = entries[currentIndex] ?? { url: BLANK, title: '' };
  const canGoBack = currentIndex > 0 && entries[currentIndex - 1]?.url !== BLANK;
  return { url, title, canGoBack, canGoForward: currentIndex < entries.length - 1 };
}
