import { setPref } from "../components/dialogs/setting-rows";
import { isMissing } from "../components/multi-agent/client";
import { defaultBot } from "../core/default-bot";
import type { Store } from "../lib/store";
import { toast } from "../ui/overlay-state";
import { botComputers, chatChange, core, saveNow, settingRequests, view, type Place } from "../ui/session";
import { ACCENTS, DENSITIES, THEMES } from "../ui/state";
import { shell, troubleOf, type DesktopStatus } from "./bridge";

const KEPT_IDS = 200;

export interface ShownSettings {
  readonly primaryBot: string | null;
  readonly pinnedBots: readonly string[];
  readonly theme: string;
  readonly accent: string;
  readonly density: string;
  readonly sendKey: string;
  readonly sound: boolean;
  readonly notifications: boolean;
}

export interface SettingChange {
  readonly id: string;
  readonly setting: string;
  readonly bot?: string;
  readonly value?: string | boolean;
}

export interface SettledChange {
  readonly id: string;
  readonly problem: string | null;
}

export function shownSettings(): ShownSettings {
  const { bots } = core.snapshot();
  const { theme, prefs } = view.get();
  return {
    primaryBot: defaultBot(bots)?.id ?? null,
    pinnedBots: bots.flatMap(({ id, pinned }) => (pinned ? id : [])),
    theme,
    accent: prefs.accent,
    density: prefs.density,
    sendKey: prefs.modifierSend ? "ctrl_enter" : "enter",
    sound: prefs.sound,
    notifications: prefs.notify,
  };
}

interface Applied {
  readonly text: string;
  readonly undo: () => void;
}

const BOT_IS_GONE = "that Bot is gone";
const UNKNOWN = "this version of the desktop app does not know the setting or the value";
const oneOf = <T extends string>(values: readonly T[], value: unknown) => values.find((each) => each === value);

/** Uses the functions that the Settings pages and the Bot menu use. A string says why nothing changed. */
function apply({ setting, bot: botId, value }: SettingChange): Applied | string {
  const { bots } = core.snapshot();
  const { theme, prefs } = view.get();
  const bot = bots.find(({ id }) => id === botId);
  switch (setting) {
    case "primary_bot": {
      if (!bot) return BOT_IS_GONE;
      const before = defaultBot(bots);
      core.setDefaultBot(bot.id);
      return { text: `${bot.name} is now your default Bot`, undo: () => {
        if (!before) return;
        core.setDefaultBot(before.id);
        core.updateBot({ botId: bot.id, patch: { pinned: bot.pinned ?? false, hidden: bot.hidden ?? false } });
      } };
    }
    case "bot_pinned": {
      if (!bot) return BOT_IS_GONE;
      if (bot.primary) return "the default Bot is always pinned";
      const { pinned = false, hidden = false } = bot;
      core.updateBot({ botId: bot.id, patch: value === true ? { pinned: true, hidden: false } : { pinned: false } });
      return { text: `${bot.name} is ${value === true ? "pinned" : "not pinned"}`, undo: () => core.updateBot({ botId: bot.id, patch: { pinned, hidden } }) };
    }
    case "bot_name": {
      if (!bot) return BOT_IS_GONE;
      if (typeof value !== "string") return UNKNOWN;
      core.updateBot({ botId: bot.id, patch: { name: value } });
      return { text: `${bot.name} is now called ${value}`, undo: () => core.updateBot({ botId: bot.id, patch: { name: bot.name } }) };
    }
    case "theme": {
      const next = oneOf(THEMES, value);
      if (!next) return UNKNOWN;
      view.set({ theme: next });
      return { text: `Theme: ${next}`, undo: () => view.set({ theme }) };
    }
    case "accent": {
      const next = oneOf(ACCENTS, value);
      if (!next) return UNKNOWN;
      setPref("accent", next);
      return { text: `Accent: ${next}`, undo: () => setPref("accent", prefs.accent) };
    }
    case "density": {
      const next = oneOf(DENSITIES, value);
      if (!next) return UNKNOWN;
      setPref("density", next);
      return { text: `Density: ${next}`, undo: () => setPref("density", prefs.density) };
    }
    case "send_key": {
      if (value !== "enter" && value !== "ctrl_enter") return UNKNOWN;
      setPref("modifierSend", value === "ctrl_enter");
      return { text: `Send message with ${value === "enter" ? "Enter" : "Ctrl Enter"}`, undo: () => setPref("modifierSend", prefs.modifierSend) };
    }
    case "sound":
    case "notifications": {
      if (typeof value !== "boolean") return UNKNOWN;
      const name = setting === "sound" ? "sound" : "notify";
      setPref(name, value);
      return { text: `${setting === "sound" ? "Notification sound" : "Desktop notifications"} ${value ? "on" : "off"}`, undo: () => setPref(name, prefs[name]) };
    }
    default:
      return UNKNOWN;
  }
}

/** The change and its id go into one write of the file, so after a crash the file has both or neither. */
function applyOnce(change: SettingChange): string | null {
  const known = view.get().appliedChanges ?? [];
  if (known.includes(change.id)) return null;
  const applied = apply(change);
  if (typeof applied === "string") return applied;
  view.set({ appliedChanges: [...known, change.id].slice(-KEPT_IDS) });
  toast(applied.text, applied.undo);
  return null;
}

/** The chat stays, and the next message runs on this computer. */
export async function bringBack(botId: string) {
  try {
    const { computers } = await shell.multiAgent<{ computers: Record<string, Place> }>({ kind: "bringBack", bot: botId });
    botComputers.set({ places: computers });
    toast(`${core.snapshot().bots.find(({ id }) => id === botId)?.name ?? "The Bot"} is back on this computer`);
  } catch (error) {
    toast(troubleOf(error));
  }
}

/** Tells agentd what the settings are, and applies the changes that Bots asked for. */
export function watchAppSettings({ get, subscribe }: Pick<Store<{ readonly status: DesktopStatus | null }>, "get" | "subscribe">) {
  let sent = "";
  let isOld = false;
  let done: SettledChange[] = [];
  const send = async () => {
    if (isOld || core.snapshot().phase !== "ready" || get().status?.agentd.state !== "connected" || chatChange.get().pending) return;
    for (;;) {
      const shown = shownSettings();
      const text = JSON.stringify({ shown, asked: settingRequests.get().revision });
      if (text === sent && !done.length) return;
      try {
        const reply = await shell.multiAgent<{ changes?: SettingChange[]; computers?: Record<string, Place> }>({ kind: "syncSettings", shown, done });
        sent = text;
        done = [];
        if (reply?.computers && JSON.stringify(reply.computers) !== JSON.stringify(botComputers.get().places)) botComputers.set({ places: reply.computers });
        if (!reply?.changes?.length) return;
        const settled = reply.changes.map((change) => ({ id: change.id, problem: applyOnce(change) }));
        // agentd delivers a change again until it hears that the file holds it.
        if (!await saveNow()) return;
        done = settled;
      } catch (error) {
        if (isMissing(error)) isOld = true;
        else console.warn(troubleOf(error));
        return;
      }
    }
  };
  let last = Promise.resolve();
  const sync = () => void (last = last.then(send));
  for (const source of [core, view, chatChange, settingRequests]) source.subscribe(sync);
  let connected = false;
  subscribe(() => {
    const now = get().status?.agentd.state === "connected";
    // Another agentd can answer after a restart, and it may know the route.
    if (now && !connected) {
      isOld = false;
      sent = "";
    }
    connected = now;
    sync();
  });
  sync();
}
