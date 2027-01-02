import { activeRun } from "../../core/routines";
import type { RoutineRun } from "../../core/types";
import { shell } from "../../native/bridge";
import { rememberRun } from "../../ui/routine-results";
import { core, native } from "../../ui/session";

export type RunNow = "started" | "busy";

const isBusy = (error: unknown) => typeof error === "object" && error !== null && "kind" in error && error.kind === "busy";

function expectResult(botId: string, routineId: string, runId: string | undefined) {
  const title = core.snapshot().bots.find(({ id }) => id === botId)?.routines.find(({ id }) => id === routineId)?.title;
  if (runId && title) rememberRun({ botId, routineId, runId, title });
}

/** The run works in the background, and its result comes to the chat. A run that Skydocked knows is active refuses at once. agentd refuses too when Skydocked has not heard of it yet. */
export async function runNow(runs: readonly RoutineRun[], botId: string, routineId: string): Promise<RunNow> {
  if (activeRun(runs, routineId)) return "busy";
  if (!native) {
    core.runRoutine({ botId, routineId });
    expectResult(botId, routineId, activeRun(core.snapshot().runs, routineId)?.id);
    return "started";
  }
  try {
    const run = await shell.runRoutine(routineId);
    expectResult(botId, routineId, run.sessionId);
    return "started";
  } catch (error) {
    if (isBusy(error)) return "busy";
    throw error;
  }
}
