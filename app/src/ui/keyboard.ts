import { team } from "../components/multi-agent/state";
import { openNewRoom } from "../components/multi-agent/RoomDialogs";
import { windowKey } from "../native/window-keys";
import { cycleBots } from "./cycle";
import { closePage, pageIsOpen } from "../components/pages/state";
import { openApps } from "../components/dialogs/apps";
import { openCreateBot } from "../components/dialogs/bot-dialogs";
import { openPalette } from "../components/dialogs/palette";
import { openSettings } from "../components/dialogs/settings";
import { openShortcuts } from "../components/dialogs/shortcuts";
import {
  cancelDictation, closeFind, closePanes, finishDictation, focusComposer, openFind, revisit, selectBot, startDictation, toggleDetails, toggleMute, toggleSidebar,
} from "./actions";
import { cancelDesktopMode, desktopChat, stopDesktop } from "./desktop-chat";
import { moveInList, stepRegion } from "./focus";
import { closeMenus, menuOpen, toast, topDialog } from "./overlay-state";
import { core, currentBot, home, patchReply, view } from "./session";
import { shortcuts, type CommandId } from "./shortcuts";

const listedBots = () => [...document.querySelectorAll<HTMLElement>("#sidebar [data-bot]")].flatMap((row) => row.dataset.bot ?? []);

function step(by: 1 | -1) {
  const ids = listedBots();
  const next = ids.at((ids.indexOf(currentBot()?.id ?? "") + by) % ids.length);
  if (next) selectBot(next);
}

const commands: Record<CommandId, () => void> = {
  palette: () => openPalette(),
  create: () => openCreateBot(),
  room() {
    if (!team.get().supported) return toast("Rooms need a connected Skydocked desktop");
    if (core.snapshot().bots.length < 2) return toast("A room needs two Bots");
    openNewRoom();
  },
  send() {
    const form = document.getElementById("composer");
    if (form instanceof HTMLFormElement && form.dataset.mode === "idle") form.requestSubmit();
  },
  back: () => revisit(-1),
  forward: () => revisit(1),
  cycle: () => cycleBots(listedBots(), 1),
  reverse: () => cycleBots(listedBots(), -1),
  sidebar: toggleSidebar,
  settings: () => openSettings(),
  shortcuts: () => openShortcuts(),
  focus: focusComposer,
  find: () => openFind(),
  unread() {
    const bot = currentBot();
    if (!bot || team.get().open) return;
    const unread = !bot.unread;
    core.updateBot({ botId: bot.id, patch: { unread } });
    toast(unread ? "Marked as unread" : "Marked as read");
  },
  dictate: () => (view.get().recording ? finishDictation() : startDictation()),
  previous: () => step(-1),
  next: () => step(1),
  details: toggleDetails,
  apps: () => openApps(),
};

const ARROWS: Readonly<Record<string, string>> = { "↑": "ArrowUp", "↓": "ArrowDown" };

const combos = new Map<string, CommandId>();
for (const [keys, command] of shortcuts.flatMap(({ rows }) => rows.flatMap(({ binds }) => binds))) {
  const held = keys.split(" ");
  const key = held.pop() ?? "";
  if (command) combos.set(`${held.sort().join(" ")}|${(ARROWS[key] ?? key).toLowerCase()}`, command);
}

const isEditable = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || target.matches("input, textarea, select"));

function dismiss() {
  const { find, recording, replyTargets, selected, drawer } = view.get();
  const { armed, request } = desktopChat.get();
  if (find) closeFind();
  else if (recording) cancelDictation();
  else if (request) stopDesktop();
  else if (armed) cancelDesktopMode(armed);
  else if (!team.get().open && replyTargets[selected]) view.set(patchReply(selected));
  else if (pageIsOpen()) closePage();
  else if (drawer) closePanes();
}

/** Runs before every menu, dialog and field, because Escape has to stop Computer Use wherever the focus is. */
export function stopOnEscape(event: KeyboardEvent) {
  const phase = desktopChat.get().request?.phase;
  if (event.key !== "Escape" || event.isComposing || !phase || phase === "driver") return;
  event.preventDefault();
  event.stopPropagation();
  stopDesktop();
}

export function onKeyDown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || core.snapshot().phase !== "ready") return;
  if (windowKey(event)) return event.preventDefault();
  if (moveInList(event)) return event.preventDefault();
  // The bar of a call stays in reach above a dialog, and so does its key.
  if (view.get().voiceChat && event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === "d") {
    event.preventDefault();
    if (!event.repeat) toggleMute();
    return;
  }
  if (topDialog()) return;
  if (stepRegion(event)) return event.preventDefault();
  if (event.key === "Escape") return menuOpen() ? closeMenus({ restoreFocus: true }) : dismiss();
  const held = [event.altKey && "Alt", event.metaKey && "Cmd", event.ctrlKey && "Ctrl", event.shiftKey && "Shift"].filter(Boolean).join(" ");
  /* A typed character such as "?" needs Shift on some layouts and not on others, and a field that has the focus takes it as text. */
  const typed = event.key.length === 1 && !event.altKey && !event.ctrlKey && !event.metaKey;
  if (typed && (isEditable(event.target) || menuOpen())) return;
  const command = combos.get(`${typed ? "" : held}|${event.key.toLowerCase()}`);
  const listed = held === "Ctrl" && /^[1-9]$/.test(event.key) ? listedBots()[Number(event.key) - 1] : undefined;
  if (!command && !listed) return;
  if (event.repeat && command && !["previous", "next", "cycle", "reverse", "back", "forward"].includes(command)) return event.preventDefault();
  if (command === "send" && (menuOpen() || isEditable(event.target) || pageIsOpen())) return;
  event.preventDefault();
  closeMenus();
  if (home && !home.loaded() && command !== "settings") return;
  if (command) commands[command]();
  else if (listed) selectBot(listed);
}
