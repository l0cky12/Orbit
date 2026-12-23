import { isNative } from "../../native/bridge";
import { agentdClient } from "./agentd";
import { sampleClient } from "./sample";

export interface PresetField {
  readonly name: string;
  readonly label: string;
  readonly help: string;
  readonly secret: boolean;
  readonly options?: readonly { readonly value: string; readonly label: string }[];
}
export interface Preset {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly setup: string;
  readonly setupUrl: string;
  readonly fields: readonly PresetField[];
}

export type ServerView =
  | { readonly type: "stdio"; readonly command: string; readonly args: readonly string[]; readonly env: readonly string[]; readonly secretEnv: readonly string[] }
  | {
      readonly type: "http";
      readonly url: string;
      readonly auth:
        | { readonly type: "none" }
        | { readonly type: "token"; readonly header: string; readonly hasToken: boolean }
        | { readonly type: "oauth"; readonly hasClient: boolean; readonly signedIn: boolean };
    };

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
  readonly login: { readonly state: "pending" | "failed"; readonly url: string | null; readonly error: string | null } | null;
}

export interface Overview {
  readonly redirectUrl: string;
  readonly presets: readonly Preset[];
  readonly connectors: readonly Connector[];
}

export type ServerInput =
  | { type: "stdio"; command: string; args: string[]; env: Record<string, string>; secretEnv: Record<string, string> }
  | {
      type: "http";
      url: string;
      auth: { type: "none" } | { type: "token"; header?: string; token: string } | { type: "oauth"; clientId?: string; clientSecret?: string; scope?: string };
    };
export type NewConnector = { preset: string; values: Record<string, string> } | { name: string; server: ServerInput };
export type ConnectorChange = { enabled: boolean } | { safeTools: string[] };

/** The desktop app will add a third client once src-tauri can pass these calls to agentd. */
export interface ConnectorsClient {
  overview(): Promise<Overview>;
  add(connector: NewConnector): Promise<Connector>;
  update(name: string, change: ConnectorChange): Promise<Connector>;
  remove(name: string): Promise<void>;
  startLogin(name: string): Promise<Connector>;
  finishLogin(name: string, callbackUrl: string): Promise<Connector>;
  cancelLogin(name: string): Promise<Connector>;
}

export const isSimulated = !isNative && !new URLSearchParams(location.search).has("agentd");

function chooseClient(): ConnectorsClient | null {
  if (isNative) return null;
  return isSimulated ? sampleClient() : agentdClient();
}

export const client = chooseClient();
