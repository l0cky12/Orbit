export interface PresetField {
  readonly name: string;
  readonly label: string;
  readonly secret: boolean;
  readonly options?: readonly { readonly value: string; readonly label: string }[];
}
export interface Preset {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly category?: string;
  readonly githubApp?: boolean;
  readonly setup: string;
  readonly setupUrl: string;
  readonly fields: readonly PresetField[];
  /** The command-line tool whose sign-in can stand in for the fields, and the command that signs in to it. */
  readonly cli: { readonly program: CliProgram; readonly command: string } | null;
}

export type CliProgram = "gh" | "vercel";
export type CliLogin =
  | { readonly state: "missing" }
  | { readonly state: "signed_out" | "failed"; readonly error: string }
  | { readonly state: "ready"; readonly account: string };

/** The first account of the connector is the default one. */
export interface TailnetAccount {
  readonly id: string;
  readonly login: string;
  readonly tailnet: string;
  readonly status: "off" | "signing_in" | "connecting" | "connected" | "needs_sign_in" | "needs_approval" | "error";
  readonly error: string | null;
}

export type ServerView =
  | { readonly type: "tailnet"; readonly accounts: readonly TailnetAccount[] }
  | { readonly type: "stdio"; readonly command: string; readonly args: readonly string[]; readonly env: readonly string[]; readonly secretEnv: readonly string[] }
  | {
      readonly type: "http";
      readonly url: string;
      readonly auth:
        | { readonly type: "none" }
        | { readonly type: "token"; readonly header: string; readonly hasToken: boolean }
        | { readonly type: "oauth"; readonly hasClient: boolean; readonly signedIn: boolean; readonly account?: string; readonly installations?: readonly GitHubInstallation[] }
        | { readonly type: "cli"; readonly program: CliProgram };
    }
  | {
      readonly type: "service";
      readonly url: string;
      readonly auth: { readonly type: "token"; readonly hasToken: boolean } | { readonly type: "cli"; readonly program: CliProgram };
    };

export interface GitHubInstallation {
  readonly owner: string;
  readonly organization: boolean;
  readonly id: number;
  readonly selection: "all" | "selected";
}

export interface ConnectorTool {
  readonly name: string;
  readonly description: string;
  readonly readOnly: boolean;
  readonly safe: boolean;
}

export interface Connector {
  readonly name: string;
  readonly preset: string | null;
  readonly enabled: boolean;
  readonly server: ServerView;
  readonly status: "disabled" | "connecting" | "connected" | "needs_sign_in" | "error";
  readonly error: string | null;
  readonly toolCount: number | null;
  readonly tools: readonly ConnectorTool[];
  readonly login: { readonly state: "pending" | "failed"; readonly url: string | null; readonly error: string | null; readonly attempt?: string; readonly phase?: "authorize" | "install"; readonly userCode?: string } | null;
  readonly health: ConnectorHealth;
}

export interface ToolError {
  readonly at: string;
  readonly tool: string;
  readonly message: string;
}

export interface ConnectorHealth {
  readonly checkedAt: string | null;
  readonly latencyMs: number | null;
  readonly toolErrors: readonly ToolError[];
}

export interface Overview {
  readonly redirectUrl: string;
  readonly presets: readonly Preset[];
  readonly connectors: readonly Connector[];
  /** Skydocked Home answered, so custom apps and command-line sign-ins are not available. */
  readonly viaHome?: boolean;
}

export type ServerInput =
  | { type: "stdio"; command: string; args: string[]; env: Record<string, string>; secretEnv: Record<string, string> }
  | {
      type: "http";
      url: string;
      auth: { type: "none" } | { type: "token"; header?: string; token: string } | { type: "oauth"; clientId?: string; clientSecret?: string; scope?: string };
    };
export type NewConnector = { preset: string; values: Record<string, string> } | { preset: string; cli: true } | { name: string; server: ServerInput };
export type ConnectorChange = { enabled: boolean } | { safe: Record<string, boolean> } | { token: string } | { defaultAccount: string };
