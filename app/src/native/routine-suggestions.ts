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
  let latest = 0;
  let reading: Promise<void> | undefined;
  let pending: { read: RoutineRead; expires: number } | undefined;

  function invalidate() {
    ++latest;
    pending = undefined;
    tracking.clear();
    if (store.get().offer) store.set({ offer: null });
  }

  function enabledHere(botId: string) {
    const { settings, changing } = store.get();
    return bot === botId && settings?.enabled && !changing;
  }

  async function considerPending() {
    if (!pending || reading || !inChat || !chatIsVisible()) return;
    const { botId, sessionId, turnId, timezone, replyId } = pending.read;
    const { expires } = pending;
    pending = undefined;
    if (Date.now() >= expires || !enabledHere(botId)) return;
    const mine = ++latest;
    const offer = await shell.suggestRoutine({ botId, sessionId, turnId, timezone }).catch(() => null);
    if (mine !== latest || !offer || !hasTime(offer) || !enabledHere(botId)) return;
    if (store.get().offer?.offer.id !== offer.id) store.set({ offer: { botId, sessionId, replyId, offer } });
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
        invalidate();
        store.set({ settings: undefined, settingsError });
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
    if (store.get().working) throw new Error("Orbit is already saving this response.");
    ++latest;
    store.set({ working: true });
    try {
      const result = await action();
      if (store.get().offer === shown) invalidate();
      return result;
    } finally {
      store.set({ working: false });
    }
  }

  const refOf = ({ botId, sessionId, offer }: ShownOffer) => ({ botId, sessionId, offerId: offer.id });

  return {
    store,
    invalidate,
    refresh,
    changeSettings,
    isCurrent,
    setBot(next: string | null, visible = true) {
      const uncovered = visible && !inChat;
      inChat = visible;
      if (bot !== next) {
        bot = next;
        invalidate();
      } else if (uncovered && pending) void considerPending();
    },
    sent(botId: string, turnId: string) {
      if (inChat && enabledHere(botId) && chatIsVisible()) tracking.sent(botId, turnId);
    },
    refused: tracking.refused,
    update(botId: string, update: FollowUpdate) {
      if (bot === botId && (update.kind === "cleared" || update.kind === "disconnected")) {
        ++latest;
        pending = undefined;
        if (store.get().offer) store.set({ offer: null });
      }
      tracking.update(botId, update);
    },
    expire(shown: ShownOffer) {
      if (store.get().offer === shown) invalidate();
    },
    dismiss: (shown: ShownOffer) => useOffer(shown, () => shell.dismissRoutineSuggestion(refOf(shown))),
    create: (shown: ShownOffer, draft: SuggestionDraft) => useOffer(shown, () => shell.createSuggestedRoutine(refOf(shown), draft)),
  };
}

export type RoutineSuggestions = ReturnType<typeof createRoutineSuggestions>;
