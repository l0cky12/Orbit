import { flushSync } from "react-dom";
import { openMessageMenu } from "./components/chat/menus";
import { openCreateBot } from "./components/dialogs/bot-dialogs";
import { openPalette } from "./components/dialogs/palette";
import { openSettings, type SettingsPage } from "./components/dialogs/settings";
import { openShortcuts } from "./components/dialogs/shortcuts";
import { openBotMenu } from "./components/sidebar/menus";
import type { MockWorld } from "./core/mock";
import type { Bot, Item, Look } from "./core/types";
import { capture } from "./ui/capture";
import { closeMenus, type Anchor } from "./ui/overlay-state";
import { core, currentBot, detailsOpen, itemsOf, view } from "./ui/session";
import { shortcuts } from "./ui/shortcuts";
import type { View } from "./ui/state";

/**
 * `window.Orbit` lets the checks in tools/visual read the app and stage a scene. The app itself never uses it.
 * It writes straight into the simulated world, so it has to go behind a flag once a real agent stands behind `Core`.
 */
const state: object = {};
for (const key of Object.keys(view.get())) {
  Object.defineProperty(state, key, {
    enumerable: true,
    get: () => Reflect.get(view.get(), key),
    set: (value: unknown) => view.set({ [key]: value }),
  });
}
Object.defineProperty(state, "status", {
  enumerable: true,
  get: () => core.inspect().status,
  set: (status: MockWorld["status"]) => core.replace({ status }),
});

const data = {
  get bots() {
    return core.inspect().bots;
  },
  set bots(bots) {
    core.replace({ bots });
  },
  get conversations() {
    return core.inspect().conversations;
  },
  set conversations(conversations) {
    const empty = Object.fromEntries(data.bots.map((bot) => [bot.id, []]));
    core.replace({ conversations: { ...empty, ...conversations } });
  },
  get library() {
    return core.inspect().library;
  },
  set library(library) {
    core.replace({ library });
  },
};

const handle = {
  state,
  data,
  shortcuts,
  createPreset: {} as Partial<Look>,
  set quiet(quiet: boolean) {
    capture.set({ quiet });
  },
  set hideLanguage(hideLanguage: boolean) {
    capture.set({ hideLanguage });
  },
  bot: (id: string) => data.bots.find((bot) => bot.id === id),
  current: currentBot,
  messages: (id = view.get().selected) => itemsOf(id),
  statusOf: (id: string) => core.snapshot().status[id],
  detailsOpen,
  set: (patch: Partial<View>) => flushSync(() => view.set(patch)),
  /** Copies the Bots, because a scene may have changed one in place. */
  render: () => flushSync(() => core.replace({ bots: data.bots.map((bot) => ({ ...bot })) })),
  closeMenus,
  openSettings: (page?: SettingsPage) => openSettings(page),
  openShortcuts: () => openShortcuts(),
  botMenu: (anchor: Anchor, bot: Bot) => openBotMenu(anchor, bot),
  messageMenu(anchor: Anchor, item: Item) {
    const bot = currentBot();
    if (bot) openMessageMenu(anchor, bot.id, item);
  },
  actions: {
    "create-bot": () => openCreateBot(handle.createPreset),
    "open-palette": () => openPalette(),
  },
};

declare global {
  interface Window {
    Orbit?: typeof handle;
  }
}

export const attachInspector = () => {
  window.Orbit = handle;
};
