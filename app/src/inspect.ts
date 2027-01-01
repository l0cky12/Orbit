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
import { closeMenus, toast, type Anchor } from "./ui/overlay-state";
import { core, currentBot, detailsOpen, exposeWorldData, itemsOf, view } from "./ui/session";
import { providers, sampleProviders } from "./ui/models";
import { shortcuts } from "./ui/shortcuts";
import type { View } from "./ui/state";
import type { Overview } from "./core/providers/types";

const state: object = {};
for (const key of Object.keys(view.get())) {
  Object.defineProperty(state, key, {
    enumerable: true,
    get: () => Reflect.get(view.get(), key),
    set: (value: unknown) => view.set({ [key]: value }),
  });
}
Object.defineProperty(state, "replyTo", {
  get: () => view.get().replyTargets[view.get().selected] ?? null,
});
Object.defineProperty(state, "status", {
  enumerable: true,
  get: () => core.inspect().status,
  set: (status: MockWorld["status"]) => core.replace({ status }),
});

const data = {
  get bots() {
    return exposeWorldData(core.inspect().bots);
  },
  set bots(bots) {
    core.replace({ bots: exposeWorldData(bots) });
  },
  get conversations() {
    return exposeWorldData(core.inspect().conversations);
  },
  set conversations(conversations) {
    const empty = Object.fromEntries(core.inspect().bots.map((bot) => [bot.id, []]));
    core.replace({ conversations: exposeWorldData({ ...empty, ...conversations }) });
  },
  get library() {
    return exposeWorldData(core.inspect().library);
  },
  set library(library) {
    core.replace({ library: exposeWorldData(library) });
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
  bot: (id: string) => data.bots.find((bot) => bot.id === id),
  current: () => exposeWorldData(currentBot()),
  messages: (id = view.get().selected) => exposeWorldData(itemsOf(id)),
  statusOf: (id: string) => core.snapshot().status[id],
  detailsOpen,
  set: (patch: Partial<View>) => flushSync(() => view.set(patch)),
  render: () => flushSync(() => core.replace({ bots: data.bots.map((bot) => ({ ...bot })) })),
  get providers() {
    return providers.get();
  },
  replaceProviders(overview: Overview) {
    sampleProviders.replace(overview);
    return providers.load();
  },
  closeMenus,
  openSettings: (page?: SettingsPage, find?: string) => openSettings(page, find),
  openShortcuts: () => openShortcuts(),
  botMenu: (anchor: Anchor, bot: Bot) => openBotMenu(anchor, bot),
  messageMenu(anchor: Anchor, item: Item) {
    const bot = currentBot();
    if (bot) openMessageMenu(anchor, bot.id, item);
  },
  toast,
  actions: {
    "create-bot": () => openCreateBot(handle.createPreset),
    "open-palette": () => openPalette(),
  },
};

declare global {
  interface Window {
    Skydocked?: typeof handle;
  }
}

export const attachInspector = () => {
  window.Skydocked = handle;
};
