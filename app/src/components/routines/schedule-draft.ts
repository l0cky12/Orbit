import { CronPattern } from "croner";
import type { TimedSchedule } from "../../native/bridge";
import { DAYS, localZone, parseWhen, timeOf, whenText } from "../../native/schedule";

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

const DAY_NAMES = DAYS.map((day) => day.slice(0, 3).toLowerCase());

/** Two texts can ask for one schedule, such as "Every 2 hours" and "Every 120 minutes". */
export function isSameWhen(one: string, other: string): boolean {
  const [first, second] = [parseWhen(one), parseWhen(other)];
  return one === other || Boolean(first && second && whenText(first) === whenText(second));
}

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
  const expression = schedule.expression.replace(/[a-z]{3}/gi, (name) => String(DAY_NAMES.indexOf(name.toLowerCase())));
  const [, minute, hour, field] = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-7](?:-[0-7])?(?:,[0-7](?:-[0-7])?)*)$/.exec(expression) ?? [];
  if (!minute || !hour || !field) return advanced;
  const time = `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
  if (!timeOf(time) || schedule.timezone !== localZone()) return advanced;
  if (field === "*") return { ...advanced, repeat: "daily", time };
  if (field === "1-5") return { ...advanced, repeat: "weekdays", time };
  // Croner distinguishes SUN at the end of a range (FRI-SUN) from a literal 0.
  try {
    const { dayOfWeek } = new CronPattern(schedule.expression);
    const days = dayOfWeek.flatMap((selected, day) => selected ? [day] : []);
    return { ...advanced, repeat: "days", time, days };
  } catch {
    // Keep invalid ranges intact so Advanced can show the scheduler's error.
    return advanced;
  }
}

/** Advanced starts with the schedule that was chosen, but keeps a text that no other choice can write. */
export function chooseRepeat(draft: Draft, repeat: Repeat): Draft {
  const written = writeDraft(draft);
  const replaces = repeat === "advanced" && "when" in written && (!draft.text.trim() || draftOf(draft.text).repeat !== "advanced");
  return { ...draft, repeat, ...(replaces && { text: written.when }) };
}

export function writeDraft({ repeat, time, days, count, unit, text }: Draft): Written {
  const written = (schedule: TimedSchedule): Written => ({ when: whenText(schedule) });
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
