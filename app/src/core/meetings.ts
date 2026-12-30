import type { AvatarSource } from "./avatar-motion";

export interface JoinMeeting {
  avatarFrame?: AvatarSource;
  link: string;
  consent: boolean;
  useModel: boolean;
  replies: boolean;
  signedIn: boolean;
}

export interface MeetingOffer {
  id: string;
  token: string;
  codes: string[];
  name: string;
  provider?: string;
  supportsLocalNotes?: boolean;
}

export type GuestEntry = "assisted" | "manual" | "automatic" | "automaticChrome" | "integrated" | "integratedAssisted";
export type TabAction = "preview" | "popOut" | "dock";

export type MeetingDecision =
  | { mode: "cancel" }
  | { mode: "notes" | "replies"; token: string; code: string; useModel: boolean; avatarFrame?: AvatarSource; entry?: GuestEntry };

export type MeetingAction =
  | { kind: "decide"; id: string; choice: MeetingDecision }
  | { kind: "privateTab"; id: string; action: TabAction }
  | { kind: "overview" | "signIn" | "disconnect" }
  | { kind: "join"; options: JoinMeeting }
  | { kind: "mute"; id: string; muted: boolean }
  | { kind: "leave" | "skipSummary" | "remove" | "notes"; id: string };

export interface LiveMeeting {
  integrated?: boolean;
  tabVisible?: boolean;
  avatarVideo?: boolean;
  assisted?: boolean;
  guestPrompt?: "loading" | "media" | "guest" | "sign_in" | "name" | "ready";
  id: string;
  startedAt: string;
  name: string;
  signedIn: boolean;
  code: string;
  status: "opening" | "guest_window" | "refused" | "requesting" | "waiting" | "captions" | "listening" | "taking_notes" | "reconnecting" | "leaving" | "finishing";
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
  supportsAvatarVideo?: boolean;
  supportsAvatarMotion?: boolean;
  supportsAvatarHD?: boolean;
  guestWindow?: boolean;
  guestElectron?: boolean;
  integratedAssisted?: boolean;
  integrated?: boolean;
  guestEntry?: GuestEntry;
  offer?: MeetingOffer | null;
  available: boolean;
  canSignIn: boolean;
  hasProfile: boolean;
  signingIn: boolean;
  error: string;
  active: LiveMeeting | null;
  history: PastMeeting[];
}
