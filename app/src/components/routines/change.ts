import type { Routine } from "../../core/types";
import { localZone, parseWhen, whenText } from "../../native/schedule";

/** What a message after "Change routine “…”:" asks for. `ask` keeps the message in the box. */
export type RoutineChange =
  | { readonly kind: "save"; readonly routine: Routine; readonly said: string }
  | { readonly kind: "delete" }
  | { readonly kind: "review" }
  | { readonly kind: "ask"; readonly text: string };

const TITLE_LIMIT = 200;
const EXAMPLES = "Try “run it at 8:00 AM”, “pause it” or “also list the overdue tasks”.";

export const changePrefix = ({ title }: Pick<Routine, "title">) => `Change routine “${title}”: `;

const START = /^\s*change routine ["“”]/i;
const plain = (text: string) => text.replace(/[“”]/g, '"').toLowerCase();

/** The draft itself names the routine, so a change also works after a reload. `id` tells two routines with one title apart.
 *  Without one routine to change, `problem` says why. */
export function changeIn(draft: string, routines: readonly Routine[], id?: string) {
  if (!START.test(draft)) return null;
  const text = draft.trimStart();
  const named = (routine: Routine) => plain(text).startsWith(plain(changePrefix(routine).trimEnd()));
  const [routine, next] = routines.filter(named).sort((a, b) => b.title.length - a.title.length || Number(b.id === id) - Number(a.id === id));
  if (!routine) {
    const prefix = /^[^:]*["”]\s*:/.exec(text)?.[0];
    return prefix ? { want: text.slice(prefix.length).trim(), problem: "There is no routine with this name. Open Routines and choose Change." } : null;
  }
  const want = text.slice(changePrefix(routine).trimEnd().length).trim();
  if (next?.title.length === routine.title.length && routine.id !== id) {
    return { want, problem: "More than one routine has this name. Open Routines and choose Change on the one you mean." };
  }
  return { routine, want };
}

const LEAD = /^(?:please )?(?:(?:can|could) you )?(?:run|start|schedule|do|make|move|change|set)(?: (?:it|this|the (?:time|schedule)|(?:the|this) routine))?(?: (?:run|start))?(?: (?:to|for))?(?: |$)/;
const TIME = String.raw`\d{1,2}(?::\d{2})?\s*(?:am|pm)|\d{1,2}:\d{2}`;
const DAY = String.raw`(?:every|daily|hourly|weekly|monthly|weekdays?|weekends?|(?:mon|tues|wednes|thurs|fri|satur|sun)days?)\b`;
/** Words that can only be a schedule, such as "at 8", "Mondays" or "8:30 am". */
const STARTS_SCHEDULE = new RegExp(`^(?:on )?(?:${DAY}|(?:at|around) \\d|${TIME}|noon\\b|midnight\\b)`);
const NAMES_SCHEDULE = new RegExp(`\\b${DAY}|\\bat (?:\\d|noon|midnight)|${TIME}`);
const SIMPLE = /^(\d{1,2}) (\d{1,2}) \* \* (\S+)$/;

function tidy(want: string) {
  return want.toLowerCase().replace(/\s+/g, " ").replace(/\b([ap])\.m\.?/g, "$1m").replace(/[.!]+$/, "")
    .replace(/,? (?:please|instead|from now on)$/, "").trim();
}

function readSchedule(typed: string, routine: Routine): string | null {
  const current = parseWhen(routine.when);
  const zone = current?.kind === "cron" ? current.timezone : undefined;
  const [, minute, hour, days] = (current?.kind === "cron" && SIMPLE.exec(current.expression)) || [];
  const text = typed
    .replace(/\bnoon\b/, "12:00 pm").replace(/\bmidnight\b/, "12:00 am")
    .replace(/^on /, "").replace(/\bhourly\b/, "every hour").replace(/\bevery (?:morning|night)\b/, "every day");
  const keepsHalf = !/\bevery (morning|evening|night)\b/.test(typed) || hour === undefined
    || (typed.includes("morning") ? Number(hour) < 12 : Number(hour) >= 12);
  const cron = (when: string): string | null => {
    const schedule = parseWhen(when);
    if (!schedule) return null;
    return whenText(schedule.kind === "cron" && zone && !/\([^)]+\)$/.test(when) ? { ...schedule, timezone: zone } : schedule);
  };
  const [, only] = new RegExp(`^(?:at |around )?(${TIME})$`).exec(text) ?? [];
  if (only) {
    const read = parseWhen(`every day at ${only}`);
    const [, toMinute, toHour] = (read?.kind === "cron" && SIMPLE.exec(read.expression)) || [];
    if (!toMinute || !toHour) return null;
    return whenText({ kind: "cron", expression: `${toMinute} ${toHour} * * ${days ?? "*"}`, timezone: zone ?? localZone() });
  }
  // The time of the routine stays when the message names only days.
  const someDays = parseWhen(`${text} at 9:00 am`);
  if (someDays) {
    if (minute !== undefined && keepsHalf) return cron(`${text} at ${hour}:${minute.padStart(2, "0")}`);
    return null;
  }
  const [, first, rest] = new RegExp(`^(?:at |around )?(${TIME}),? (?:on )?(.+)$`).exec(text) ?? [];
  const [, before, last] = new RegExp(`^(.+?),? (?:at |around )?(${TIME})$`).exec(text) ?? [];
  return cron(text) ?? (first && rest ? cron(`${rest} at ${first}`) : null) ?? (before && last ? cron(`${before} at ${last}`) : null);
}

const between = (when: string) => when.charAt(0).toLowerCase() + when.slice(1);

export function readChange(routine: Routine, want: string, home = false): RoutineChange {
  const ask = (text: string): RoutineChange => ({ kind: "ask", text });
  if (!want) return ask(`Say what to change. ${EXAMPLES}`);
  const text = tidy(want);
  const it = "(?: (?:it|this|(?:the|this) routine))?";
  const save = (changed: Partial<Routine>, said: string): RoutineChange => ({ kind: "save", routine: { ...routine, ...changed }, said });

  if (new RegExp(`^(?:please )?(?:delete|remove)${it}$`).test(text)) return { kind: "delete" };

  const off = new RegExp(`^(?:please )?(?:pause|stop|disable|turn off|switch off|turn (?:it|this) off)${it}$`).test(text);
  const on = new RegExp(`^(?:please )?(?:resume|unpause|enable|turn on|switch on|turn (?:it|this) on)${it}$`).test(text);
  if ((off || on) && home && routine.event) return ask("Its event trigger stays on the original computer, so it can't be paused or resumed here.");
  if (off) return routine.on ? save({ on: false }, `I paused “${routine.title}”. Turn it back on in Routines.`) : ask("This routine is already paused.");
  if (on) {
    if (routine.on) return ask("This routine is already on.");
    // A reviewed read can only start again after the user looks at its access.
    if (routine.restrictedRead) return { kind: "review" };
    return save({ on: true }, `“${routine.title}” is on again. It runs ${between(routine.when)}.`);
  }

  const [, name] = /^(?:please )?(?:rename(?: it| this)?(?: to)?|call it|name it|change (?:the|its) (?:name|title) to)\s+(.+)$/is.exec(want) ?? [];
  if (name) {
    const title = name.trim().replace(/^["“'‘](.*)["”'’]\.?$/s, "$1").replace(/\s+/g, " ").trim();
    if (!title) return ask("Type the new name.");
    if (title.length > TITLE_LIMIT) return ask(`A name can have up to ${TITLE_LIMIT} characters.`);
    if (title === routine.title) return ask("The routine already has this name.");
    // Without instructions of its own, the title is what the routine does.
    return save({ title, prompt: routine.prompt ?? routine.title }, `“${routine.title}” is now called “${title}”.`);
  }

  const lead = LEAD.exec(text);
  const body = lead ? text.slice(lead[0].length) : text.replace(/^please /, "");
  const isSchedule = /^(?:change|set|move) the (?:time|schedule)\b/.test(text)
    || (/^(?:run|start|schedule|move)\b/.test(text) && NAMES_SCHEDULE.test(text))
    || (STARTS_SCHEDULE.test(body) && body.split(" ").length <= 6);
  const when = readSchedule(body, routine);
  if (when || isSchedule) {
    if (routine.event) return ask("This routine starts on an event. Open it in Routines and choose Edit to change when it runs.");
    if (!when) return ask("I can't read that as a schedule. Try “weekdays at 8:00 AM”, “Mondays at 14:30” or “every 2 hours”.");
    const current = parseWhen(routine.when);
    if (current && when === whenText(current)) return ask(`It already runs ${between(routine.when)}.`);
    return save({ when }, routine.on
      ? `“${routine.title}” now runs ${between(when)}.`
      : `“${routine.title}” will run ${between(when)} when you turn it on.`);
  }

  if (routine.restrictedRead) return ask("The instructions of this routine were reviewed and can't change here. You can change its name or schedule, or pause it.");
  return save({ prompt: `${routine.prompt ?? routine.title}\n${want}` }, `I added that to the instructions of “${routine.title}”. Its schedule stays the same.`);
}
