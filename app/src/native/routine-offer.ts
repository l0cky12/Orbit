import type { TimedSchedule } from "./bridge";

export interface RoutineReadDetails {
  readonly service: "tasks" | "calendar";
  readonly account: string;
  readonly source: string;
  readonly limit: number;
  readonly timezone: string;
  readonly tool: string;
  readonly provider: string;
  readonly model: string;
  readonly approval: "ask" | "allow";
}

export type RoutineReadAccess = { readonly updatedAt: string } & (
  | { readonly state: "unavailable"; readonly reason: string }
  | { readonly state: "current"; readonly read: RoutineReadDetails }
  | { readonly state: "changed"; readonly read: RoutineReadDetails; readonly review: string }
);

export interface RoutineOffer extends RoutineReadDetails {
  readonly id: string;
  readonly kind: "starter" | "repeat";
  readonly title: string;
  readonly prompt: string;
  readonly schedule: Extract<TimedSchedule, { kind: "cron" }> & { readonly timezone: string };
  readonly expiresAt: string;
}

export interface SuggestionSettings {
  readonly enabled: boolean;
}

export interface Suggested {
  readonly suggestion: RoutineOffer | null;
  readonly eligible: boolean;
  readonly counted: boolean;
}

export interface SuggestionTurn {
  readonly count?: true;
  readonly botId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly timezone: string;
}

export interface OfferRef {
  readonly botId: string;
  readonly sessionId: string;
  readonly offerId: string;
}

export interface SuggestionDraft {
  readonly title: string;
  readonly prompt: string;
  readonly schedule: TimedSchedule;
  readonly changeAlerts?: boolean;
}
