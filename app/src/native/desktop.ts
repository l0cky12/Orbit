import { openSettings } from "../components/dialogs/settings";
import { openRoutines } from "../components/routines/Routines";
import { createStore, useStore } from "../lib/store";
import { selectBot } from "../ui/actions";
import { closeDialog, toast, topDialog } from "../ui/overlay-state";
import { core, currentBot, native, onNews, view } from "../ui/session";
import { isNative, shell, troubleOf, type Desktop, type DesktopStatus } from "./bridge";
import type { News } from "./core";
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

function wanted(): Desktop {
  const { bots, status } = core.snapshot();
  const { quickLayout = "palette", tray, chatShortcut } = view.get().prefs;
  return {
    layout: quickLayout,
    tray,
    shortcut: chatShortcut,
    bots: bots.filter((bot) => !bot.hidden).map(({ id, name }) => ({
      id, name, status: status[id]?.label ?? "", waiting: native?.isWaiting(id) ?? false,
    })),
  };
}

function syncDesktop() {
  let sent = "";
  const sync = () => {
    if (core.snapshot().phase !== "ready") return;
    const next = wanted();
    const text = JSON.stringify(next);
    if (text === sent) return;
    sent = text;
    shell.syncDesktop(next).catch((error: unknown) => toast(troubleOf(error)));
  };
  core.subscribe(sync);
  view.subscribe(sync);
  sync();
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

function markMissedReplies() {
  let missed = "";
  onNews(({ bot, run }) => {
    if (run || bot.unread || document.hasFocus() || currentBot()?.id !== bot.id) return;
    missed = bot.id;
    core.updateBot({ botId: bot.id, patch: { unread: true } });
  });
  window.addEventListener("focus", () => {
    if (missed && currentBot()?.id === missed) core.updateBot({ botId: missed, patch: { unread: false } });
    missed = "";
  });
}

function showProviderSettings() {
  if (!topDialog()?.querySelector('[data-page="providers"][aria-current="page"]')) openSettings("providers");
}

export async function runMainWindow() {
  syncDesktop();
  native?.followRoutines();
  markMissedReplies();
  let failed = false;
  onNews((news) => {
    const { kind, bot, text, run } = news;
    const { notify, sound } = view.get().prefs;
    if (!notify || (document.hasFocus() && onScreen(news))) return;
    const title = TITLE[kind](run?.routine.title ?? bot.name);
    shell.notify({ threadId: run?.id ?? bot.id, title, body: text, sound }).catch((error: unknown) => {
      if (!failed) toast(`Notifications do not work here. ${troubleOf(error)}`);
      failed = true;
    });
  });
  await shell.onBotOpened(openThread);
  await shell.onProviderSettingsOpened(showProviderSettings);
  await watchStatus();
}
