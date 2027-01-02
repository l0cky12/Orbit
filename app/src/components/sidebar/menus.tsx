import type { Entry } from "../../core/arrangement";
import { exportConversation, type ExportFormat } from "../../core/export";
import type { Bot, BotPatch } from "../../core/types";
import { MAX_COPIES_MB } from "../../ui/imports";
import { saveTransfer } from "../dialogs/export-parts";
import { copyText } from "../../ui/actions";
import { canStep, moveTo, sectionNames, sectionOf, step, stepSection, UNGROUPED } from "../../ui/arrange";
import { build } from "../../ui/build";
import { openMenu, toast, type Anchor, type MenuEntry } from "../../ui/overlay-state";
import { botComputers, core, mode, preferences, view } from "../../ui/session";
import { bringBack } from "../../native/app-settings";
import { THEMES, type Theme } from "../../ui/state";
import { openUpdates } from "../dialogs/updates";
import { openAbout } from "../dialogs/about";
import { openApps } from "../dialogs/apps";
import { confirmDelete, openCreateBot } from "../dialogs/bot-dialogs";
import { HOME, openSettings } from "../dialogs/settings";
import { openShare } from "../dialogs/share";
import { openShortcuts } from "../dialogs/shortcuts";
import { askDeleteRoom, askRoomTitle, openJoinRoom, openMakeRoom, openNewRoom, openRoomBots, whoRepliesEntry } from "../multi-agent/RoomDialogs";
import { isLastBot } from "../../core/first-bot";
import type { RoomSummary } from "../multi-agent/client";
import { roomsWork, team } from "../multi-agent/state";
import { askNewSection, askSectionName, confirmDeleteSection } from "./section-dialogs";

const botEntry = ({ id }: Bot): Entry => ({ kind: "bot", id });

function sectionEntry(entry: Entry): MenuEntry {
  const askNew = () => askNewSection(entry);
  const names = sectionNames();
  if (!names.length) return { label: "Move to new section", icon: "folderPlus", run: askNew };
  const current = sectionOf(entry);
  const move = (section: string) => () => moveTo(entry, { section, before: null });
  return {
    label: "Move to section",
    icon: "folderPlus",
    sub: [
      ...names.map((name) => ({ label: name, checked: current === name, run: move(name) })),
      { label: UNGROUPED, checked: current === "", run: move("") },
      { label: "New section", icon: "plus", run: askNew },
    ],
  };
}

const stepEntries = (entry: Entry): MenuEntry[] => [
  { label: "Move up", icon: "chevronUp", disabled: !canStep(entry, -1), run: () => step(entry, -1) },
  { label: "Move down", icon: "chevronDown", disabled: !canStep(entry, 1), run: () => step(entry, 1) },
];

/** What a drop on a Bot or on a room does, for the keyboard. */
function roomEntries(bot: Bot): MenuEntry[] {
  if (!roomsWork()) return [];
  const others = core.snapshot().bots.filter(({ id, hidden }) => id !== bot.id && !hidden);
  const { rooms } = team.get();
  return [
    { label: "Create room with", icon: "people", disabled: others.length === 0, sub: others.map(({ id, name }) => ({ label: name, run: () => openMakeRoom(bot.id, id) })) },
    ...(rooms.length > 0 ? [{ label: "Add to room", icon: "plus" as const, sub: rooms.map(({ id, title }) => ({ label: title, run: () => openJoinRoom(bot.id, id) })) }] : []),
  ];
}

function download(botId: string, format: ExportFormat) {
  const file = exportConversation(core.snapshot(), botId, format, new Date(), MAX_COPIES_MB);
  if (!file) return toast("This conversation is still loading");
  saveTransfer(file);
}

export function openBotMenu(anchor: Anchor, bot: Bot) {
  const isLast = isLastBot(core.snapshot().bots, bot.id);
  const place = botComputers.get().places[bot.id];
  const loading = core.snapshot().conversations[bot.id]?.phase !== "ready";
  const update = (patch: BotPatch) => () => core.updateBot({ botId: bot.id, patch });
  openMenu(
    anchor,
    [
      { label: bot.pinned ? "Unpin" : "Pin", icon: "pin", run: update(bot.pinned ? { pinned: false } : { pinned: true, hidden: false }) },
      sectionEntry(botEntry(bot)),
      ...stepEntries(botEntry(bot)),
      ...roomEntries(bot),
      ...(place ? [{ label: `Bring back from ${place.box}`, icon: "terminal" as const, run: () => void bringBack(bot.id) }] : []),
      { label: "New window", icon: "window", run: () => toast(build.notes.newWindow) },
      "-",
      { label: "Copy conversation ID", icon: "copy", run: () => copyText(build.conversationId(bot.id), "Copied conversation ID") },
      { label: "Export as Markdown", icon: "download", disabled: loading, run: () => download(bot.id, "md") },
      { label: "Export as JSON", icon: "download", disabled: loading, run: () => download(bot.id, "json") },
      "-",
      bot.hidden
        ? { label: "Unarchive", icon: "columns", run: update({ hidden: false }) }
        : { label: "Archive", icon: "eyeOff", disabled: isLast, run: update({ hidden: true, pinned: false }) },
      { label: "Delete", icon: "trash", danger: true, disabled: isLast, run: () => confirmDelete(bot.id) },
    ],
    { width: 199 },
  );
}

const createEntries = (): MenuEntry[] => [
  ...(roomsWork() ? [{ label: "Create room", icon: "people" as const, disabled: core.snapshot().bots.length < 2, run: openNewRoom }] : []),
  { label: "Create section", icon: "folderPlus", run: () => askNewSection() },
];

/** The plus button. A Bot has one chat, so there is no new chat here. */
export const openCreateMenu = (anchor: Anchor) =>
  openMenu(anchor, [{ label: "Create Bot", icon: "person", run: () => openCreateBot() }, ...createEntries()], { side: "above", width: 199 });

/** Without a name, this is the menu of the empty space and of Ungrouped, which nobody can rename or delete. */
export function openSectionMenu(anchor: Anchor, section = "") {
  if (!section) return openMenu(anchor, createEntries(), { width: 199 });
  const names = sectionNames();
  openMenu(
    anchor,
    [
      { label: "Rename", icon: "edit", run: () => askSectionName(section) },
      { label: "Move up", icon: "chevronUp", disabled: names[0] === section, run: () => stepSection(section, -1) },
      { label: "Move down", icon: "chevronDown", disabled: names.at(-1) === section, run: () => stepSection(section, 1) },
      "-",
      { label: "Delete", icon: "trash", danger: true, run: () => confirmDeleteSection(section) },
      "-",
      { label: "Create section", icon: "folderPlus", run: () => askNewSection() },
    ],
    { width: 199 },
  );
}

export function openRoomMenu(anchor: Anchor, room: RoomSummary) {
  const entry: Entry = { kind: "room", id: room.id };
  openMenu(
    anchor,
    [
      { label: "Rename", icon: "edit", run: () => askRoomTitle(room) },
      { label: "Change Bots", icon: "people", run: () => openRoomBots(room) },
      ...whoRepliesEntry(room),
      "-",
      sectionEntry(entry),
      ...stepEntries(entry),
      "-",
      { label: "Delete", icon: "trash", danger: true, run: () => askDeleteRoom(room) },
    ],
    { width: 199 },
  );
}

const THEME_LABELS = { system: "Follow system", light: "Light", dark: "Dark" } satisfies Record<Theme, string>;

export function openAccountMenu(anchor: Anchor, updateReady = false) {
  const { theme: current } = view.get();
  const themeEntry = (theme: Theme) => ({
    label: THEME_LABELS[theme],
    checked: theme === current,
    run: () => view.set({ theme }),
  });
  openMenu(
    anchor,
    [
      { label: updateReady ? "Update ready" : "Updates", icon: "update", run: build.simulated ? () => toast("Updates arrive with the packaged app") : openUpdates },
      { label: "Invite teammates", icon: "people", run: openShare },
      "-",
      { label: "Apps", icon: "apps", run: openApps },
      { label: "Settings", icon: "gear", run: () => openSettings() },
      {
        label: "More",
        icon: "more",
        sub: [
          { label: "Keyboard shortcuts", icon: "keyboard", run: openShortcuts },
          { label: "About Skydocked", icon: "skydocked", run: openAbout },
        ],
      },
      "-",
      { label: "Theme", icon: "moon", sub: THEMES.map(themeEntry) },
      build.desktopSettings
        ? { label: mode.kind === "home" || preferences.status.get().account ? "Skydocked Home settings" : "Sign in to Skydocked Home", icon: "globe", run: () => openSettings("account", HOME) }
        : { label: "Sign out", icon: "close", run: () => toast("There is no account to sign out of. This profile is fictional.") },
    ],
    { side: "above", width: 212 },
  );
}
