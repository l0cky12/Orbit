import { historyOf, isActive, summaryOf } from "../../core/routines";
import { clock, timeLabel } from "../../core/text";
import type { Item, Routine, RoutineRun } from "../../core/types";
import { outcomeLabels } from "../routines/outcome-labels";
import { previewOf } from "../routines/schedule-preview";

/** agentd says when a routine runs next. The browser preview works it out. */
export function nextRun({ on, event, nextRunAt, when }: Routine, now = new Date()): Date | null {
  if (!on || event) return null;
  if (nextRunAt) return new Date(nextRunAt);
  const preview = previewOf(when, now);
  return "runs" in preview ? preview.runs[0] ?? null : null;
}

export function dayAndTime(date: Date, now = new Date()) {
  const days = Math.round((new Date(date).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
  const day = days === 0 ? "Today" : days === 1 ? "Tomorrow"
    : days > 1 && days < 7 ? date.toLocaleDateString("en-US", { weekday: "long" })
    : date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `${day}, ${clock(date.getTime())}`;
}

export const nextText = (routine: Routine, elsewhere: boolean) => {
  if (elsewhere) return "Paused · Event trigger";
  if (!routine.on) return "Paused";
  if (routine.event) return "On the next matching event";
  const next = nextRun(routine);
  return next ? dayAndTime(next) : "On schedule";
};

export const lastRun = (runs: readonly RoutineRun[], routineId: string) => historyOf(runs, routineId)[0];

export function lastText(run: RoutineRun | undefined, items: readonly Item[]) {
  if (!run) return "Not yet";
  if (isActive(run)) return outcomeLabels[run.outcome];
  const when = timeLabel({ label: clock(run.startedAt), at: run.startedAt });
  return `${when}. ${run.outcome === "completed" ? "" : `${outcomeLabels[run.outcome]}: `}${summaryOf(run, items)}`;
}
