import type { Bot } from "./types";

type Source = { readonly sessionId: string; readonly callId: string };
export type DecisionCount = { readonly count: number } & ({ readonly botId: string } | { readonly routineId: string });

export type DecisionTarget =
  | { readonly kind: "approval" | "question"; readonly source: Source }
  | { readonly kind: "draft"; readonly source: Source & { readonly draftId: string } };

export type Decision = DecisionTarget & {
  readonly bot: { readonly id: string | null; readonly name: string };
  readonly routineId?: string;
  readonly openedAt: string;
  readonly reason: string;
  readonly revision: number;
};

/** Local routine ownership and archived Bots live on the desktop. Reapply them when the roster changes. */
export function decisionOwners(bots: readonly Bot[]) {
  const visible = bots.filter((bot) => !bot.hidden);
  const ids = new Set(visible.map((bot) => bot.id));
  const routines = new Set(visible.flatMap((bot) => bot.routines.map((routine) => routine.id)));
  return {
    count: (groups: readonly DecisionCount[]) => groups.reduce((sum, group) => {
      const shown = "routineId" in group ? routines.has(group.routineId) : ids.has(group.botId);
      return shown ? sum + group.count : sum;
    }, 0),
    includes: ({ bot, routineId }: Decision) => routineId === undefined ? bot.id === null || ids.has(bot.id) : routines.has(routineId),
  };
}
