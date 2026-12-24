import { runsOf } from "./routines";
import type { ApprovalItem, Bot, Conversation, Item, Routine, RoutineRun, ToolItem, World } from "./types";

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

/** The id of the note that the desktop app shows in place of a conversation it cannot read. */
export const OFFLINE_NOTE = "offline";

/** Why the entries of a conversation are not known yet, or null when they are. */
export function gapIn(conversation: Conversation | undefined): "loading" | "offline" | null {
  if (conversation?.phase !== "ready") return "loading";
  return conversation.items[0]?.id === OFFLINE_NOTE ? "offline" : null;
}

/** The unread runs, newest first, that can hold an entry as new as `after`. Runs of one routine never overlap, so a run ends before the next starts. */
export const runsToRead = (
  { routines }: Bot,
  { runs, conversations }: Pick<World, "runs" | "conversations">,
  after = -Infinity,
): readonly RoutineRun[] =>
  routines
    .flatMap(({ id }) => runsOf(runs, id).filter((run, index, all) =>
      gapIn(conversations[run.id]) !== null && (all[index + 1]?.startedAt ?? Infinity) >= after))
    .toSorted((a, b) => b.startedAt - a.startedAt);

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

export type ApprovalOutcome = Exclude<ApprovalItem["state"], "open" | "processing"> | "waiting";
export type Shown =
  | { readonly kind: "all" | "run" | "tool" }
  | { readonly kind: "approval"; readonly outcome: ApprovalOutcome | null };

const outcomeOf = ({ state }: ApprovalItem): ApprovalOutcome => (state === "open" || state === "processing" ? "waiting" : state);

function isShown(entry: Entry, shown: Shown): boolean {
  if (shown.kind === "all") return true;
  if (entry.kind !== "approval" || shown.kind !== "approval") return entry.kind === shown.kind;
  return shown.outcome === null || outcomeOf(entry.item) === shown.outcome;
}

/** The entries of the chosen kind whose text holds every word of the search. */
export function matching(entries: readonly Entry[], shown: Shown, query: string, textOf: (entry: Entry) => string): readonly Entry[] {
  const words = query.toLowerCase().split(/\s+/);
  return entries.filter((entry) => {
    const text = textOf(entry).toLowerCase();
    return isShown(entry, shown) && words.every((word) => text.includes(word));
  });
}
