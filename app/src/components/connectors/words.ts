import type { Connector, Preset, ServerView, TailnetAccount } from "../../core/connectors/types";
import type { IconName } from "../../lib/icon-paths";

export const LEGACY_WORKSPACE = "google-workspace";

const PRESET_ICONS: Readonly<Record<string, IconName>> = { github: "folderPlus", [LEGACY_WORKSPACE]: "mail", vercel: "globe", tailscale: "tailscale" };

export const iconOf = (preset: string | null): IconName => (preset && PRESET_ICONS[preset]) || "terminal";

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
