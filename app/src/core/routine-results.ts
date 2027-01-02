import { isActive, summaryOf } from "./routines";
import type { Item, RoutineRun, World } from "./types";

interface Started {
  readonly botId: string;
  readonly runId: string;
}

interface Results<T extends Started> {
  readonly world: () => World;
  readonly started: () => readonly T[];
  /** Reads the messages of a finished run, which agentd sends only on request. */
  readonly openRun: (runId: string) => void;
  readonly onResult: (started: T, text: string) => void;
  readonly patience?: number;
}

const readyItems = ({ conversations }: World, id: string): readonly Item[] | null => {
  const conversation = conversations[id];
  return conversation?.phase === "ready" ? conversation.items : null;
};

/** The whole last reply, or null while its messages are still on the way. */
function replyOf(run: RoutineRun, items: readonly Item[]): string | null {
  if (run.outcome !== "completed" || run.reply === "") return summaryOf(run, items);
  const last = items.findLast((item) => item.kind === "text" && item.from === "bot");
  const text = last?.kind === "text" ? last.md.trim() : "";
  if (run.reply === undefined) return text || summaryOf(run, items);
  return text.startsWith(run.reply) ? text : null;
}

/** Hands over the result of each started run once, when the run has ended and the Bot's chat is there to hold it. */
export function createRunResults<T extends Started>({ world, started, openRun, onResult, patience = 5000 }: Results<T>) {
  const deadlines = new Map<string, number>();
  const check = () => {
    const now = world();
    if (now.phase !== "ready") return;
    for (const each of started()) {
      // A result changes the list, which can run this check again before the loop goes on.
      if (!started().includes(each)) continue;
      const run = now.runs.find(({ id }) => id === each.runId);
      if (!run || isActive(run) || !readyItems(now, each.botId)) continue;
      let text = replyOf(run, readyItems(now, run.id) ?? []);
      if (text === null) {
        const deadline = deadlines.get(run.id);
        if (deadline === undefined) {
          deadlines.set(run.id, Date.now() + patience);
          setTimeout(check, patience);
          openRun(run.id);
          continue;
        }
        if (Date.now() < deadline) continue;
        text = summaryOf(run, []);
      }
      deadlines.delete(run.id);
      onResult(each, text);
    }
  };
  return check;
}
