import { useEffect, useState } from "react";
import type { Reminder, ReminderAction } from "../../core/reminders";
import { isNative, shell, troubleOf } from "../../native/bridge";
import { isMainWindow } from "../../native/documents";
import { toast } from "../../ui/overlay-state";
import { core, currentBot, view } from "../../ui/session";
import { team } from "../multi-agent/state";

export const enabled = isNative && isMainWindow;
const refresh = new EventTarget();
export const refreshReminders = () => refresh.dispatchEvent(new Event("change"));

export async function change(botId: string, action: ReminderAction) {
  try {
    await shell.reminders(botId, action);
  } finally {
    refreshReminders();
    refresh.dispatchEvent(new Event("reschedule"));
  }
}

interface ReminderList {
  items: Reminder[];
  unavailable: boolean;
}

export function watchReminders(botId: string, show: (list: ReminderList) => void) {
  let generation = 0;
  let retry = 2_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let items: Reminder[] = [];
  const load = async (verify = false) => {
    const mine = ++generation;
    clearTimeout(timer);
    // Keep linked alerts out of view until their source is verified after returning to the app.
    const visible = verify ? items.filter(item => !item.plan.link || !item.notice) : items;
    if (visible.length !== items.length) show({ items: visible, unavailable: retry > 2_000 });
    try {
      const result = await shell.reminders(botId, { kind: "list", verify });
      if (mine !== generation) return;
      if (!result) throw new Error("Reminders are unavailable.");
      items = result.items;
      show({ items, unavailable: false });
      retry = 2_000;
      if (items.length) schedule(30_000, false);
    } catch {
      if (mine !== generation) return;
      show({ items: visible, unavailable: true });
      schedule(retry, verify);
      retry = Math.min(retry * 2, 30_000);
    }
  };
  const schedule = (delay: number, verify: boolean) => {
    timer = setTimeout(() => {
      if (!document.hidden) void load(verify);
    }, delay);
  };
  const update = () => void load();
  const open = () => { if (!document.hidden) void load(true); };
  open();
  refresh.addEventListener("change", update);
  window.addEventListener("focus", open);
  window.addEventListener("visibilitychange", open);
  return () => {
    generation++;
    refresh.removeEventListener("change", update);
    window.removeEventListener("focus", open);
    window.removeEventListener("visibilitychange", open);
    clearTimeout(timer);
  };
}

export function useReminders(botId: string) {
  const [list, setList] = useState<ReminderList>({ items: [], unavailable: false });
  useEffect(() => {
    if (!enabled || !core.snapshot().bots.some((bot) => bot.id === botId && !bot.shared)) return;
    return watchReminders(botId, setList);
  }, [botId]);
  return list;
}

export function runReminders() {
  let pending = false;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const collect = async () => {
    if (pending) { again = true; return; }
    clearTimeout(timer);
    pending = true;
    try {
      const result = await shell.claimReminders();
      if (!result) return;
      const { bots, delay } = result;
      timer = setTimeout(collect, Math.min(delay ?? Infinity, 300000));
      if (bots.length) refreshReminders();
      for (const botId of bots) {
        const bot = core.snapshot().bots.find((item) => item.id === botId);
        const inChat = team.get().open === null && currentBot()?.id === botId;
        if (!bot || bot.hidden || bot.shared || (inChat && document.hasFocus())) continue;
        if (!inChat) core.updateBot({ botId, patch: { unread: true } });
        const { notify, sound } = view.get().prefs;
        if (notify) await shell.notify({ threadId: botId, title: "Private reminder", body: "Open Skydocked to review it.", sound })
          .catch((error: unknown) => toast(troubleOf(error)));
      }
    } catch {
      timer = setTimeout(collect, 60000);
    } finally {
      pending = false;
      if (again) { again = false; void collect(); }
    }
  };
  void collect();
  window.addEventListener("focus", collect);
  refresh.addEventListener("reschedule", collect);
  window.addEventListener("online", collect);
}
