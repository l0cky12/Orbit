import { eventText } from "../core/triggers/words";
import type { Schedule, TimedSchedule } from "./bridge";

export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const SETS: Readonly<Record<string, string>> = {
  "every day": "*", daily: "*", "every evening": "*",
  weekdays: "1-5", "every weekday": "1-5",
  weekends: "0,6", "every weekend": "0,6",
};
const UNITS = [["day", 86_400], ["hour", 3_600], ["minute", 60], ["second", 1]] as const;

export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function daysOf(text: string): string | null {
  const set = SETS[text];
  if (set) return set;
  const days = text.replace(/^every /, "").split(/\s*,\s*(?:and\s+)?|\s+and\s+/).map((name) =>
    DAYS.findIndex((day) => [day, `${day}s`, day.slice(0, 3)].some((form) => form.toLowerCase() === name)));
  return days.includes(-1) ? null : [...new Set(days)].sort().join(",");
}

export function timeOf(text: string): { readonly hour: number; readonly minute: number } | null {
  const [, hours, minutes, half] = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(text) ?? [];
  if (!hours || (!minutes && !half)) return null;
  const minute = Number(minutes ?? 0);
  const typed = Number(hours);
  if (minute > 59 || typed > 23 || (half && (typed < 1 || typed > 12))) return null;
  return { hour: half ? (typed % 12) + (half === "pm" ? 12 : 0) : typed, minute };
}

function intervalOf(text: string): TimedSchedule | null {
  const [, count, unit] = /^every (?:(0*[1-9]\d*) )?(day|hour|minute|second)s?$/.exec(text) ?? [];
  const seconds = UNITS.find(([name]) => name === unit)?.[1];
  return seconds ? { kind: "interval", everySeconds: Number(count ?? 1) * seconds } : null;
}

export function parseWhen(when: string): TimedSchedule | null {
  const [, typed = "", zone] = /^(.*?)(?:\s*\(([\w+\-/]+)\))?$/.exec(when.trim().replace(/\s+/g, " ")) ?? [];
  const text = typed.toLowerCase();
  const timezone = zone ?? localZone();
  // Recognize cron syntax here and leave field validation to Croner in the preview and daemon.
  if (/^[\d*?]\S* [\d*?]\S*( \S+){3,5}$/.test(text) || /^@\w+$/.test(text)) return { kind: "cron", expression: typed, timezone };
  const [, days, time] = /^(.+?) (?:at|around) (.+)$/.exec(text) ?? [];
  if (!days || !time) return intervalOf(text);
  const weekdays = daysOf(days);
  const at = timeOf(time);
  if (!weekdays || !at) return null;
  return { kind: "cron", expression: `${at.minute} ${at.hour} * * ${weekdays}`, timezone };
}

function weekdaysText(field: string): string | null {
  if (field === "*") return "Every day";
  if (field === "1-5") return "Weekdays";
  if (field === "0,6") return "Weekends";
  if (!/^[0-7](,[0-7])*$/.test(field)) return null;
  const names = field.split(",").map((day) => `${DAYS[Number(day) % 7]}s`);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names.join();
}

function cronText(expression: string): string {
  const [, minute, hour, field] = /^(\d{1,2}) (\d{1,2}) \* \* (\S+)$/.exec(expression) ?? [];
  const days = field && weekdaysText(field);
  if (!minute || !hour || !days || Number(hour) > 23 || Number(minute) > 59) return expression;
  return `${days} at ${Number(hour) % 12 || 12}:${minute.padStart(2, "0")} ${Number(hour) < 12 ? "AM" : "PM"}`;
}

export function whenText(schedule: Schedule): string {
  if (schedule.kind === "event") return eventText(schedule);
  if (schedule.kind === "interval") {
    const { everySeconds } = schedule;
    const [unit, seconds] = UNITS.find(([, size]) => everySeconds % size === 0) ?? UNITS[3];
    const count = everySeconds / seconds;
    return count === 1 ? `Every ${unit}` : `Every ${count} ${unit}s`;
  }
  const { expression, timezone } = schedule;
  return timezone && timezone !== localZone() ? `${cronText(expression)} (${timezone})` : cronText(expression);
}
