import { createStore } from "../lib/store";
import type { FollowUpdate, Shell } from "./bridge";
import type { RoutineOffer, SuggestionDraft, SuggestionSettings } from "./routine-offer";
import { trackRoutineReads, type RoutineRead } from "./routine-reads";

type SuggestionShell = Pick<Shell,
  "routineSuggestionSettings" | "setRoutineSuggestionSettings" | "suggestRoutine" | "dismissRoutineSuggestion" | "createSuggestedRoutine"
>;

export interface ShownOffer {
  readonly botId: string;
  readonly sessionId: string;
  readonly replyId: string;
  readonly offer: RoutineOffer;
}

interface State {
  readonly settings: SuggestionSettings | null | undefined;
  readonly settingsError: unknown;
  readonly changing: boolean;
  readonly offer: ShownOffer | null;
  readonly working: boolean;
}

const STALE = "This suggestion is no longer available. Close the editor to return to chat.";
const READ_LIFETIME = 10 * 60_000;

export const hasTime = ({ expiresAt }: RoutineOffer) => Date.parse(expiresAt) > Date.now();

export function createRoutineSuggestions(shell: SuggestionShell, chatIsVisible: () => boolean) {
  const store = createStore<State>({ settings: undefined, settingsError: null, changing: false, offer: null, working: false });
  let bot: string | null = null;
  let inChat = false;
  let reading: Promise<void> | undefined;
  let pending: { read: RoutineRead; expires: number } | undefined;
  let candidate: typeof pending;
  let lookup: RoutineRead | undefined;
  let available: ShownOffer | null = null;

  // A successful lookup uses the day's slot. Keep it for the original chat only.
  function showCurrent() {
    if (available && !hasTime(available.offer)) available = null;
    const offer = available?.botId === bot ? available : null;
    if (store.get().offer !== offer) store.set({ offer });
  }

  function expire(shown: ShownOffer) {
    if (available !== shown) return;
    available = null;
    showCurrent();
  }

  function forget(botId?: string) {
    if (botId === undefined || candidate?.read.botId === botId) candidate = undefined;
    if (botId === undefined || pending?.read.botId === botId) pending = undefined;
    if (botId === undefined || available?.botId === botId) available = null;
    showCurrent();
    if (lookup && (botId === undefined || lookup.botId === botId)) {
      lookup = undefined;
      void considerPending();
    }
  }

  function invalidate(botId?: string) {
    tracking.clear(botId);
    forget(botId);
  }

  function enabledHere(botId: string) {
    const { settings, changing } = store.get();
    return bot === botId && settings?.enabled && !changing;
  }

  async function considerPending() {
    if (!pending || pending.read.botId !== bot || reading || lookup || !inChat || !chatIsVisible()) return;
    if (!store.get().settings) return;
    const { read, expires } = pending;
    pending = undefined;
    if (Date.now() >= expires || !enabledHere(read.botId)) return;
    await check(read, expires);
  }

  async function check(read: RoutineRead, expires: number, count = false) {
    const { botId, sessionId, turnId, timezone, replyId } = read;
    candidate = undefined;
    lookup = read;
    const result = await shell.suggestRoutine({ botId, sessionId, turnId, timezone, ...(count && { count: true }) }).catch(() => null);
    if (lookup !== read) return;
    lookup = undefined;
    if (!count && result?.eligible) candidate = { read, expires };
    const offer = result?.suggestion;
    if (offer && hasTime(offer)) {
      available = { botId, sessionId, replyId, offer };
      showCurrent();
    }
    void considerPending();
    return result?.counted;
  }

  // Menus may stay open while the user changes chats or withdraws consent.
  function countAction(botId: string, replyId: string) {
    const selected = candidate;
    if (!selected || selected.read.botId !== botId || selected.read.replyId !== replyId) return;
    const current = () => candidate === selected && !reading && !lookup && inChat && chatIsVisible()
      && enabledHere(botId) && Date.now() < selected.expires;
    if (current()) return async () => current() && await check(selected.read, selected.expires, true);
  }

  const tracking = trackRoutineReads((read) => {
    pending = { read, expires: Date.now() + READ_LIFETIME };
    void considerPending();
  });

  function refresh() {
    if (reading) return reading;
    if (store.get().changing) return Promise.resolve();
    reading = shell.routineSuggestionSettings().then(
      (settings) => {
        if (store.get().changing) return;
        if (!settings?.enabled) invalidate();
        store.set({ settings, settingsError: null });
      },
      (settingsError: unknown) => {
        if (store.get().changing) return;
        // Keep only the pending reply IDs. The daemon checks consent again before offering a draft.
        available = null;
        candidate = undefined;
        lookup = undefined;
        store.set({ settings: undefined, settingsError, offer: null });
      },
    ).finally(() => {
      reading = undefined;
      void considerPending();
    });
    return reading;
  }

  async function changeSettings(enabled: boolean, resetDismissals?: boolean) {
    if (store.get().changing) return;
    invalidate();
    store.set({ changing: true, settingsError: null });
    try {
      // A GET opened before the change must not undo the PUT.
      await reading;
      const settings = await shell.setRoutineSuggestionSettings(enabled, resetDismissals);
      store.set({ settings });
      return true;
    } catch (settingsError) {
      store.set({ settingsError });
    } finally {
      store.set({ changing: false });
    }
  }

  function isCurrent(shown: ShownOffer) {
    return store.get().offer === shown && Boolean(enabledHere(shown.botId)) && hasTime(shown.offer);
  }

  async function useOffer<T>(shown: ShownOffer, action: () => Promise<T>): Promise<T> {
    if (!isCurrent(shown)) throw new Error(STALE);
    if (store.get().working) throw new Error("Skydocked is already saving this response.");
    store.set({ working: true });
    try {
      const result = await action();
      expire(shown);
      return result;
    } finally {
      store.set({ working: false });
    }
  }

  const refOf = ({ botId, sessionId, offer }: ShownOffer) => ({ botId, sessionId, offerId: offer.id });

  return {
    store,
    countAction,
    invalidate,
    refresh,
    changeSettings,
    isCurrent,
    setBot(next: string | null, visible = true) {
      const changed = bot !== next;
      const uncovered = visible && (!inChat || changed);
      inChat = visible;
      bot = next;
      if (changed && !bot) return invalidate();
      if (changed) showCurrent();
      if (uncovered && pending) void considerPending();
    },
    sent(botId: string, turnId: string) {
      if (inChat && enabledHere(botId) && chatIsVisible()) tracking.sent(botId, turnId);
    },
    refused: tracking.refused,
    update(botId: string, update: FollowUpdate) {
      if (update.kind === "cleared" || update.kind === "disconnected") forget(botId);
      tracking.update(botId, update);
    },
    expire,
    dismiss: (shown: ShownOffer) => useOffer(shown, () => shell.dismissRoutineSuggestion(refOf(shown))),
    create: (shown: ShownOffer, draft: SuggestionDraft) => useOffer(shown, () => shell.createSuggestedRoutine(refOf(shown), draft)),
  };
}

export type RoutineSuggestions = ReturnType<typeof createRoutineSuggestions>;
