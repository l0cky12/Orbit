import { setTimeout as delay } from 'node:timers/promises';
import { untilAborted } from '../abort.js';
import type { Chromium } from '../browser/chromium.js';
import { MAX_TEXT, type Caption } from './notes.js';
import { MEET_PAGE } from './page.js';
import type { LogFields } from '../log-fields.js';

export type Join = { code: string; name: string; signedIn: boolean; replies: boolean };
export type Screen =
  | { state: 'opening' | 'waiting' | 'denied' | 'blocked' | 'unsupported' | 'login' | 'invalid' | 'redirect' | 'gone' | 'ended' | 'removed' | 'reloaded' }
  | { state: 'live'; enabled: boolean; chat: boolean; captions: Caption[]; messages: string[]; overflow: boolean; shortcut: boolean; people: number | null };
type FinalCaptions = { captions: Caption[]; overflow: boolean };
/** Counts of what the page and the frames of its chat have, to find out why the chat does not work. */
export type ChatOutline = Pick<LogFields, 'host' | 'fields' | 'isNamed' | 'messages' | 'frames' | 'hasChatButton' | 'width' | 'controls' | 'people' | 'hasNameField' | 'hasJoinButton'>[];
export type MeetTab = {
  read(signal: AbortSignal): Promise<Screen>;
  reply(text: string, signal: AbortSignal): Promise<boolean>;
  outline(): Promise<ChatOutline>;
  close(): Promise<FinalCaptions | void>;
};

type Result<T> = { result: { value: T; objectId?: string }; exceptionDetails?: unknown };
type FrameTree = { frame: { id: string; loaderId: string; url: string }; childFrames?: FrameTree[] };
type Chat = { chat: boolean; messages: string[] };
/** The page script in one document. */
type Reader = <T>(functionDeclaration: string, values?: unknown[]) => Promise<T>;
const ORIGIN = 'https://meet.google.com';
const CHAT_ORIGIN = 'https://chat.google.com';
const SENT_MS = 1_000;
const PAGE_SIZE = { width: 1280, height: 900 };

const framesIn = ({ frame, childFrames = [] }: FrameTree): FrameTree['frame'][] => [frame, ...childFrames.flatMap(framesIn)];

export async function openTab(browser: Chromium, join: Join, signal: AbortSignal): Promise<MeetTab> {
  const { code, name, signedIn, replies } = join;
  const location = ORIGIN + '/' + code;
  const { targetId } = await browser.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank', newWindow: true });
  const { sessionId } = await browser.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
  const send = <T>(method: string, params?: Record<string, unknown>) => browser.send<T>(method, params, sessionId);
  // Chrome can give a frame of another site a process and a session of its own.
  const sessions = new Set([sessionId]);
  const follow = (session: string) => browser.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, session);
  browser.onEvent(({ method, params, sessionId: parent }) => {
    if (method === 'Target.detachedFromTarget') sessions.delete((params as { sessionId: string }).sessionId);
    if (method !== 'Target.attachedToTarget' || !parent || !sessions.has(parent)) return;
    const { sessionId: session, targetInfo } = params as { sessionId: string; targetInfo: { type: string } };
    if (targetInfo.type !== 'iframe') return;
    sessions.add(session);
    follow(session).catch(() => sessions.delete(session));
  });
  if (replies) await follow(sessionId);
  await browser.send('Browser.setDownloadBehavior', { behavior: 'deny' });
  // A receive-only participant. Deny every capture permission even if the Bot profile had allowed it before.
  await browser.send('Browser.grantPermissions', { origin: ORIGIN, permissions: [] });
  // Meet leaves out the chat button in a narrow window, and some desktops and builds of Chrome make one.
  await send('Emulation.setDeviceMetricsOverride', { ...PAGE_SIZE, deviceScaleFactor: 0, mobile: false });
  const { frameId, errorText } = await send<{ frameId: string; errorText?: string }>('Page.navigate', { url: location + '?hl=en' });
  if (errorText) throw new Error(`Meet did not load: ${errorText.replace('net::', '')}`);

  const documentInfo = async () => {
    const { frameTree: { frame } } = await send<{ frameTree: { frame: { url: string; loaderId: string } } }>('Page.getFrameTree');
    const url = new URL(frame.url);
    const state = url.origin + url.pathname === location ? 'meet'
      : url.origin === 'https://accounts.google.com' ? 'login' : 'redirect';
    return { url: frame.url, loaderId: frame.loaderId, state } as const;
  };
  let document = await documentInfo();
  while (document.url === 'about:blank') {
    await delay(100, undefined, { signal });
    document = await documentInfo();
  }
  signal.throwIfAborted();
  if (document.state !== 'meet') {
    const state = document.state;
    return { read: async () => ({ state }), reply: async () => false, outline: async () => [], close: browser.close };
  }

  // Otherwise Chrome can consume the first Enter key to focus an obscured
  // window, leaving the reply in the composer when the user works elsewhere.
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const readerIn = async (session: string, frame: string, panel: boolean): Promise<Reader> => {
    const { executionContextId } = await browser.send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId: frame, worldName: 'skydocked-meet' }, session);
    const { result: { objectId } } = await browser.send<Result<unknown>>('Runtime.callFunctionOn', {
      functionDeclaration: MEET_PAGE, executionContextId, arguments: [code, name, signedIn, replies, MAX_TEXT, panel].map((value) => ({ value })),
    }, session);
    if (!objectId) throw new Error('Meet controls are unavailable');
    return async <T>(functionDeclaration: string, values: unknown[] = []) => {
      const response = await browser.send<Result<T>>('Runtime.callFunctionOn', {
        objectId, functionDeclaration, arguments: values.map((value) => ({ value })), returnByValue: true,
      }, session);
      if (response.exceptionDetails) throw new Error('Meet controls changed', { cause: new Error(JSON.stringify(response.exceptionDetails).slice(0, 2_000)) });
      return response.result.value;
    };
  };
  const action = await readerIn(sessionId, frameId, false);
  /** Where the last working chat is. The page itself has none in a meeting whose chat is a frame of Google Chat. */
  let chatAt = action;
  const chatFrames = new Map<string, Reader>();
  const readFrames = async () => {
    const found = new Set<string>();
    for (const session of sessions) {
      const tree = await browser.send<{ frameTree: FrameTree }>('Page.getFrameTree', undefined, session).catch(() => null);
      for (const { id, loaderId, url } of tree ? framesIn(tree.frameTree) : []) {
        if (URL.parse(url)?.origin !== CHAT_ORIGIN) continue;
        const key = [session, id, loaderId].join();
        found.add(key);
        // A frame can go away or load again at any time. The next read finds it as it is then.
        const reader = chatFrames.get(key) ?? await readerIn(session, id, true).catch(() => null);
        if (reader) chatFrames.set(key, reader);
      }
    }
    for (const key of chatFrames.keys()) if (!found.has(key)) chatFrames.delete(key);
    for (const reader of chatFrames.values()) {
      const view = await reader<Chat>('function () { return this.readChat() }').catch(() => null);
      if (!view?.chat) continue;
      chatAt = reader;
      return view;
    }
    return null;
  };
  const press = async (key: string, code: string, keyCode: number) => {
    const event = { key, code, windowsVirtualKeyCode: keyCode };
    await send('Input.dispatchKeyEvent', { ...event, type: 'keyDown' });
    await send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
  };
  const step = async (): Promise<Screen> => {
    try {
      const screen = await action<Screen>('function (elsewhere) { return this.step(elsewhere) }', [chatFrames.size > 0]);
      if (screen.state !== 'live' || !replies) return screen;
      if (screen.chat) {
        chatAt = action;
        return screen;
      }
      return { ...screen, ...await readFrames() };
    } catch (error) {
      // A navigation destroys the reader. Report where Meet went, without
      // replaying the join click or sending a reply into another document.
      const current = await documentInfo();
      if (current.state !== 'meet') return { state: current.state };
      if (current.loaderId !== document.loaderId) return { state: 'reloaded' };
      throw error;
    }
  };
  let pending: Promise<Screen> | undefined;
  return {
    async read(stop) {
      stop.throwIfAborted();
      // The page drains its caption queue on each step. A late answer still belongs
      // to this call, so the next read should pick it up instead of skipping it.
      pending ??= step();
      try {
        const view = await untilAborted(stop, pending);
        if (view.state === 'live' && view.shortcut) await untilAborted(stop, press('c', 'KeyC', 67));
        return view;
      } finally {
        if (!stop.aborted) pending = undefined;
      }
    },
    async reply(text, stop) {
      stop.throwIfAborted();
      const chat = chatAt;
      const isSent = async () => {
        for (let waited = 0; waited < SENT_MS; waited += 100) {
          await delay(100, undefined, { signal: stop });
          if (await untilAborted(stop, chat<boolean>('function () { return this.submitted() }'))) return true;
        }
        return false;
      };
      const ready = await untilAborted(stop, chat<boolean>('function (text) { return this.write(text) }', [text]));
      if (!ready || stop.aborted) return false;
      await untilAborted(stop, press('Enter', 'Enter', 13));
      if (await isSent()) return true;
      // The field still has our reply, so Enter did not send it. A host can also have turned the chat off.
      return await untilAborted(stop, chat<boolean>('function () { return this.send() }')) && isSent();
    },
    async outline() {
      const outlines = [action, ...chatFrames.values()].map((read) => read<ChatOutline[number]>('function () { return this.outline() }').catch(() => null));
      return (await Promise.all(outlines)).filter((outline) => outline !== null);
    },
    async close() {
      try {
        // An interrupted read may already have drained part of the page queue.
        // Keep it in front of the last corrections, even when Meet has ended.
        const stop = AbortSignal.timeout(1500);
        const leave = action<FinalCaptions & { clicked: boolean }>('function () { return this.leave() }');
        const [read, final] = await Promise.all([
          pending && untilAborted(stop, pending).catch(() => undefined),
          untilAborted(stop, leave).catch(() => undefined),
        ]);
        if (final?.clicked) await delay(250);
        if (read?.state !== 'live') return final;
        return { captions: read.captions.concat(final?.captions ?? []), overflow: read.overflow || !!final?.overflow };
      } finally {
        await browser.close();
      }
    },
  };
}
