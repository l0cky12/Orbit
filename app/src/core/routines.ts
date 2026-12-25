import type { Script } from "./script";
import { firstLine } from "./text";
import type { Item, Routine, RoutineRun } from "./types";

export const isActive = ({ outcome }: RoutineRun): boolean => outcome === "running" || outcome === "waiting_approval";

export const isWaiting = (items: readonly Item[]): boolean =>
  items.some((item) => item.kind === "approval" && item.state === "open");

export const runsOf = (runs: readonly RoutineRun[], routineId: string): readonly RoutineRun[] =>
  runs.filter((run) => run.routineId === routineId);

export const activeRun = (runs: readonly RoutineRun[], routineId: string): RoutineRun | undefined =>
  runsOf(runs, routineId).find(isActive);

export const historyOf = (runs: readonly RoutineRun[], routineId: string): readonly RoutineRun[] =>
  runsOf(runs, routineId).toSorted((a, b) => b.startedAt - a.startedAt);

/** The first `shown` runs of a history, and down to the linked run however old it is, also when newer runs arrive. */
export const runsInView = (history: readonly RoutineRun[], linkedId: string | undefined, shown: number): readonly RoutineRun[] =>
  history.slice(0, Math.max(shown, history.findIndex(({ id }) => id === linkedId) + 1));

const lastReply = (items: readonly Item[]): string => {
  const reply = items.findLast((item) => item.kind === "text" && item.from === "bot");
  return reply ? firstLine(reply) : "";
};

const asSentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** One line on what a run did. Only a run of the offline demo, which has no reply from agentd, reads its own conversation. */
export function summaryOf({ outcome, reason = "", reply }: RoutineRun, items: readonly Item[]): string {
  const said = (reply ?? lastReply(items)).replace(/^#{1,6}\s+/, "");
  switch (outcome) {
    case "running":
      return said || "Still working";
    case "waiting_approval":
      return "Open it to allow or deny the step it asks about";
    case "completed":
      return said || "Finished with no reply";
    case "stopped":
      return asSentence(reason || "stopped before it finished");
    case "failed":
      return asSentence(reason || "failed with no reason given");
    default:
      return outcome satisfies never;
  }
}

export const runScript = ({ title }: Routine): Script => async (turn) => {
  await turn.think(700);
  await turn.work({ title: "Gathering what's new", app: "globe", steps: ["Open the sources", "Pick out what changed"], took: "2s" });
  turn.push({
    kind: "approval", app: "Files", icon: "page", state: "open", title: `Save the notes from "${title}"?`,
    body: "This run wants to write one file. It waits here until you decide.", detail: "notes/today.md", rule: "Write files",
  });
};
