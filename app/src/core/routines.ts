import type { Script } from "./script";
import type { Item, Routine, RoutineRun } from "./types";

export const isActive = ({ outcome }: RoutineRun): boolean => outcome === "running" || outcome === "waiting_approval";

export const isWaiting = (items: readonly Item[]): boolean =>
  items.some((item) => item.kind === "approval" && item.state === "open");

export const runsOf = (runs: readonly RoutineRun[], routineId: string): readonly RoutineRun[] =>
  runs.filter((run) => run.routineId === routineId);

export const activeRun = (runs: readonly RoutineRun[], routineId: string): RoutineRun | undefined =>
  runsOf(runs, routineId).find(isActive);

/** What a run looks like in the simulation: some work, then one step that needs a decision. */
export const runScript = ({ title }: Routine): Script => async (turn) => {
  await turn.think(700);
  await turn.work({ title: "Gathering what's new", app: "globe", steps: ["Open the sources", "Pick out what changed"], took: "2s" });
  turn.push({
    kind: "approval", app: "Files", icon: "page", state: "open", title: `Save the notes from "${title}"?`,
    body: "This run wants to write one file. It waits here until you decide.", detail: "notes/today.md", rule: "Write files",
  });
};
