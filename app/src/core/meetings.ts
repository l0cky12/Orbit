export interface JoinMeeting {
  link: string;
  consent: boolean;
  useModel: boolean;
  replies: boolean;
  signedIn: boolean;
}

export interface RecordMeeting {
  /** The program that plays the call, or null for everything the computer plays. */
  app: string | null;
  useModel: boolean;
}

export type MeetingAction =
  | { kind: "overview" | "signIn" | "disconnect" }
  | { kind: "join"; options: JoinMeeting }
  | { kind: "mute"; id: string; muted: boolean }
  | { kind: "leave" | "skipSummary" | "remove" | "notes"; id: string };

export interface LiveMeeting {
  /** Set when Skydocked records a call on this computer and no Bot is in it. */
  recording?: { app: string | null };
  id: string;
  startedAt: string;
  name: string;
  code: string;
  status: "opening" | "waiting" | "captions" | "listening" | "taking_notes" | "reconnecting" | "leaving" | "finishing";
  chat: "ready" | "unavailable" | "off";
  useModel: boolean;
  muted: boolean;
  count: number;
  recent: string[];
  warning: string;
}

export interface PastMeeting {
  id: string;
  startedAt: string;
  finishedAt: string;
  hasNotes: boolean;
  summary: boolean;
  notice: string;
}

export interface Meetings {
  available: boolean;
  canSignIn: boolean;
  hasProfile: boolean;
  signingIn: boolean;
  error: string;
  active: LiveMeeting | null;
  history: PastMeeting[];
}
