import type { MockWorld } from "../core/mock";
import type { Routine } from "../core/types";
import type { AgentRoutine, Listing, RoutineChange, Schedule } from "./bridge";
import { parseWhen, whenText } from "./schedule";

type Wanted = Omit<Routine, "id">;

export function withRoutines({ routines, runs }: Listing, keep: (routine: AgentRoutine) => boolean): Listing {
  const kept = routines.filter(keep);
  const ids = new Set(kept.map(({ id }) => id));
  return { routines: kept, runs: runs.filter(({ routineId }) => ids.has(routineId)) };
}

/** Shows what agentd lists. A routine without a Bot of its own goes to the first one, so that it can still be stopped. */
export function placeListing({ bots, conversations }: MockWorld, { routines, runs }: Listing): Pick<MockWorld, "bots" | "runs" | "conversations"> {
  const ids = new Set(bots.map(({ id }) => id));
  const ownerOf = ({ botId }: AgentRoutine) => (botId !== null && ids.has(botId) ? botId : bots[0]?.id);
  return {
    bots: bots.map((bot) => ({
      ...bot,
      routines: routines
        .filter((routine) => ownerOf(routine) === bot.id)
        .map(({ id, title, schedule, paused }) => ({ id, title, when: whenText(schedule), on: !paused })),
    })),
    runs: runs.toReversed().map(({ sessionId, routineId, startedAt, outcome, trigger, reason, reply }) => ({
      id: sessionId, routineId, startedAt: Date.parse(startedAt), outcome, trigger, reason, reply,
    })),
    conversations: Object.fromEntries(
      [...ids, ...runs.map(({ sessionId }) => sessionId)].map((id) => [id, conversations[id] ?? []]),
    ),
  };
}

function scheduleOf(when: string): Schedule {
  const schedule = parseWhen(when);
  if (!schedule) throw new Error(`Orbit can't read "${when}". Write it like "Weekdays at 9:00 AM", "Mondays and Fridays at 14:30" or "Every 2 hours".`);
  return schedule;
}

export const newRoutine = ({ title, when }: Wanted): RoutineChange => ({ title, prompt: title, schedule: scheduleOf(when) });

/** The form has one text for the title and the prompt. A prompt that was written elsewhere stays as it is. */
export function changeOf(known: AgentRoutine, { title, when, on }: Wanted): RoutineChange {
  return {
    ...(title !== known.title && { title, ...(known.prompt === known.title && { prompt: title }) }),
    ...(when !== whenText(known.schedule) && { schedule: scheduleOf(when) }),
    ...(on === known.paused && { paused: !on }),
  };
}
