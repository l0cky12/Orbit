import type { RoutineRun } from "../../core/types";

export const outcomeLabels: Readonly<Record<RoutineRun["outcome"], string>> = {
  running: "Running",
  waiting_approval: "Waiting for your approval",
  completed: "Completed",
  stopped: "Stopped",
  failed: "Failed",
};
