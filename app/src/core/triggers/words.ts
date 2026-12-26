import type { EventOutcome, EventSchedule, GithubTopic, Op, Signing } from "./types";

export const topicLabels: Readonly<Record<GithubTopic, string>> = {
  pull_request: "Pull requests",
  ci_failure: "CI failures",
  issue: "Issues",
  mention: "Mentions",
};

const topicPhrases: Readonly<Record<GithubTopic, string>> = {
  pull_request: "pull requests",
  ci_failure: "CI failures",
  issue: "issues",
  mention: "mentions",
};

export const signingLabels: Readonly<Record<Signing, string>> = {
  standard: "Standard Webhooks",
  github: "GitHub",
};

export const opLabels: Readonly<Record<Op, string>> = {
  is: "is",
  is_not: "is not",
  contains: "contains",
  matches: "matches",
};

export const outcomeWords: Readonly<Record<EventOutcome, string>> = {
  matched: "Started",
  filtered: "Filtered out",
  cooldown: "Cooling down",
  rate_limited: "Hourly limit",
  paused: "Paused",
};

const joined = (words: readonly string[]) =>
  words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words.join();

/** The text of `when` for a routine that events start. */
export function eventText({ source }: EventSchedule): string {
  switch (source.kind) {
    case "webhook":
      return source.signing === "github" ? "When GitHub calls the webhook" : "When the webhook is called";
    case "github":
      return `On ${joined(source.topics.map((topic) => topicPhrases[topic]))} in ${source.repository}`;
    case "gmail":
      return "On new Gmail messages";
    default:
      return source satisfies never;
  }
}

function same(one: unknown, other: unknown): boolean {
  if (typeof one !== "object" || typeof other !== "object" || one === null || other === null) return one === other;
  const theirs = new Map(Object.entries(other));
  const mine = Object.entries(one);
  return Array.isArray(one) === Array.isArray(other) && mine.length === theirs.size && mine.every(([key, value]) => theirs.has(key) && same(value, theirs.get(key)));
}

/** The same schedule, whatever order agentd wrote its fields in. */
export const isSameEvent = (one: EventSchedule, other: EventSchedule): boolean => same(one, other);
