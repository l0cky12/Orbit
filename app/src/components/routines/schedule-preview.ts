import { Cron } from "croner";
import type { TimedSchedule } from "../../native/bridge";
import { localZone, parseWhen, whenText } from "../../native/schedule";

const RUNS = 5;
/** agentd refuses an interval outside these limits. */
const SHORTEST_SECONDS = 60;
const LONGEST_SECONDS = 31_536_000;

export type Preview =
  | { readonly schedule: TimedSchedule; readonly summary: string; readonly runs: readonly Date[] }
  | { readonly problem: string };

function summaryOf(schedule: TimedSchedule): string {
  const text = whenText(schedule);
  if (text.startsWith("Every ")) return `Runs e${text.slice(1)}`;
  if (/^Week(day|end)s /.test(text)) return `Runs on w${text.slice(1)}`;
  return /^[A-Z]/.test(text) ? `Runs on ${text}` : `Runs on the cron schedule ${text}`;
}

function knowsZone(timeZone: string): boolean {
  try {
    return Boolean(Intl.DateTimeFormat("en-US", { timeZone }));
  } catch {
    return false;
  }
}

/** agentd plans cron schedules with the same version of croner, so both agree on the days when the clocks change. */
export function previewOf(when: string, now = new Date()): Preview {
  const schedule = parseWhen(when);
  if (!schedule) return { problem: "Skydocked can't read this. Write it like \"Mondays and Fridays at 14:30\", \"Every 2 hours\" or \"0 9 1 * *\"." };
  return previewSchedule(schedule, now);
}

export function previewSchedule(schedule: TimedSchedule, now = new Date()): Preview {
  if (schedule.kind === "interval") {
    const { everySeconds } = schedule;
    if (everySeconds < SHORTEST_SECONDS) return { problem: "The shortest interval is 1 minute." };
    if (everySeconds > LONGEST_SECONDS) return { problem: "The longest interval is 365 days." };
    const runs = Array.from({ length: RUNS }, (_, index) => new Date(now.getTime() + (index + 1) * everySeconds * 1000));
    return { schedule, summary: summaryOf(schedule), runs };
  }
  const { expression, timezone = localZone() } = schedule;
  if (!knowsZone(timezone)) return { problem: `Skydocked doesn't know the time zone ${timezone}.` };
  const check = Cron.validate(expression, { timezone });
  if (!check.valid) return { problem: `This cron schedule doesn't work. ${check.message.replace(/^\w+: /, "")}` };
  const runs = new Cron(expression, { paused: true, timezone }).nextRuns(RUNS, now);
  return runs.length ? { schedule, summary: summaryOf(schedule), runs } : { problem: "This schedule never runs." };
}
