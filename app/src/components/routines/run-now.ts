import { activeRun } from "../../core/routines";
import type { RoutineRun } from "../../core/types";
import { shell } from "../../native/bridge";
import { core, native } from "../../ui/session";

export type RunNow = "started" | "busy";

const isBusy = (error: unknown) => typeof error === "object" && error !== null && "kind" in error && error.kind === "busy";

/** A run that Skydocked knows is active refuses at once. agentd refuses too when Skydocked has not heard of it yet. */
export async function runNow(runs: readonly RoutineRun[], botId: string, routineId: string): Promise<RunNow> {
  if (activeRun(runs, routineId)) return "busy";
  if (!native) {
    core.runRoutine({ botId, routineId });
    return "started";
  }
  try {
    await shell.runRoutine(routineId);
    return "started";
  } catch (error) {
    if (isBusy(error)) return "busy";
    throw error;
  }
}
