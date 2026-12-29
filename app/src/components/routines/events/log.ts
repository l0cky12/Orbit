import { clock, timeLabel } from "../../../core/text";
import type { LoggedEvent, Poll } from "../../../core/triggers/types";
import type { RoutineRun } from "../../../core/types";

export const VIEWS = ["all", "started", "filtered", "limited"] as const;
export type View = (typeof VIEWS)[number];

export const viewLabels: Readonly<Record<View, string>> = {
  all: "All",
  started: "Started",
  filtered: "Filtered out",
  limited: "At limit",
};

const OUTCOME_OF_VIEW: Readonly<Record<Exclude<View, "all">, LoggedEvent["outcome"]>> = {
  started: "matched",
  filtered: "filtered",
  limited: "rate_limited",
};

/** Newest first, as agentd lists them. */
export const inView = (events: readonly LoggedEvent[], view: View): readonly LoggedEvent[] =>
  view === "all" ? events : events.filter(({ outcome }) => outcome === OUTCOME_OF_VIEW[view]);

/** The run that an event started, when the History still has it. */
export const runOf = ({ sessionId }: LoggedEvent, history: readonly RoutineRun[]): RoutineRun | undefined =>
  sessionId === null ? undefined : history.find(({ id }) => id === sessionId);

export const timeOfEvent = ({ receivedAt }: Pick<LoggedEvent, "receivedAt">): string => {
  const at = Date.parse(receivedAt);
  return timeLabel({ label: clock(at), at });
};

const CUT = 20_000;

/** Text for a `pre`, never HTML. Anything an outside sender wrote stays text. */
export function payloadText(payload: unknown): string {
  const text = JSON.stringify(payload, null, 2) ?? "";
  return text.length > CUT ? `${text.slice(0, CUT)}\n… cut` : text;
}

const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"}`;

export function checkedText({ checkedAt, problem }: Poll, now = Date.now()): string {
  if (checkedAt === null) return problem === null ? "Not checked yet" : "Could not check yet";
  const minutes = Math.floor((now - Date.parse(checkedAt)) / 60_000);
  if (minutes < 1) return "Checked less than a minute ago";
  if (minutes < 60) return `Checked ${plural(minutes, "minute")} ago`;
  const at = Date.parse(checkedAt);
  return `Checked ${timeLabel({ label: clock(at), at }, now)}`;
}

const MEANING: Readonly<Record<LoggedEvent["outcome"], string>> = {
  matched: "Started a run",
  filtered: "Did not match the filter",
  cooldown: "Too soon after the last run",
  rate_limited: "Reached the limit of runs an hour",
  paused: "The routine was paused, so no run started",
};

/** One line on what became of an event. agentd's own reason starts with a lowercase letter, such as "branch is not main: fix-login". */
export function summaryOfEvent({ outcome, reason }: Pick<LoggedEvent, "outcome" | "reason">): string {
  return reason === "" ? MEANING[outcome] : `${reason.charAt(0).toUpperCase()}${reason.slice(1)}`;
}
