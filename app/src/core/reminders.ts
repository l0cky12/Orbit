export type ReminderSource = { message: number } | { meeting: string; quote: string };
export type ReadSource = { service: "calendar" | "tasks"; email: string; container: string };
export type Choices = { binding: string; items: { id: string; date: string | null; title: string }[] };
export type ReminderPlan = {
  source: ReminderSource;
  kind: "remind" | "reply" | "goal" | "prepare" | "task";
  label: string;
  owner: string;
  timezone: string;
  at: number;
  taskMinute?: number;
  lead: number;
  link?: ReadSource & { binding: string; id: string };
  date?: string | null;
  onlyChanges: boolean;
  quiet?: { start: string; end: string; timezone: string };
  repeat?: number[];
};

type Revision = { id: string; version: number };
export type Reminder = Revision & {
  plan: ReminderPlan;
  due: number | null;
  snooze?: number;
  previousDate?: string | null;
  notice?: "due" | "unavailable" | "changed";
  closed?: "done" | "stopped";
  undoUntil: number;
  suggestedDays?: number[];
  proof?: string;
};
export type ReminderAction =
  | { kind: "list"; verify?: boolean }
  | { kind: "save"; plan: ReminderPlan; edit?: Revision }
  | (Revision & ({ kind: "undo" | "stop" | "delete" | "done" | "ack" | "check" | "decline" } | { kind: "later"; until: number }));

export function localDate(at: number) {
  const date = new Date(at);
  return new Date(at - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function readLocal(text: string, later: boolean) {
  const at = Date.parse(text);
  if (!Number.isFinite(at) || localDate(at) !== text) throw new Error("Choose a valid local time. The clocks may change that day.");
  if (later) {
    const shift = new Date(at + 86400000).getTimezoneOffset() - new Date(at).getTimezoneOffset();
    const second = at + shift * 60000;
    if (shift > 0 && localDate(second) === text) return second;
  }
  return at;
}

export function taskMinute(time: string) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error("Choose a valid time.");
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
}

export function taskTime(plan: ReminderPlan) {
  const minute = plan.taskMinute;
  if (minute === undefined) return localDate(plan.at).slice(11);
  return [Math.floor(minute / 60), minute % 60].map(part => String(part).padStart(2, "0")).join(":");
}
