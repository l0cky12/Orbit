export const EFFORTS = ["low", "medium", "high", "extra_high", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export const CLIS = ["claude-cli", "codex-cli", "grok-cli", "opencode-cli"] as const;
export type Cli = (typeof CLIS)[number];

export type LoginMethod = "browser" | "device";

export interface Login {
  readonly state: "pending" | "completed" | "failed" | "cancelled" | "timed_out";
  readonly method: LoginMethod;
  readonly url: string | null;
  readonly code: string | null;
  readonly acceptsCode: boolean;
  readonly error: string | null;
  readonly startedAt: string;
}

/** The output is the last few kilobytes that the installer printed. */
export interface Install {
  readonly state: "pending" | "completed" | "failed" | "cancelled" | "timed_out";
  readonly output: string;
  readonly error: string | null;
  readonly startedAt: string;
}

export interface ListedModel {
  readonly id: string;
  readonly name: string;
  readonly efforts: readonly Effort[];
  readonly defaultEffort: Effort | null;
}

export interface CliStatus {
  readonly provider: Cli;
  readonly name: string;
  readonly path: string | null;
  readonly version: string | null;
  /** Why an installed program cannot be used, such as a version that is too old. */
  readonly problem: string | null;
  readonly signedIn: boolean | null;
  /** Some of its models need no account. */
  readonly worksSignedOut: boolean;
  readonly models: readonly ListedModel[];
  /** The provider's own word for the plan, such as `plus`. Null when it does not say, and missing from an older agentd. */
  readonly plan?: string | null;
  /** The program pays with an API key, although it may be signed in to a subscription too. */
  readonly usesApiKey?: boolean;
  readonly login: Login | null;
  /** The preferred method comes first. */
  readonly methods: readonly LoginMethod[];
  /** Null when an older agentd answers, which cannot install. */
  readonly install: { readonly command: string; readonly run: Install | null } | null;
}

export interface KeyStatus {
  readonly name: string;
  readonly configured: boolean;
  readonly source: "environment" | "provider-keys.enc" | "secrets.json" | null;
  readonly shadowedBy: string | null;
}

export interface ApiProvider {
  readonly provider: string;
  /** Null when agentd has no place to save a key for this provider. */
  readonly key: KeyStatus | null;
  readonly problem: string | null;
  readonly models: readonly ListedModel[];
  readonly modelsProblem: string | null;
}

export interface ProviderAccount {
  readonly provider: string;
  readonly id: string;
  readonly label: string;
  readonly isDefault: boolean;
  /** Its first sign-in is not over, so it does not count yet. */
  readonly isNew?: boolean;
  readonly login: Login | null;
  readonly key: KeyStatus | null;
}

export type AccountAction =
  | { action: "add"; label: string; method?: LoginMethod; value?: string }
  | { action: "rename"; id: string; label: string }
  | { action: "default" | "remove" | "status" | "cancel"; id: string }
  /** Uses the computer's own sign-in or key again, after it was removed. */
  | { action: "restore" }
  | { action: "login"; id: string; method: LoginMethod }
  | { action: "submit"; id: string; code: string }
  | { action: "replace"; id: string; value: string };

export interface AccountAnswer {
  readonly id: string;
  readonly login: Login | null;
}

/** Why a turn could not reach its provider. `account` is missing when there is none. */
export interface AccessNeeded {
  readonly trouble: "no_account" | "sign_in" | "api_key";
  readonly provider: string;
  readonly account?: { readonly id: string; readonly label: string };
}

export interface Overview {
  privateHomeCli?: boolean;
  readonly accounts?: readonly ProviderAccount[];
  /** The providers that can take a message. Missing when an older agentd answers. */
  readonly connected?: readonly string[];
  /** The providers whose sign-in or key on this computer was removed from Skydocked. */
  readonly setAside?: readonly string[];
  /** `isStock` means that config.json names no provider, so nobody chose this one. */
  readonly configured: { readonly provider: string; readonly model: string | null; readonly effort: Effort | null; readonly isStock?: boolean };
  readonly api?: readonly ApiProvider[];
  readonly cli: readonly CliStatus[];
}

export interface Selection {
  readonly account?: string;
  readonly provider: string;
  readonly model: string;
  readonly effort?: Effort;
}

/** The name is saved too, because the chat bar shows it before the providers have been asked. */
export interface ModelChoice extends Selection {
  readonly name: string;
}

export interface ProviderService {
  providerAccount(provider: string, action: AccountAction): Promise<AccountAnswer>;
  /** `configuredOnly` leaves out every other provider, so the answer comes sooner. */
  providerOverview(configuredOnly?: boolean): Promise<Overview>;
  loginStatus(provider: Cli): Promise<Login | null>;
  startLogin(provider: Cli, method: LoginMethod): Promise<Login | null>;
  submitLoginCode(provider: Cli, code: string): Promise<Login | null>;
  cancelLogin(provider: Cli): Promise<Login | null>;
  startInstall(provider: Cli): Promise<Install | null>;
  installStatus(provider: Cli): Promise<Install | null>;
  cancelInstall(provider: Cli): Promise<Install | null>;
  saveProviderKey(provider: string, value: string): Promise<ApiProvider>;
  deleteProviderKey(provider: string): Promise<ApiProvider>;
}
