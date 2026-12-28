import { setTimeout as delay } from 'node:timers/promises';
import { untilAborted } from '../abort.js';
import type { Chromium } from '../browser/chromium.js';
import { MAX_TEXT, type Caption } from './notes.js';
import { MEET_PAGE } from './page.js';

export type Join = { code: string; name: string; signedIn: boolean; replies: boolean };
export type Screen =
  | { state: 'opening' | 'waiting' | 'denied' | 'blocked' | 'unsupported' | 'login' | 'invalid' | 'redirect' | 'gone' | 'ended' | 'removed' | 'reloaded' }
  | { state: 'live'; enabled: boolean; chat: boolean; captions: Caption[]; messages: string[]; overflow: boolean; shortcut: boolean };
type FinalCaptions = { captions: Caption[]; overflow: boolean };
export type MeetTab = {
  read(signal: AbortSignal): Promise<Screen>;
  reply(text: string, signal: AbortSignal): Promise<boolean>;
  close(): Promise<FinalCaptions | void>;
};

type Result<T> = { result: { value: T; objectId?: string }; exceptionDetails?: unknown };
const ORIGIN = 'https://meet.google.com';

export async function openTab(browser: Chromium, join: Join, signal: AbortSignal): Promise<MeetTab> {
  const { code, name, signedIn, replies } = join;
  const location = ORIGIN + '/' + code;
  const { targetId } = await browser.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank', newWindow: true });
  const { sessionId } = await browser.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
  const send = <T>(method: string, params?: Record<string, unknown>) => browser.send<T>(method, params, sessionId);
  await browser.send('Browser.setDownloadBehavior', { behavior: 'deny' });
  // A receive-only participant. Deny every capture permission even if the Bot profile had allowed it before.
  await browser.send('Browser.grantPermissions', { origin: ORIGIN, permissions: [] });
  const { frameId, errorText } = await send<{ frameId: string; errorText?: string }>('Page.navigate', { url: location + '?hl=en' });
  if (errorText) throw new Error('Meet did not load');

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
    return { read: async () => ({ state }), reply: async () => false, close: browser.close };
  }

  // Otherwise Chrome can consume the first Enter key to focus an obscured
  // window, leaving the reply in the composer when the user works elsewhere.
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const { executionContextId } = await send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId, worldName: 'orbit-meet' });
  const { result } = await send<Result<unknown>>('Runtime.callFunctionOn', {
    functionDeclaration: MEET_PAGE, executionContextId, arguments: [code, name, signedIn, replies, MAX_TEXT].map((value) => ({ value })),
  });
  if (!result.objectId) throw new Error('Meet controls are unavailable');
  const action = async <T>(functionDeclaration: string, values: string[] = []) => {
    const response = await send<Result<T>>('Runtime.callFunctionOn', {
      objectId: result.objectId, functionDeclaration, arguments: values.map((value) => ({ value })), returnByValue: true,
    });
    if (response.exceptionDetails) throw new Error('Meet controls changed');
    return response.result.value;
  };
  const press = async (key: string, code: string, keyCode: number) => {
    const event = { key, code, windowsVirtualKeyCode: keyCode };
    await send('Input.dispatchKeyEvent', { ...event, type: 'keyDown' });
    await send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
  };
  const step = async (): Promise<Screen> => {
    try {
      return await action<Screen>('function () { return this.step() }');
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
      const ready = await untilAborted(stop, action<boolean>('function (text) { return this.write(text) }', [text]));
      if (!ready || stop.aborted) return false;
      await untilAborted(stop, press('Enter', 'Enter', 13));
      // A host can turn chat off between the mention and the answer. Never retry a send.
      await delay(200, undefined, { signal: stop });
      return untilAborted(stop, action<boolean>('function () { return this.submitted() }'));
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
