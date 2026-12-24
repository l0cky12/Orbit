import { runsOf } from "./routines";
import type { ApprovalItem, Bot, Item, Routine, RoutineRun, ToolItem, World } from "./types";

interface EntryBase {
  readonly id: string;
  /** The Bot or the run whose conversation holds it. Call ids repeat from one conversation to the next. */
  readonly source: string;
  /** Milliseconds since 1970. An item saved without a time takes that of the item before it, if there is one. */
  readonly at?: number;
}
export type Entry =
  | (EntryBase & { readonly kind: "run"; readonly run: RoutineRun; readonly routine: Routine })
  | (EntryBase & { readonly kind: "tool"; readonly item: ToolItem; readonly routine?: Routine })
  | (EntryBase & { readonly kind: "approval"; readonly item: ApprovalItem; readonly routine?: Routine });

function callsIn(source: string, items: readonly Item[], start?: number, routine?: Routine): readonly Entry[] {
  let last = start;
  return items.flatMap((item): readonly Entry[] => {
    if ("at" in item) last = item.at ?? last;
    if (item.kind !== "tool" && item.kind !== "approval") return [];
    const base = { id: item.id, source, ...(last !== undefined && { at: last }), ...(routine && { routine }) };
    return [item.kind === "tool" ? { ...base, kind: "tool", item } : { ...base, kind: "approval", item }];
  });
}

/** The runs of a Bot's routines, newest first. */
export const runsOfBot = ({ routines }: Bot, runs: readonly RoutineRun[]): readonly RoutineRun[] =>
  routines.flatMap(({ id }) => runsOf(runs, id)).toSorted((a, b) => b.startedAt - a.startedAt);

/** The runs that can hold any of the `limit` newest entries. Runs of one routine never overlap, so older ones cannot. */
export const runsToRead = ({ routines }: Bot, runs: readonly RoutineRun[], limit: number): readonly RoutineRun[] =>
  routines.flatMap(({ id }) => runsOf(runs, id).slice(-limit));

/** What a Bot did, newest first: its routine runs, and the tool calls and approvals in its chat and in those runs. */
export function activityOf(bot: Bot, { runs, conversations }: Pick<World, "runs" | "conversations">): readonly Entry[] {
  const itemsOf = (id: string) => {
    const conversation = conversations[id];
    return conversation?.phase === "ready" ? conversation.items : [];
  };
  const inRuns = bot.routines.flatMap((routine) =>
    runsOf(runs, routine.id).flatMap((run): readonly Entry[] => [
      { id: run.id, source: run.id, at: run.startedAt, kind: "run", run, routine },
      ...callsIn(run.id, itemsOf(run.id), run.startedAt, routine),
    ]));
  return [...callsIn(bot.id, itemsOf(bot.id)), ...inRuns].toReversed().toSorted((a, b) => (b.at ?? 0) - (a.at ?? 0));
}
