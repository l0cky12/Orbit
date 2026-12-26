import type { RoutineRun } from "../../core/types";

export const outcomeLabels: Readonly<Record<RoutineRun["outcome"], string>> = {
  running: "Running",
  waiting_approval: "Waiting for your approval",
  completed: "Completed",
  stopped: "Stopped",
  failed: "Failed",
};

export const triggerLabels: Readonly<Record<NonNullable<RoutineRun["trigger"]>, string>> = {
  schedule: "Scheduled",
  manual: "Started by hand",
  event: "Started by an event",
};
