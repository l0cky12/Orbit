import { openApps } from "../components/dialogs/apps";
import { openCreateBot } from "../components/dialogs/bot-dialogs";
import { openPalette } from "../components/dialogs/palette";
import { openSettings } from "../components/dialogs/settings";
import { openShortcuts } from "../components/dialogs/shortcuts";
import {
  cancelDictation, closeFind, closePanes, finishDictation, focusComposer, openFind, selectBot, startDictation, toggleCompact, toggleDetails,
} from "./actions";
import { closeMenus, menuOpen, topDialog } from "./overlay-state";
import { core, currentBot, view } from "./session";
import { shortcuts, type CommandId } from "./shortcuts";

/** The Bots in the order the sidebar shows them, which differs from the stored order when some are pinned or grouped. */
const listedBots = () => [...document.querySelectorAll<HTMLElement>("#sidebar [data-bot]")].flatMap((row) => row.dataset.bot ?? []);

function step(by: 1 | -1) {
  const ids = listedBots();
  const next = ids.at((ids.indexOf(currentBot()?.id ?? "") + by) % ids.length);
  if (next) selectBot(next);
}

const commands: Record<CommandId, () => void> = {
  palette: () => openPalette(),
  create: () => openCreateBot(),
  compact: toggleCompact,
  settings: () => openSettings(),
  shortcuts: () => openShortcuts(),
  focus: focusComposer,
  find: () => openFind(),
  unread() {
    const bot = currentBot();
    if (bot) core.updateBot({ botId: bot.id, patch: { unread: !bot.unread } });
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

/** Escape closes the innermost thing that is open. */
function dismiss() {
  const { find, recording, replyTo, drawer } = view.get();
  if (find) closeFind();
  else if (recording) cancelDictation();
  else if (replyTo) view.set({ replyTo: null });
  else if (drawer) closePanes();
}

export function onKeyDown(event: KeyboardEvent) {
  if (event.defaultPrevented || topDialog()) return;
  if (event.key === "Escape" && !menuOpen()) return dismiss();
  /* Alphabetical, like the keys of `combos`. */
  const held = [event.altKey && "Alt", event.ctrlKey && "Ctrl", event.shiftKey && "Shift"].filter(Boolean).join(" ");
  if (!held) return;
  const command = combos.get(`${held}|${event.key.toLowerCase()}`);
  const listed = held === "Ctrl" && /^[1-9]$/.test(event.key) ? listedBots()[Number(event.key) - 1] : undefined;
  if (!command && !listed) return;
  event.preventDefault();
  closeMenus();
  if (command) commands[command]();
  else if (listed) selectBot(listed);
}
