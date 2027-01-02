/** The recordings of this computer, as agentd's /v1/meetings gives them. One call can be recorded at a time. */
export interface Line {
  readonly id: number;
  readonly speaker: "You" | "Others";
  readonly text: string;
  /** Milliseconds since the recording began. */
  readonly start: number;
  readonly end: number;
}

export interface Point {
  readonly kind: "decided" | "open" | "fact";
  readonly text: string;
  readonly details: readonly string[];
  /** When the call came to this, in milliseconds since the recording began. */
  readonly at: number;
}

export interface Report {
  readonly title: string;
  readonly attendees: readonly string[];
  readonly topics: readonly { readonly title: string; readonly minutes: number; readonly points: readonly Point[] }[];
  readonly nextSteps: readonly { readonly task: string; readonly owner: string | null; readonly due: string | null; readonly why: string | null }[];
  readonly notDone: readonly { readonly request: string; readonly by: string | null; readonly why: string }[];
  /** Minutes with talk about the topics, and the rest of the call: small talk, breaks and silence. */
  readonly talk: number;
  readonly rest: number;
}

export interface Meeting {
  readonly id: string;
  readonly bot: string;
  /** From the report or the calendar. Null while nobody named the call. */
  readonly title: string | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly state: "starting" | "recording" | "stopping" | "writing" | "done";
  /** Nothing that was said goes to a model, so there is no report. */
  readonly isLocal: boolean;
  /** Who gets the transcript, such as "Codex". Null for a local call. */
  readonly provider: string | null;
  readonly isMuted: boolean;
  /** What is wrong now, while it records. */
  readonly warning: string;
  /** What the user should know about a finished call, such as a gap. */
  readonly notice: string;
  readonly report: "none" | "ready" | "failed";
  readonly hasWords: boolean;
}

export interface CatchUp {
  readonly id: number;
  readonly at: string;
  readonly points: readonly string[];
}

export interface OpenMeeting extends Meeting {
  readonly content: Report | null;
  readonly lines: readonly Line[];
  readonly catchUps: readonly CatchUp[];
  /** Only for a meeting from before reports: its plain text. `summary` is null when no model wrote one. */
  readonly old: { readonly summary: string | null; readonly transcript: string } | null;
}

export interface Recordings {
  readonly active: (Meeting & { readonly recent: readonly Line[] }) | null;
  readonly history: readonly Meeting[];
  /** The lasting setting: every call stays on this computer. */
  readonly keepLocal: boolean;
  /** Google profiles that an earlier Skydocked saved for Bots that joined calls. `bot` is null when that Bot is gone. */
  readonly profiles: readonly { readonly id: string; readonly bot: string | null }[];
}

export type RecordingAction =
  | { readonly kind: "overview" }
  | { readonly kind: "keepLocal"; readonly on: boolean }
  | { readonly kind: "open" | "remove" | "stop" | "writeReport" | "removeProfile"; readonly id: string }
  | { readonly kind: "mute"; readonly id: string; readonly on: boolean }
  | { readonly kind: "local"; readonly id: string; readonly on: boolean };

/** What agentd wants recorded now. `link` is null when the user is already in the call. */
export interface WantedRecording {
  readonly id: string;
  readonly link: string | null;
}
