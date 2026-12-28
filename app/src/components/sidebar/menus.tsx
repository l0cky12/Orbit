import { exportConversation, type ExportFormat } from "../../core/export";
import type { Bot, BotPatch } from "../../core/types";
import { copyText } from "../../ui/actions";
import { build } from "../../ui/build";
import { openMenu, toast, type Anchor, type MenuEntry } from "../../ui/overlay-state";
import { core, mode, view } from "../../ui/session";
import { THEMES, type Theme } from "../../ui/state";
import { openAbout } from "../dialogs/about";
import { askNewSection, confirmDelete } from "../dialogs/bot-dialogs";
import { openSettings } from "../dialogs/settings";
import { openShare } from "../dialogs/share";
import { openShortcuts } from "../dialogs/shortcuts";

function sectionEntry(bot: Bot): MenuEntry {
  const disabled = bot.primary === true;
  const askNew = () => askNewSection(bot.id);
  const names = [...new Set(core.snapshot().bots.flatMap(({ section }) => section || []))];
  if (!names.length) return { label: "Move to new section", icon: "folderPlus", disabled, run: askNew };
  const move = (section: string) => () => core.moveBot({ botId: bot.id, section });
  return {
    label: "Move to section",
    icon: "folderPlus",
    disabled,
    sub: [
      ...names.map((name) => ({ label: name, checked: bot.section === name, run: move(name) })),
      ...(bot.section ? [{ label: "No section", run: move("") }] : []),
      { label: "New section", icon: "plus", run: askNew },
    ],
  };
}

function download(botId: string, format: ExportFormat) {
  const file = exportConversation(core.snapshot(), botId, format);
  if (!file) return toast("This conversation is still loading");
  const url = URL.createObjectURL(new Blob([file.text], { type: file.type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  toast(`Downloading ${file.name}`);
}

export function openBotMenu(anchor: Anchor, bot: Bot) {
  const primary = bot.primary === true;
  const loading = core.snapshot().conversations[bot.id]?.phase !== "ready";
  const update = (patch: BotPatch) => () => core.updateBot({ botId: bot.id, patch });
  openMenu(
    anchor,
    [
      { label: bot.pinned ? "Unpin" : "Pin", icon: "pin", disabled: primary, run: update(bot.pinned ? { pinned: false } : { pinned: true, hidden: false }) },
      sectionEntry(bot),
      { label: bot.unread ? "Mark as read" : "Mark as unread", icon: "bell", run: update({ unread: !bot.unread }) },
      { label: "New window", icon: "window", run: () => toast(build.notes.newWindow) },
      "-",
      { label: "Copy conversation ID", icon: "copy", run: () => copyText(build.conversationId(bot.id), "Copied conversation ID") },
      { label: "Export as Markdown", icon: "download", disabled: loading, run: () => download(bot.id, "md") },
      { label: "Export as JSON", icon: "download", disabled: loading, run: () => download(bot.id, "json") },
      "-",
      bot.hidden
        ? { label: "Unarchive", icon: "columns", run: update({ hidden: false }) }
        : { label: "Archive", icon: "eyeOff", disabled: primary, run: update({ hidden: true, pinned: false }) },
      { label: "Delete", icon: "trash", danger: true, disabled: primary, run: () => confirmDelete(bot.id) },
    ],
    { width: 199 },
  );
}

const THEME_LABELS = { system: "Follow system", light: "Light", dark: "Dark" } satisfies Record<Theme, string>;

export function openAccountMenu(anchor: Anchor) {
  const { theme: current } = view.get();
  const themeEntry = (theme: Theme) => ({
    label: THEME_LABELS[theme],
    checked: theme === current,
    run: () => view.set({ theme }),
  });
  openMenu(
    anchor,
    [
      { label: "Invite teammates", icon: "people", run: openShare },
      "-",
      { label: "Settings", icon: "gear", run: () => openSettings() },
      {
        label: "More",
        icon: "more",
        sub: [
          { label: "Keyboard shortcuts", icon: "keyboard", run: openShortcuts },
          { label: "About Skydocked", icon: "star", run: openAbout },
        ],
      },
      "-",
      { label: "Theme", icon: "moon", sub: THEMES.map(themeEntry) },
      build.desktopSettings
        ? { label: mode.kind === "home" ? "Skydocked Home settings" : "Sign in to Skydocked Home", icon: "globe", run: () => openSettings("home") }
        : { label: "Sign out", icon: "close", run: () => toast("There is no account to sign out of. This profile is fictional.") },
    ],
    { side: "above", width: 212 },
  );
}
