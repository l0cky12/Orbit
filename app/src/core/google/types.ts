export type GoogleServiceId = "gmail" | "calendar" | "sheets" | "docs" | "sites" | "drive" | "tasks" | "slides" | "contacts";

export interface GoogleAccount {
  readonly id: string;
  readonly email: string;
  readonly nickname?: string;
  /** Why Google no longer accepts the sign-in, or null while it works. */
  readonly problem: string | null;
}

export interface GoogleService {
  readonly id: GoogleServiceId;
  readonly label: string;
  readonly description: string;
  readonly configured?: boolean;
  readonly accounts: readonly GoogleAccount[];
}

export interface GoogleLogin {
  readonly attempt?: string | null;
  readonly service: GoogleServiceId;
  readonly account: string | null;
  readonly state: "pending" | "failed";
  readonly url: string | null;
  readonly error: string | null;
}

export interface GoogleOverview {
  readonly configured: boolean;
  readonly services: readonly GoogleService[];
  readonly login: GoogleLogin | null;
}
