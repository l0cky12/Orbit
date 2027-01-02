import type { Meeting, OpenMeeting, Point, RecordingAction, Report } from "./recordings";

/** Every action that answers with the overview. */
export type RecordingChange = RecordingAction & { readonly kind: Exclude<RecordingAction["kind"], "open"> };

/** What a card or a panel has to say about a meeting. */
export type Stage = "live" | "writing" | "ready" | "local" | "failed" | "none";

export function stageOf({ state, isLocal, report }: Pick<Meeting, "state" | "isLocal" | "report">): Stage {
  switch (state) {
    case "starting":
    case "recording":
      return "live";
    case "stopping":
    case "writing":
      return "writing";
    case "done":
      return report === "none" ? (isLocal ? "local" : "none") : report;
    default:
      return state satisfies never;
  }
}

const count = (n: number, one: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : `${one}s`}`;

const DAY = { weekday: "short", month: "short", day: "numeric" } as const;
const CLOCK = { hour: "numeric", minute: "2-digit" } as const;

/** Such as "Tue, Jan 5, 2027, 9:00 AM to 12:00 PM CST". */
export function whenOf({ startedAt, endedAt }: Pick<Meeting, "startedAt" | "endedAt">, timeZone?: string): string {
  const show = (at: Date, options: Intl.DateTimeFormatOptions) => at.toLocaleString("en-US", { ...options, ...(timeZone && { timeZone }) });
  const start = new Date(startedAt);
  const first = { ...DAY, year: "numeric" } as const;
  if (!endedAt) return show(start, { ...first, ...CLOCK, timeZoneName: "short" });
  const end = new Date(endedAt);
  const isSameDay = show(start, first) === show(end, first);
  return `${show(start, { ...first, ...CLOCK })} to ${show(end, { ...(!isSameDay && DAY), ...CLOCK, timeZoneName: "short" })}`;
}

/** Null while the call goes on. */
export function lengthOf({ startedAt, endedAt }: Pick<Meeting, "startedAt" | "endedAt">): string | null {
  if (!endedAt) return null;
  const minutes = Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 60_000);
  if (minutes < 1) return "Less than a minute";
  const hours = Math.floor(minutes / 60);
  return [hours > 0 && count(hours, "hour"), minutes % 60 > 0 && count(minutes % 60, "minute")].filter(Boolean).join(" ");
}

export const nameOf = ({ title, startedAt }: Pick<Meeting, "title" | "startedAt">): string =>
  title ?? `Call on ${new Date(startedAt).toLocaleDateString("en-US", DAY)}`;

export const topicCount = ({ topics }: Report): string | null => (topics.length ? count(topics.length, "topic") : null);

export function talkOf({ talk, rest }: Pick<Report, "talk" | "rest">): string {
  const discussion = `${count(talk, "minute")} of discussion`;
  return rest > 0 ? `${discussion}, plus ${count(rest, "minute")} of small talk and breaks` : discussion;
}

/** A topic that took a few seconds still took some time. */
export const minutesOf = (minutes: number): string => (minutes < 1 ? "<1 min" : `${minutes} min`);

const LABEL: Readonly<Record<Point["kind"], string>> = { decided: "Decided: ", open: "Still open: ", fact: "" };
export const lineOf = ({ kind, text }: Pick<Point, "kind" | "text">): string => LABEL[kind] + text;

export const isBare = ({ topics, nextSteps, notDone }: Report): boolean => !topics.length && !nextSteps.length && !notDone.length;
export const NOTHING = "Nothing was decided, and nobody took on a task.";

/** Time in the recording, such as "4:05" or "1:02:05". */
export function clockOf(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${hours ? `${hours}:${pad(minutes)}` : minutes}:${pad(seconds % 60)}`;
}

/** For the clipboard. */
export function reportText(meeting: OpenMeeting, report: Report, timeZone?: string): string {
  const { attendees, topics, nextSteps, notDone } = report;
  const step = ({ task, owner, due, why }: Report["nextSteps"][number]) =>
    [`- ${task}`, owner && `  - Owner: ${owner}`, due && `  - Due: ${due}`, why && `  - Why: ${why}`].filter(Boolean).join("\n");
  return [
    report.title,
    [
      `When: ${whenOf(meeting, timeZone)}`,
      attendees.length > 0 && `Attendees: ${attendees.join(", ")}`,
      `Length: ${[lengthOf(meeting), topicCount(report)].filter(Boolean).join(", ")}`,
    ].filter(Boolean).join("\n"),
    isBare(report) && NOTHING,
    topics.length > 0 && ["Where the time went", ...topics.map(({ title, minutes }) => `- ${title}: ${minutesOf(minutes)}`), talkOf(report)].join("\n"),
    ...topics.map(({ title, points }) => [title, ...points.flatMap((point) => [`- ${lineOf(point)}`, ...point.details.map((detail) => `  - ${detail}`)])].join("\n")),
    nextSteps.length > 0 && ["Next steps", ...nextSteps.map(step)].join("\n"),
    notDone.length > 0 && ["What I didn't do", ...notDone.map(({ request, by, why }) => `- ${request}${by ? ` (asked by ${by})` : ""}\n  - ${why}`)].join("\n"),
  ].filter(Boolean).join("\n\n");
}
