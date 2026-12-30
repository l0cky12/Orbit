import { defaultBot } from "../core/default-bot";
import type { MockWorld } from "../core/mock";
import type { Bot, Routine, World } from "../core/types";
import { isSameEvent } from "../core/triggers/words";
import type { AgentRoutine, AgentRun, Listing, RoutineChange, TimedSchedule } from "./bridge";
import { parseWhen, whenText } from "./schedule";

type Wanted = Omit<Routine, "id">;

export function withRoutines({ routines, runs }: Listing, keep: (routine: AgentRoutine) => boolean): Listing {
  const kept = routines.filter(keep);
  const ids = new Set(kept.map(({ id }) => id));
  return { routines: kept, runs: runs.filter(({ routineId }) => ids.has(routineId)) };
}

/** Shows what agentd lists. A routine without a Bot of its own goes to the default one, so that it can still be stopped. */
export function placeListing({ bots, conversations }: MockWorld, { routines, runs }: Listing): Pick<MockWorld, "bots" | "runs" | "conversations"> {
  const ids = new Set(bots.map(({ id }) => id));
  const ownerOf = ({ botId }: AgentRoutine) => (botId !== null && ids.has(botId) ? botId : defaultBot(bots)?.id);
  return {
    bots: bots.map((bot) => ({
      ...bot,
      routines: routines
        .filter((routine) => ownerOf(routine) === bot.id)
        .map(({ id, title, prompt, schedule, paused, updatedAt, restrictedRead, changeAlerts, comparisonValue, nextRunAt, health }) => ({
          id, title, ...((restrictedRead || prompt !== title) && { prompt }), when: whenText(schedule), on: !paused, ...(updatedAt && { updatedAt }),
          ...(restrictedRead && { restrictedRead }), ...(schedule.kind === "event" && { event: schedule }),
          ...(changeAlerts && { changeAlerts }), ...(comparisonValue && { comparisonValue }), ...(nextRunAt && { nextRunAt }), ...(health && { health }),
        })),
    })),
    runs: runs.toReversed().map(({ sessionId, routineId, startedAt, outcome, trigger, reason, reply }) => ({
      id: sessionId, routineId, startedAt: Date.parse(startedAt), outcome, trigger, reason, reply,
    })),
    conversations: Object.fromEntries(
      [...ids, ...runs.map(({ sessionId }) => sessionId)].map((id) => [id, conversations[id] ?? []]),
    ),
  };
}

export function changedRuns(before: Listing, { runs }: Listing): readonly AgentRun[] {
  const known = new Map(before.runs.map(({ sessionId, outcome }) => [sessionId, outcome]));
  return runs.filter(({ sessionId, outcome }) => known.get(sessionId) !== outcome);
}

export function placeOfRun({ bots, runs }: Pick<World, "bots" | "runs">, id: string): { readonly bot: Bot; readonly routine: Routine } | undefined {
  const run = runs.find((each) => each.id === id);
  for (const bot of bots) {
    const routine = bot.routines.find((each) => each.id === run?.routineId);
    if (routine) return { bot, routine };
  }
}

function scheduleOf(when: string): TimedSchedule {
  const schedule = parseWhen(when);
  if (!schedule) throw new Error(`Skydocked can't read "${when}". Write it like "Weekdays at 9:00 AM", "Mondays and Fridays at 14:30" or "Every 2 hours".`);
  return schedule;
}

export const newRoutine = ({ title, prompt = title, when, event, on, changeAlerts }: Wanted): RoutineChange => ({ title, prompt, schedule: event ?? scheduleOf(when), ...(!on && { paused: true }), ...(changeAlerts && { changeAlerts }) });

/** An event schedule is never rebuilt from its text. It is sent only when the form changed it, and a title or pause leaves it as agentd has it. */
function scheduleChange(known: AgentRoutine, { when, event }: Wanted): Pick<RoutineChange, "schedule"> {
  if (event) return known.schedule.kind === "event" && isSameEvent(known.schedule, event) ? {} : { schedule: event };
  return when === whenText(known.schedule) ? {} : { schedule: scheduleOf(when) };
}

/** For a one-field routine, changing its title also changes the prompt. */
export function changeOf(known: AgentRoutine, wanted: Wanted): RoutineChange {
  const { title, on, changeAlerts = false } = wanted;
  const prompt = wanted.prompt ?? (known.prompt === known.title ? title : known.prompt);
  return {
    ...(wanted.updatedAt && { baseUpdatedAt: wanted.updatedAt }),
    ...(title !== known.title && { title }),
    ...(prompt !== known.prompt && { prompt }),
    ...scheduleChange(known, wanted),
    ...(on === known.paused && { paused: !on }),
    ...(changeAlerts !== (known.changeAlerts ?? false) && { changeAlerts }),
  };
}
