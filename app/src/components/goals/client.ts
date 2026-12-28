import { invoke } from "@tauri-apps/api/core";
import type { Goal, GoalDetail, GoalDraft } from "./model";

type Request =
  | { kind: "list" }
  | { kind: "read"; id: string }
  | { kind: "create"; draft: GoalDraft }
  | { kind: "close"; id: string; pauseSchedule: boolean };


const send = <T>(request: Request) => invoke<T>("goal_request", { request });

export const goals = {
  list: async () => (await send<{ goals: Goal[] }>({ kind: "list" })).goals,
  read: (id: string) => send<GoalDetail>({ kind: "read", id }),
  create: (draft: GoalDraft) => send<Goal>({ kind: "create", draft }),
  close: (id: string, pauseSchedule: boolean) => send<Goal>({ kind: "close", id, pauseSchedule }),
  chat: (botId: string) => invoke<string>("goal_chat_source", { botId }),
};
