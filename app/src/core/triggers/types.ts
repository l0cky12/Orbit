export const GITHUB_TOPICS = ["pull_request", "ci_failure", "issue", "mention"] as const;
export type GithubTopic = (typeof GITHUB_TOPICS)[number];

export const SIGNINGS = ["standard", "github"] as const;
export type Signing = (typeof SIGNINGS)[number];

export type EventSource =
  | { readonly kind: "webhook"; readonly signing: Signing }
  | { readonly kind: "github"; readonly repository: string; readonly topics: readonly GithubTopic[] }
  | { readonly kind: "gmail"; /** The id of a Google account. */ readonly account: string };

export const OPS = ["is", "is_not", "contains", "matches"] as const;
export type Op = (typeof OPS)[number];

/** `path` is type, sender, repository, branch, status, or a JSON path such as $.data.items[0].name. */
export interface Condition {
  readonly path: string;
  readonly op: Op;
  readonly value: string;
}

/** What starts a routine instead of the clock. Every condition of the filter must hold for an event to start a run. */
export interface EventSchedule {
  readonly kind: "event";
  readonly source: EventSource;
  readonly filter: readonly Condition[];
  /** 0 to 86400. */
  readonly cooldownSeconds: number;
  /** 1 to 60. */
  readonly maxRunsPerHour: number;
}

export const EVENT_OUTCOMES = ["matched", "filtered", "cooldown", "rate_limited", "paused"] as const;
export type EventOutcome = (typeof EVENT_OUTCOMES)[number];

export interface LoggedEvent {
  readonly id: number;
  readonly source: EventSource["kind"];
  readonly type: string;
  /** Null when the event was too large to keep. */
  readonly payload: unknown;
  readonly receivedAt: string;
  readonly outcome: EventOutcome;
  readonly reason: string;
  /** The session of the run that the event started. */
  readonly sessionId: string | null;
}

export interface Hook {
  readonly url: string;
  /** False while the address only works on this computer. */
  readonly isPublic: boolean;
  /** Null while the keychain does not open. */
  readonly hasSecret: boolean | null;
}

export interface Poll {
  readonly checkedAt: string | null;
  readonly problem: string | null;
}

export interface EventLog {
  readonly events: readonly LoggedEvent[];
  readonly hook: Hook | null;
  readonly poll: Poll | null;
}

export interface TestResult {
  readonly type: string;
  /** Null for a sample that was made up, and the time for an event that arrived. */
  readonly receivedAt: string | null;
  readonly matched: boolean;
  readonly reason: string;
  readonly payload: unknown;
}

/** What a client needs to know about a routine that events start. */
export interface EventRoutine {
  readonly id: string;
  readonly event: EventSchedule;
}
