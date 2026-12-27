import type { TimedSchedule } from "./bridge";

export interface RoutineOffer {
  readonly id: string;
  readonly kind: "starter" | "repeat";
  readonly service: "tasks" | "calendar";
  readonly title: string;
  readonly prompt: string;
  readonly schedule: Extract<TimedSchedule, { kind: "cron" }> & { readonly timezone: string };
  readonly account: string;
  readonly tool: string;
  readonly provider: string;
  readonly model: string;
  readonly approval: "ask" | "allow";
  readonly expiresAt: string;
}

export interface SuggestionSettings {
  readonly enabled: boolean;
}

export interface SuggestionTurn {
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
