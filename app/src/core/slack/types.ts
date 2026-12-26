export type SlackMode = "socket" | "events";
export type SlackEventType = "message" | "app_mention" | "reaction_added";
export type SlackPlace = "anywhere" | "channels" | "dms";

export interface SlackChannel {
  readonly id: string;
  readonly name: string;
}

export interface SlackWorkspace {
  readonly id: string;
  readonly name: string;
  readonly host: string;
  readonly mode: SlackMode;
  /** `waiting` means that Slack has not called the public address yet. */
  readonly state: "connected" | "connecting" | "waiting" | "problem";
  readonly problem: string | null;
  readonly lastEventAt: string | null;
  /** The path that Slack calls on the public address of this computer, or null in Socket Mode. */
  readonly eventsPath: string | null;
  readonly deliverTo: readonly SlackChannel[];
}

export interface SlackFilter {
  readonly events: readonly SlackEventType[];
  readonly where: SlackPlace;
  readonly channels: readonly string[];
  readonly senders: readonly string[];
  readonly keywords: readonly string[];
  readonly bots: boolean;
}

export interface SlackTriggerDraft {
  readonly name: string;
  readonly workspace: string;
  readonly routine: string;
  readonly filter: SlackFilter;
}

export interface SlackMatch {
  readonly at: string;
  readonly state: "waiting" | "started" | "dropped";
  readonly type: SlackEventType;
  readonly place: string;
  readonly sender: string;
}

export interface SlackTrigger extends SlackTriggerDraft {
  readonly id: string;
  readonly enabled: boolean;
  readonly recent: readonly SlackMatch[];
}

export type SlackTriggerChange = Partial<SlackTriggerDraft> & { readonly enabled?: boolean };

export type NewSlackWorkspace =
  | { readonly mode: "socket"; readonly botToken: string; readonly appToken: string }
  | { readonly mode: "events"; readonly botToken: string; readonly signingSecret: string };

export interface SlackOverview {
  readonly workspaces: readonly SlackWorkspace[];
  readonly triggers: readonly SlackTrigger[];
  readonly routines: readonly { readonly id: string; readonly title: string }[];
  /** What the user has to know about deliveries that failed or were cut off, in whole sentences. */
  readonly deliveryProblem: string | null;
}
