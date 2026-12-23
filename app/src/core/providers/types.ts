export const EFFORTS = ["low", "medium", "high", "extra_high", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export const CLIS = ["claude-cli", "codex-cli"] as const;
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

interface CliModel {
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
  readonly signedIn: boolean | null;
  readonly models: readonly CliModel[];
  readonly login: Login | null;
}

export interface KeyStatus {
  readonly name: string;
  readonly configured: boolean;
  readonly source: "environment" | "secrets.json" | null;
  /** The variable that wins over a key that is saved too. */
  readonly shadowedBy: string | null;
}

export interface ApiProvider {
  readonly provider: string;
  /** Null when agentd has no place to save a key for this provider. */
  readonly key: KeyStatus | null;
  readonly problem: string | null;
}

export interface Overview {
  readonly configured: { readonly provider: string; readonly model: string | null; readonly effort: Effort | null };
  /** Absent in the browser, where no key can be saved. */
  readonly api?: readonly ApiProvider[];
  readonly cli: readonly CliStatus[];
}

export interface Selection {
  readonly provider: Cli;
  readonly model: string;
  readonly effort?: Effort;
}

/** The name is saved too, because the chat bar shows it before the providers have been asked. */
export interface ModelChoice extends Selection {
  readonly name: string;
}

export interface ProviderService {
  providerOverview(): Promise<Overview>;
  loginStatus(provider: Cli): Promise<Login | null>;
  startLogin(provider: Cli, method: LoginMethod): Promise<Login | null>;
  submitLoginCode(provider: Cli, code: string): Promise<Login | null>;
  cancelLogin(provider: Cli): Promise<Login | null>;
  saveProviderKey(provider: string, value: string): Promise<ApiProvider>;
  deleteProviderKey(provider: string): Promise<ApiProvider>;
}
