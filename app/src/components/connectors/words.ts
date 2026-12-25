import type { Connector, Preset, ServerView } from "../../core/connectors/types";
import type { IconName } from "../../lib/icon-paths";

const PRESET_ICONS: Readonly<Record<string, IconName>> = { github: "folderPlus", "google-workspace": "mail", vercel: "globe", tailscale: "shield" };

export const iconOf = (preset: string | null): IconName => (preset && PRESET_ICONS[preset]) || "terminal";

export const oauthOf = (server: ServerView) => (server.type === "http" && server.auth.type === "oauth" ? server.auth : null);

export const usesToken = (server: ServerView) => server.type !== "stdio" && server.auth.type === "token";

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
