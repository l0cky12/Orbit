import { byKind, list, number, object, oneOf, text, type Parse } from "../../lib/parse";
import { GITHUB_TOPICS, OPS, SIGNINGS, type Condition, type EventSchedule, type EventSource } from "./types";

const source = byKind<EventSource>({
  webhook: object({ kind: oneOf(["webhook"]), signing: oneOf(SIGNINGS) }, {}),
  github: object({ kind: oneOf(["github"]), repository: text, topics: list(oneOf(GITHUB_TOPICS)) }, {}),
  gmail: object({ kind: oneOf(["gmail"]), account: text }, {}),
});

export const eventSchedule: Parse<EventSchedule> = object<EventSchedule>(
  {
    kind: oneOf(["event"]),
    source,
    filter: list(object<Condition>({ path: text, op: oneOf(OPS), value: text }, {})),
    cooldownSeconds: number,
    maxRunsPerHour: number,
  },
  {},
);
