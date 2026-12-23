import type { Bot, Item } from "../core/types";
import { createStore, useStore } from "../lib/store";
import { focusComposer, selectBot } from "../ui/actions";
import { menuOpen } from "../ui/overlay-state";
import { params } from "../ui/params";
import { core, currentBot, refreshSaved } from "../ui/session";
import { QUICK_LAYOUTS, shell } from "./bridge";
import { watchStatus } from "./desktop";

export const quickLayout = QUICK_LAYOUTS.find((layout) => layout === params.quick);

/** Whether the palette shows the conversation instead of the list of Bots. */
const palette = createStore<{ readonly talking: boolean }>({ talking: params.bot !== null });
export const useTalking = () => useStore(palette, ({ talking }) => talking);
export const setTalking = (talking: boolean) => palette.set({ talking });

export const listed = (bots: readonly Bot[]) => bots.filter((bot) => !bot.hidden);

export function chooseBot(botId: string) {
  selectBot(botId);
  void shell.lookingAt(botId);
  focusComposer();
}

export function stepBot(by: 1 | -1) {
  const bots = listed(core.snapshot().bots);
  const at = bots.findIndex((bot) => bot.id === currentBot()?.id);
  const next = bots.at((at + by) % bots.length);
  if (next) chooseBot(next.id);
}

export function openInOrbit() {
  const bot = currentBot();
  if (bot) void shell.openMain(bot.id);
}

/** The person's last message and everything after it, or the last item if they have not written yet. */
export function lastExchange(items: readonly Item[]): readonly Item[] {
  const asked = items.findLastIndex((item) => item.kind === "text" && item.from === "user");
  return items.slice(asked);
}

export function onQuickKeyDown(event: KeyboardEvent) {
  if (event.defaultPrevented || menuOpen()) return;
  const run = {
    Escape: () => void shell.hideQuickChat(),
    "Alt ArrowUp": () => stepBot(-1),
    "Alt ArrowDown": () => stepBot(1),
    "Ctrl o": openInOrbit,
  }[`${event.ctrlKey ? "Ctrl " : ""}${event.altKey ? "Alt " : ""}${event.key}`];
  if (!run) return;
  event.preventDefault();
  run();
}

async function onOpened(botId: string | null) {
  await refreshSaved();
  setTalking(botId !== null);
  const bot = botId ?? currentBot()?.id;
  if (bot) chooseBot(bot);
}

export async function runQuickChat(started: Promise<void>) {
  await shell.onQuickChatOpened((botId) => void onOpened(botId));
  await watchStatus();
  await started;
  const bot = currentBot();
  if (bot) chooseBot(bot.id);
}
