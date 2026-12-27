import { openSettings } from "../components/dialogs/settings";
import { runRoutineSuggestions } from "../components/routines/suggestions/scope";
import { openRoutines } from "../components/routines/Routines";
import { createStore, useStore } from "../lib/store";
import { cancelDictation, selectBot } from "../ui/actions";
import { hangUp } from "../ui/call";
import { closeDialog, toast, topDialog } from "../ui/overlay-state";
import { core, currentBot, home, mode, native, onNews, routineSuggestions, view } from "../ui/session";
import { isNative, shell, troubleOf, type Desktop, type DesktopStatus } from "./bridge";
import type { News } from "./core";
import { decisionReminders } from "./decision-reminders";
import { watchRoster } from "./roster";
import { placeOfRun } from "./routines";

export const desktop = createStore<{ readonly status: DesktopStatus | null }>({ status: null });
export const useDesktopStatus = () => useStore(desktop, ({ status }) => status);
export const useIsReachable = () => useStore(desktop, ({ status }) => !isNative || status?.agentd.state === "connected");

let asked = 0;
export async function refreshStatus() {
  const mine = ++asked;
  const status = await shell.desktopStatus();
  if (mine !== asked) return;
  desktop.set({ status });
  if (status.agentd.state === "unavailable" && view.get().voiceChat) {
    hangUp();
    toast("Call ended. Orbit lost its connection to the bot.");
  }
  native?.setAgentd(status.agentd);
}

export async function setOpenAtLogin(on: boolean) {
  await shell.setOpenAtLogin(on).catch((error: unknown) => toast(troubleOf(error)));
  await refreshStatus();
}

export async function watchStatus() {
  await shell.onDesktopChanged(() => void refreshStatus());
  await refreshStatus();
}

const READS = "orbit-quick-chat-reads";

/**
 * Each window has its own core, so Quick Chat tells the main window which Bot somebody reads there.
 * Storage sends no event for a value that it already holds, so each report is removed at once.
 */
export function reportQuickChatRead(botId: string | null) {
  localStorage.setItem(READS, botId ?? "");
  localStorage.removeItem(READS);
}

export function onQuickChatRead(run: (botId: string | null) => void) {
  window.addEventListener("storage", ({ key, newValue }) => {
    if (key === READS && newValue !== null) run(newValue || null);
  });
}

function wanted(): Desktop {
  const { bots, status } = core.snapshot();
  const { quickLayout = "palette", tray, chatShortcut } = view.get().prefs;
  return {
    layout: quickLayout,
    tray,
    shortcut: chatShortcut,
    bots: bots.filter((bot) => !bot.hidden).map(({ id, name, unread = false }) => ({
      id, name, status: status[id]?.label ?? "", waiting: native?.isWaiting(id) ?? false, unread,
    })),
  };
}

function syncDesktop() {
  let sent = "";
  const send = async () => {
    if (core.snapshot().phase !== "ready") return;
    const next = wanted();
    const text = JSON.stringify(next);
    if (text === sent) return;
    sent = text;
    await shell.syncDesktop(next).catch((error: unknown) => toast(troubleOf(error)));
  };
  /** The shell can finish two calls in either order, so each call waits for the one before it. */
  let last = Promise.resolve();
  const sync = () => {
    last = last.then(send);
  };
  core.subscribe(sync);
  view.subscribe(sync);
  sync();
}

function trackUnread() {
  const mark = (botId: string, unread: boolean) => core.updateBot({ botId, patch: { unread } });
  let readInQuickChat: string | null = null;
  /** Core counts the chosen Bot as read, also when Orbit is in the background. */
  let missed: string | null = null;
  onQuickChatRead((botId) => {
    readInQuickChat = botId;
    if (botId !== null) mark(botId, false);
  });
  onNews(({ bot, run }) => {
    if (run) return;
    if (bot.id === readInQuickChat) {
      mark(bot.id, false);
    } else if (bot.id === currentBot()?.id && !bot.unread && !document.hasFocus()) {
      missed = bot.id;
      mark(bot.id, true);
    }
  });
  window.addEventListener("focus", () => {
    readInQuickChat = null;
    if (missed !== null && missed === currentBot()?.id) mark(missed, false);
    missed = null;
  });
}

const TITLE = {
  reply: (name: string) => name,
  finished: (name: string) => `${name} finished`,
  approval: (name: string) => `${name} needs your answer`,
  failure: (name: string) => `${name} could not finish`,
};

const onScreen = ({ bot, run }: News) =>
  run ? Boolean(topDialog()?.querySelector(`[data-run="${CSS.escape(run.id)}"] [aria-expanded="true"]`)) : currentBot()?.id === bot.id;

function openThread(id: string) {
  const world = core.snapshot();
  const place = placeOfRun(world, id);
  if (!place && !world.bots.some((bot) => bot.id === id)) return toast("That conversation is no longer in Orbit");
  if (topDialog()?.classList.contains("dialog-routines")) closeDialog();
  if (place) openRoutines(place.bot.id, place.routine.id, id);
  else selectBot(id);
}

function showProviderSettings() {
  if (!topDialog()?.querySelector('[data-page="providers"][aria-current="page"]')) openSettings("providers");
}

export async function runMainWindow() {
  syncDesktop();
  const syncReminder = () => decisionReminders.setActive(!document.hidden && desktop.get().status?.agentd.state === "connected");
  desktop.subscribe(syncReminder);
  window.addEventListener("focus", () => {
    syncReminder();
    decisionReminders.refresh();
  });
  window.addEventListener("visibilitychange", syncReminder);
  window.addEventListener("online", decisionReminders.refresh);
  syncReminder();
  if (mode.kind === "local") watchRoster(desktop);
  const sync = home;
  if (sync) {
    const refresh = () => {
      if (!topDialog()) void sync.refresh();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    setInterval(() => {
      if (!document.hidden) refresh();
    }, 15_000);
    let connected: boolean | undefined;
    desktop.subscribe(() => {
      const agentd = desktop.get().status?.agentd;
      const online = agentd?.state === "connected";
      if (agentd?.state === "unavailable") sync.offline(agentd.reason);
      if (online && connected === false) refresh();
      connected = online;
    });
  }
  trackUnread();
  runRoutineSuggestions(desktop);
  native?.followRoutines();
  let failed = false;
  onNews((news) => {
    const { kind, bot, text, run } = news;
    const { notify, sound } = view.get().prefs;
    if (!notify || (document.hasFocus() && onScreen(news))) return;
    const generation = kind === "finished" && run?.routine.changeAlerts ? run.alertGeneration : undefined;
    const resultKey = run && generation ? `orbit-routine-alert-${run.routine.id}` : undefined;
    if (resultKey && generation) {
      try {
        if (localStorage.getItem(resultKey) === generation) return;
        localStorage.setItem(resultKey, generation);
      } catch {
        // The notification can still be sent when storage is unavailable.
      }
    }
    const title = TITLE[kind](run?.routine.title ?? bot.name);
    shell.notify({ threadId: run?.id ?? bot.id, title, body: text, sound }).catch((error: unknown) => {
      if (resultKey) {
        try {
          if (localStorage.getItem(resultKey) === generation) localStorage.removeItem(resultKey);
        } catch {
          // The failed send is reported below even if storage is unavailable.
        }
      }
      if (!failed) toast(`Notifications do not work here. ${troubleOf(error)}`);
      failed = true;
    });
  });
  await shell.onBotOpened(openThread);
  await shell.onProviderSettingsOpened(showProviderSettings);
  await shell.onMainHidden(() => {
    decisionReminders.setActive(false);
    routineSuggestions?.setBot(null);
    cancelDictation();
    view.set({ reading: null });
  });
  await watchStatus();
}
