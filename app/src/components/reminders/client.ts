import { useEffect, useState } from "react";
import type { Reminder, ReminderAction } from "../../core/reminders";
import { isNative, shell, troubleOf } from "../../native/bridge";
import { isMainWindow } from "../../native/documents";
import { toast } from "../../ui/overlay-state";
import { core, currentBot, view } from "../../ui/session";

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

export function useReminders(botId: string) {
  const [items, setItems] = useState<Reminder[]>([]);
  useEffect(() => {
    if (!enabled || !core.snapshot().bots.some((bot) => bot.id === botId && !bot.shared)) return;
    let generation = 0;
    let watching = false;
    const load = (verify = false) => {
      const mine = ++generation;
      if (verify) setItems((current) => current.filter(item => !item.plan.link || !item.notice));
      void shell.reminders(botId, { kind: "list", verify }).then(
        (result) => {
          if (mine !== generation) return;
          const found = result?.items ?? [];
          watching = found.length > 0;
          setItems(found);
        },
        () => { if (mine === generation) setItems([]); },
      );
    };
    const update = () => load();
    const open = () => load(true);
    open();
    refresh.addEventListener("change", update);
    window.addEventListener("focus", open);
    const timer = setInterval(() => { if (!document.hidden && watching) load(); }, 30000);
    return () => {
      generation++;
      refresh.removeEventListener("change", update);
      window.removeEventListener("focus", open);
      clearInterval(timer);
    };
  }, [botId]);
  return items;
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
        if (!bot || bot.hidden || bot.shared || (currentBot()?.id === botId && document.hasFocus())) continue;
        if (currentBot()?.id !== botId) core.updateBot({ botId, patch: { unread: true } });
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
