import { createStore, useStore } from "../lib/store";
import { selectBot } from "../ui/actions";
import { toast } from "../ui/overlay-state";
import { core, currentBot, native, onNews, view } from "../ui/session";
import { shell, troubleOf, type Desktop, type DesktopStatus } from "./bridge";

export const desktop = createStore<{ readonly status: DesktopStatus | null }>({ status: null });
export const useDesktopStatus = () => useStore(desktop, ({ status }) => status);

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
  approval: (name: string) => `${name} needs your answer`,
  failure: (name: string) => `${name} could not finish`,
};

export async function runMainWindow() {
  syncDesktop();
  native?.followRoutines();
  let failed = false;
  onNews(({ kind, bot, text }) => {
    const { notify, sound } = view.get().prefs;
    if (!notify || (document.hasFocus() && currentBot()?.id === bot.id)) return;
    shell.notify({ botId: bot.id, title: TITLE[kind](bot.name), body: text, sound }).catch((error: unknown) => {
      if (!failed) toast(`Notifications do not work here. ${troubleOf(error)}`);
      failed = true;
    });
  });
  await shell.onBotOpened(selectBot);
  await watchStatus();
}
