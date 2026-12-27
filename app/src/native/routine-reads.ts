import type { AgentEvent } from "../core/agent-event";
import type { FollowUpdate } from "./bridge";
import type { SuggestionTurn } from "./routine-offer";
import { localZone } from "./schedule";

type Tool = "tasks" | "calendar";

const TOOLS = new Map<string, Tool>([
  ["mcp__orbit-tasks__list_tasks", "tasks"],
  ["mcp__orbit-calendar__list_events", "calendar"],
]);

interface Call {
  readonly id: string;
  done: boolean;
}

interface Pending {
  readonly botId: string;
  readonly turnId: string;
  readonly timezone: string;
  sessionId?: string;
  call?: Call;
  replyId?: string;
}

export type RoutineRead = SuggestionTurn & { readonly replyId: string };

function toolOf(event: Extract<AgentEvent, { kind: "tool_call" }>, timezone: string): Tool | undefined {
  const tool = TOOLS.get(event.tool);
  if (!tool || event.access === "rejected") return;
  const input = event.input as Record<string, unknown> | null;
  if (tool === "tasks" && input?.includeCompleted === true) return;
  if (tool === "calendar") {
    if (typeof input?.from !== "string" || typeof input.until !== "string" || input.query) return;
    const from = Date.parse(input.from);
    const until = Date.parse(input.until);
    const at = Date.parse(event.at);
    if (![from, until, at].every(Number.isFinite) || until <= from) return;
    const day = new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    const today = day.format(at);
    if (day.format(from) !== today || day.format(from - 1) === today || day.format(until - 1) !== today) return;
    const endsToday = [0, 1, 1000].some((offset) => {
      const end = until + offset;
      return day.format(end - 1) === today && day.format(end) !== today;
    });
    if (!endsToday) return;
  }
  return tool;
}

/** Tracks only a turn the main window sent while the owning daemon had consent. */
export function trackRoutineReads(receive: (read: RoutineRead) => void) {
  let pending: Pending | undefined;
  const clear = (botId?: string) => {
    if (botId === undefined || pending?.botId === botId) pending = undefined;
  };
  return {
    clear,
    sent(botId: string, turnId: string) {
      pending = { botId, turnId, timezone: localZone() };
    },
    refused(turnId: string) {
      if (pending?.turnId === turnId) clear();
    },
    update(botId: string, update: FollowUpdate) {
      const turn = pending;
      if (!turn || turn.botId !== botId) return;
      if (update.kind === "disconnected" || (update.kind === "cleared" && turn.sessionId)) return clear();
      if (update.kind !== "events") return;
      const { live } = update;
      for (const event of update.events) {
        if (event.kind === "turn_started") {
          if (event.turnId !== turn.turnId) {
            if (turn.sessionId) return clear();
            continue;
          }
          if (!live || event.seq <= live.after || event.from || event.card || event.voiceCall || event.assisted) return clear();
          turn.sessionId = live.sessionId;
          continue;
        }
        if (!turn.sessionId) continue;
        if (turn.sessionId !== live?.sessionId || event.seq <= live.after) return clear();
        if (event.turnId !== undefined && event.turnId !== turn.turnId) continue;
        if (event.kind === "turn_steered") return clear();
        if (event.kind === "tool_call") {
          if (turn.call || !toolOf(event, turn.timezone)) return clear();
          turn.call = { id: event.callId, done: false };
        } else if (event.kind === "tool_result") {
          if (turn.call?.id !== event.callId || event.status !== "ok") return clear();
          turn.call.done = true;
        } else if (event.kind === "assistant_message" && turn.call?.done) {
          if (event.content.some(({ type, text }) => type === "text" && text?.trim())) turn.replyId = `t${event.seq}`;
        } else if (event.kind === "turn_ended") {
          clear();
          if (event.status === "completed" && turn.replyId && turn.call?.done) {
            receive({ botId, turnId: turn.turnId, sessionId: live.sessionId, timezone: turn.timezone, replyId: turn.replyId });
          }
          return;
        }
      }
    },
  };
}
