import { setTimeout as delay } from 'node:timers/promises';
import { untilAborted } from '../abort.js';
import type { Chromium } from '../browser/chromium.js';
import type { AvatarCamera, AvatarSource } from './avatar-video.js';
import { MAX_TEXT, type Caption } from './notes.js';
import { MEET_PAGE } from './page.js';

export type GuestEntry = 'assisted' | 'manual' | 'automatic' | 'automaticChrome' | 'integrated' | 'integratedAssisted';
export const isIntegrated = (entry?: GuestEntry) => entry === 'integrated' || entry === 'integratedAssisted';
export type TabAction = 'preview' | 'popOut' | 'dock';
export type TabView = { visible: boolean; jpeg?: string };
export type Join = { code: string; name: string; signedIn: boolean; replies: boolean; avatarFrame?: AvatarSource; entry?: GuestEntry };
export type GuestPrompt = 'media' | 'guest' | 'name' | 'sign_in' | 'loading' | 'ready';
export type Screen =
  | { state: 'guest_window'; prompt: GuestPrompt }
  | { state: 'opening'; prompt?: GuestPrompt }
  | { state: 'wrong_guest' | 'window_closed' }
  | { state: 'no_guest_entry'; lookupStatus?: number; lookupAtMedia?: 'complete' | 'pending' | 'not_started' }
  | { state: 'waiting'; beforeWaiting?: FinalCaptions }
  | { state: 'requesting' | 'denied' | 'blocked' | 'unsupported' | 'no_response' | 'guests_blocked' | 'login' | 'invalid' | 'redirect' | 'gone' | 'ended' | 'removed' | 'reloaded' }
  | { state: 'live'; avatarTurn?: number; enabled: boolean; localSpeech?: 'active' | 'failed'; chat: boolean; captions: Caption[]; messages: string[]; overflow: boolean; shortcut: boolean; people: number | null };
type FinalCaptions = { captions: Caption[]; overflow: boolean };
export type LeaveResult = FinalCaptions & { clicked: boolean };
/** Counts of what the page and the frames of its chat have, to find out why the chat does not work. */
export type ChatOutline = Record<string, string | number | boolean>[];
export type MeetTab = {
  /** Disconnect a refused guest and wait for the owner to close the visible window. */
  holdRefusal?(): Promise<void>;
  privateTab?: {
    readonly visible: boolean;
    control(action: TabAction, signal: AbortSignal): Promise<TabView>;
  };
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

/** Each page step drains its caption queue. A late result belongs to the next
 * read, or must precede the last corrections if the owner leaves meanwhile. */
export function screenReader(step: () => Promise<Screen>, camera?: AvatarCamera) {
  let pending: Promise<Screen> | undefined;
  return {
    async read(stop: AbortSignal) {
      stop.throwIfAborted();
      pending ??= step();
      try {
        const screen = await untilAborted(stop, pending);
        camera?.update(screen);
        return screen;
      } finally {
        if (!stop.aborted) pending = undefined;
      }
    },
    async finish(stop: AbortSignal, leave: Promise<LeaveResult | false>) {
      const [read, final] = await Promise.all([
        pending && untilAborted(stop, pending).catch(() => undefined),
        untilAborted(stop, leave).catch(() => undefined),
      ]);
      const earlier = read?.state === 'live' ? read : read?.state === 'waiting' ? read.beforeWaiting : undefined;
      if (!earlier) return final || undefined;
      return {
        clicked: !!final && final.clicked,
        captions: earlier.captions.concat(final ? final.captions : []),
        overflow: earlier.overflow || (!!final && final.overflow),
      };
    },
  };
}

export async function openTab(browser: Chromium & { avatarVideo?: boolean; camera?: AvatarCamera | undefined }, join: Join, signal: AbortSignal): Promise<MeetTab> {
  const { code, name, signedIn, replies } = join;
  const location = ORIGIN + '/' + code;
  const { targetId } = await browser.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank', newWindow: true });
  const { sessionId } = await browser.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
  const send = <T>(method: string, params?: Record<string, unknown>) => browser.send<T>(method, params, sessionId);
  // Chrome can give a frame of another site a process and a session of its own.
  const sessions = new Set([sessionId]);
  let avatarContext: number | undefined;
  const follow = (session: string) => browser.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, session);
  browser.onEvent(({ method, params, sessionId: parent }) => {
    if (method === 'Runtime.bindingCalled' && parent === sessionId && avatarContext !== undefined) {
      const { executionContextId, name, payload } = params as { executionContextId: number; name: string; payload: string };
      if (executionContextId === avatarContext && name === 'orbitAvatarTurn') browser.camera?.cue(Number(payload));
      return;
    }
    if (method === 'Target.detachedFromTarget') sessions.delete((params as { sessionId: string }).sessionId);
    if (method !== 'Target.attachedToTarget' || !parent || !sessions.has(parent)) return;
    const { sessionId: session, targetInfo } = params as { sessionId: string; targetInfo: { type: string } };
    if (targetInfo.type !== 'iframe') return;
    sessions.add(session);
    follow(session).catch(() => sessions.delete(session));
  });
  if (replies) await follow(sessionId);
  await browser.send('Browser.setDownloadBehavior', { behavior: 'deny' });
  // Only a freshly isolated guest browser can opt into video. A request
  // payload alone must never grant access to a camera in a normal process.
  const avatarVideo = !signedIn && !!browser.avatarVideo;
  await browser.send('Browser.grantPermissions', { origin: ORIGIN, permissions: avatarVideo ? ['videoCapture'] : [] });
  // Meet leaves out the chat button in a narrow window, and some desktops and builds of Chrome make one.
  await send('Emulation.setDeviceMetricsOverride', { ...PAGE_SIZE, deviceScaleFactor: 0, mobile: false });
  const { frameId, errorText } = await send<{ frameId: string; errorText?: string }>('Page.navigate', { url: location + '?hl=en' });
  if (errorText) throw new Error('Meet did not load');

  const documentInfo = async () => {
    const { frameTree: { frame } } = await send<{ frameTree: { frame: { url: string; loaderId: string } } }>('Page.getFrameTree');
    const url = new URL(frame.url);
    const state = url.origin === ORIGIN && [`/${code}`, `/meet/${code}`].includes(url.pathname) ? 'meet'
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
    const { executionContextId } = await browser.send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId: frame, worldName: 'orbit-meet' }, session);
    if (avatarVideo && browser.camera && !panel) {
      // Scope the optional notification to the isolated main-frame reader.
      // If a browser lacks binding support the ordinary read still works.
      await send('Runtime.addBinding', { name: 'orbitAvatarTurn', executionContextId })
        .then(() => { avatarContext = executionContextId; }, () => {});
    }
    const { result: { objectId } } = await browser.send<Result<unknown>>('Runtime.callFunctionOn', {
      functionDeclaration: MEET_PAGE, executionContextId, arguments: [code, name, signedIn, replies, MAX_TEXT, panel, 'background', avatarVideo && !panel].map((value) => ({ value })),
    }, session);
    if (!objectId) throw new Error('Meet controls are unavailable');
    return async <T>(functionDeclaration: string, values: unknown[] = []) => {
      const response = await browser.send<Result<T>>('Runtime.callFunctionOn', {
        objectId, functionDeclaration, arguments: values.map((value) => ({ value })), returnByValue: true, awaitPromise: true,
      }, session);
      if (response.exceptionDetails) throw new Error('Meet controls changed');
      return response.result.value;
    };
  };
  const action = await readerIn(sessionId, frameId, false);
  if (avatarVideo && browser.camera) {
    await action('function () { this.onTurn(n => globalThis.orbitAvatarTurn?.(String(n))) }');
  }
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
      if (screen.state === 'live' && screen.shortcut) await press('c', 'KeyC', 67);
      if (screen.state === 'waiting') {
        // A host can move the Bot back to the waiting room. Re-seed any
        // separate Google Chat frame as history on the next admission.
        chatAt = action;
        chatFrames.clear();
      }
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
  const reader = screenReader(step, browser.camera);
  return {
    read: reader.read,
    async reply(text, stop) {
      stop.throwIfAborted();
      const chat = chatAt;
      if (chat !== action && !await untilAborted(stop, action<boolean>('function () { return this.canChat() }'))) return false;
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
        const final = await reader.finish(AbortSignal.timeout(1500), action<LeaveResult>('function () { return this.leave() }'));
        if (final?.clicked) await delay(250);
        return final;
      } finally {
        await browser.close();
      }
    },
  };
}
