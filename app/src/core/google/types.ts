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

/** An AI provider that may receive Google data. Granting is separate from signing in to Google. */
export interface GoogleRecipient {
  readonly id: string;
  /** Shown to people exactly as the daemon sends it. */
  readonly label: string;
  readonly allowed: boolean;
}

export interface GoogleSharing {
  readonly recipients: readonly GoogleRecipient[];
  readonly defaultId: string | null;
  /** Only offered for a default provider with no saved decision. */
  readonly shareOnConnect?: string | undefined;
}

export interface GoogleOverview {
  readonly configured: boolean;
  readonly services: readonly GoogleService[];
  readonly login: GoogleLogin | null;
}
