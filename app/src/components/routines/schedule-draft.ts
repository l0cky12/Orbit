import type { Schedule } from "../../native/bridge";
import { localZone, parseWhen, timeOf, whenText } from "../../native/schedule";

export type Repeat = "daily" | "weekdays" | "days" | "interval" | "advanced";
export const UNIT_SECONDS = { minute: 60, hour: 3_600 } as const;
export type Unit = keyof typeof UNIT_SECONDS;

/** What the form holds. A field that the chosen repeat does not use keeps its value for when it is chosen again. */
export interface Draft {
  readonly repeat: Repeat;
  /** The value of a time input, such as "14:30". */
  readonly time: string;
  /** 0 is Sunday. */
  readonly days: readonly number[];
  readonly count: string;
  readonly unit: Unit;
  readonly text: string;
}

export type Written = { readonly when: string } | { readonly problem: string };

export function draftOf(when: string): Draft {
  const advanced: Draft = { repeat: "advanced", time: "09:00", days: [1], count: "2", unit: "hour", text: when };
  const schedule = parseWhen(when);
  if (!schedule) return advanced;
  if (schedule.kind === "interval") {
    const { everySeconds } = schedule;
    if (everySeconds % UNIT_SECONDS.minute) return advanced;
    const unit = everySeconds % UNIT_SECONDS.hour ? "minute" : "hour";
    return { ...advanced, repeat: "interval", unit, count: String(everySeconds / UNIT_SECONDS[unit]) };
  }
  const [, minute, hour, field] = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-7](?:,[0-7])*)$/.exec(schedule.expression) ?? [];
  if (!minute || !hour || !field) return advanced;
  const time = `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
  if (!timeOf(time) || schedule.timezone !== localZone()) return advanced;
  if (field === "*") return { ...advanced, repeat: "daily", time };
  if (field === "1-5") return { ...advanced, repeat: "weekdays", time };
  return { ...advanced, repeat: "days", time, days: [...new Set(field.split(",").map((day) => Number(day) % 7))].sort() };
}

export function writeDraft({ repeat, time, days, count, unit, text }: Draft): Written {
  const written = (schedule: Schedule): Written => ({ when: whenText(schedule) });
  if (repeat === "advanced") return text.trim() ? { when: text.trim() } : { problem: "Write when it should run." };
  if (repeat === "interval") {
    if (!/^0*[1-9]\d*$/.test(count)) return { problem: `Choose a whole number of ${unit}s, 1 or more.` };
    return written({ kind: "interval", everySeconds: Number(count) * UNIT_SECONDS[unit] });
  }
  const at = timeOf(time);
  if (!at) return { problem: "Choose a time." };
  if (repeat === "days" && !days.length) return { problem: "Choose at least one day." };
  const field = { daily: "*", weekdays: "1-5", days: days.toSorted().join(",") }[repeat];
  return written({ kind: "cron", expression: `${at.minute} ${at.hour} * * ${field}` });
}
