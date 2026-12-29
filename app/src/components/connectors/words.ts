import type { Connector, Preset, ServerInput, ServerView, TailnetAccount } from "../../core/connectors/types";

export function maskedEmail(login: string): string {
  const at = login.lastIndexOf("@");
  if (at < 0) return login;
  const prefix = Array.from(login.slice(0, at)).slice(0, -1).slice(0, 6).join("");
  return prefix + "*******" + login.slice(at);
}

export const LEGACY_WORKSPACE = "google-workspace";

export const oauthOf = (server: ServerView) => (server.type === "http" && server.auth.type === "oauth" ? server.auth : null);

export const usesToken = (server: ServerView) => "auth" in server && server.auth.type === "token";

/** The ID of the preset is also the name of its only connector. */
export const TAILNET = "tailscale";

export const tailnetsOf = (connector: Connector | undefined) => (connector?.server.type === "tailnet" ? connector.server.accounts : []);

const TAILNET_BADGES: Readonly<Record<TailnetAccount["status"], string>> = {
  off: "Turned off",
  signing_in: "Connecting...",
  connecting: "Connecting...",
  connected: "Connected",
  needs_sign_in: "Not connected",
  needs_approval: "Needs approval",
  error: "Error",
};
export const tailnetBadgeOf = ({ status }: TailnetAccount) => TAILNET_BADGES[status];

export function tailnetNoteOf({ tailnet, status, error }: TailnetAccount): string {
  if (status === "needs_approval") return `An admin of ${tailnet} must approve this device in the Tailscale admin console`;
  return error ?? `Personal · ${tailnet}`;
}

const tools = (count: number) => `${count} ${count === 1 ? "tool" : "tools"}`;

export function statusOf({ status, toolCount, server }: Connector): string {
  switch (status) {
    case "connected":
      return `Connected, ${tools(toolCount ?? 0)}`;
    case "connecting":
      return "Connecting";
    case "needs_sign_in":
      return usesToken(server) ? "Needs a new token" : "Needs you to sign in";
    case "disabled":
      return "Turned off";
    case "error":
      return "Could not connect";
  }
}

export const summaryOf = (connector: Connector) => [statusOf(connector), connector.error].filter(Boolean).join(": ");

const BADGES: Readonly<Record<Connector["status"], string>> = {
  connected: "Connected",
  connecting: "Connecting",
  needs_sign_in: "Needs sign-in",
  error: "Error",
  disabled: "Disabled",
};

export const badgeOf = ({ status, health }: Connector) =>
  status === "connected" && health.latencyMs !== null ? `${BADGES[status]}, ${health.latencyMs} ms` : BADGES[status];

export const clockOf = (at: string) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function noteOf(connector: Connector): string {
  const { status, toolCount, health } = connector;
  if (status !== "connected") return summaryOf(connector);
  return health.checkedAt ? `${tools(toolCount ?? 0)}, checked at ${clockOf(health.checkedAt)}` : tools(toolCount ?? 0);
}

export function titleOf({ name, preset }: Connector, presets: readonly Preset[]): string {
  const found = presets.find(({ id }) => id === preset);
  const service = found?.fields.flatMap(({ options }) => options ?? []).find(({ value }) => name.endsWith(`-${value}`));
  return service?.label ?? found?.label ?? name;
}

export function readPairs(text: string): Record<string, string> {
  return Object.fromEntries(
    readLines(text).map((line) => {
      const equals = line.indexOf("=");
      if (equals < 1) throw new Error(`Write "${line}" as NAME=value`);
      return [line.slice(0, equals).trim(), line.slice(equals + 1).trim()];
    }),
  );
}

export const readLines = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);

type HttpAuth = Extract<ServerInput, { type: "http" }>["auth"];
type AuthAnswers = Record<"headerKey" | "headerValue" | "clientId" | "clientSecret" | "scope", string>;

/** Without a header or a client ID, agentd finds out by itself whether the server needs a sign-in. */
export function readAuth({ headerKey, headerValue, clientId, clientSecret, scope }: AuthAnswers): HttpAuth {
  if (headerKey && clientId) throw new Error("Use an HTTP header or a client ID, not both.");
  if (clientId) return { type: "oauth", clientId, ...(clientSecret && { clientSecret }), ...(scope && { scope }) };
  if (!headerKey) return { type: "none" };
  if (headerKey.toLowerCase() !== "authorization") return { type: "token", header: headerKey, token: headerValue };
  const token = headerValue.replace(/^Bearer\s+/i, "");
  if (/\s/.test(token)) throw new Error("Skydocked can send only a Bearer token in the Authorization header.");
  return { type: "token", header: headerKey, token };
}
