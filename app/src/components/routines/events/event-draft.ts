import { PATH, REPOSITORY } from "../../../core/triggers/filter";
import { GITHUB_TOPICS, OPS, type Condition, type EventSchedule, type EventSource, type GithubTopic, type Op, type Signing } from "../../../core/triggers/types";

/** The limits are the ones that agentd checks. */
export const MAX_CONDITIONS = 20;
export const MAX_COOLDOWN_SECONDS = 86_400;
export const MAX_RUNS_PER_HOUR = 60;
const DEFAULT_RUNS_PER_HOUR = 10;
const MAX_PATH = 300;
const MAX_VALUE = 500;

export interface ConditionDraft {
  /** Keeps a row in place while the rows around it come and go. */
  readonly key: number;
  readonly path: string;
  readonly op: Op;
  readonly value: string;
}

/** What the form holds. A field that the chosen source does not use keeps its value for when it is chosen again. */
export interface EventDraft {
  readonly source: EventSource["kind"];
  readonly signing: Signing;
  readonly repository: string;
  readonly topics: readonly GithubTopic[];
  /** The id of a Google account, or empty until one is chosen. */
  readonly account: string;
  readonly filter: readonly ConditionDraft[];
  readonly cooldown: string;
  readonly perHour: string;
}

export type WrittenEvent = { readonly event: EventSchedule } | { readonly problem: string };

let nextKey = 0;
export const emptyCondition = (): ConditionDraft => ({ key: nextKey++, path: "", op: "is", value: "" });

export function draftOfEvent(event?: EventSchedule): EventDraft {
  const source = event?.source;
  return {
    source: source?.kind ?? "webhook",
    signing: source?.kind === "webhook" ? source.signing : "standard",
    repository: source?.kind === "github" ? source.repository : "",
    topics: source?.kind === "github" ? source.topics : ["pull_request"],
    account: source?.kind === "gmail" ? source.account : "",
    filter: (event?.filter ?? []).map((condition) => ({ ...condition, key: nextKey++ })),
    cooldown: String(event?.cooldownSeconds ?? 0),
    perHour: String(event?.maxRunsPerHour ?? DEFAULT_RUNS_PER_HOUR),
  };
}

function sourceOf({ source, signing, repository, topics, account }: EventDraft): EventSource | string {
  switch (source) {
    case "webhook":
      return { kind: "webhook", signing };
    case "github":
      if (!REPOSITORY.test(repository.trim())) return "Write the repository as owner/name, such as acme/website.";
      return topics.length === 0
        ? "Choose at least one kind of activity."
        : { kind: "github", repository: repository.trim(), topics: GITHUB_TOPICS.filter((topic) => topics.includes(topic)) };
    case "gmail":
      return account === "" ? "Choose a Gmail account. Connect one in Settings, under Connectors, if there is none." : { kind: "gmail", account };
    default:
      return source satisfies never;
  }
}

function isPattern(value: string): boolean {
  try {
    return Boolean(new RegExp(value));
  } catch {
    return false;
  }
}

function conditionOf({ path, op, value }: ConditionDraft, position: number): Condition | string {
  const where = `Condition ${position}`;
  const field = path.trim();
  if (!PATH.test(field) || field.length > MAX_PATH) return `${where}: choose type, sender, repository, branch or status, or write a JSON path such as $.data.items[0].name.`;
  if (value === "") return `${where} needs a value to compare with.`;
  if (value.length > MAX_VALUE) return `${where}: the value is longer than ${MAX_VALUE} characters.`;
  if (op === "matches" && !isPattern(value)) return `${where}: the value is not a valid regular expression.`;
  return { path: field, op, value };
}

const wholeNumber = (text: string, least: number, most: number): number | null =>
  /^\d{1,6}$/.test(text.trim()) && Number(text) >= least && Number(text) <= most ? Number(text) : null;

export function writeEvent(draft: EventDraft): WrittenEvent {
  const source = sourceOf(draft);
  if (typeof source === "string") return { problem: source };
  if (draft.filter.length > MAX_CONDITIONS) return { problem: `Use at most ${MAX_CONDITIONS} conditions.` };
  const conditions = draft.filter.map((condition, index) => conditionOf(condition, index + 1));
  const bad = conditions.find((condition) => typeof condition === "string");
  if (bad) return { problem: bad };
  const cooldownSeconds = wholeNumber(draft.cooldown, 0, MAX_COOLDOWN_SECONDS);
  if (cooldownSeconds === null) return { problem: `Write the cooldown as a whole number of seconds, from 0 to ${MAX_COOLDOWN_SECONDS}.` };
  const maxRunsPerHour = wholeNumber(draft.perHour, 1, MAX_RUNS_PER_HOUR);
  if (maxRunsPerHour === null) return { problem: `Write the most runs an hour as a whole number from 1 to ${MAX_RUNS_PER_HOUR}.` };
  return { event: { kind: "event", source, filter: conditions.filter((condition) => typeof condition !== "string"), cooldownSeconds, maxRunsPerHour } };
}

export const isOp = (value: string): value is Op => OPS.some((op) => op === value);
