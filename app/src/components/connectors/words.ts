import type { IconName } from "../../lib/icon-paths";
import type { Connector, Preset, ServerView } from "./client";

const PRESET_ICONS: Readonly<Record<string, IconName>> = { github: "folderPlus", tailscale: "globe", "google-workspace": "mail" };

export const iconOf = (preset: string | null): IconName => (preset && PRESET_ICONS[preset]) || "terminal";

export const oauthOf = (server: ServerView) => (server.type === "http" && server.auth.type === "oauth" ? server.auth : null);

const tools = (count: number) => `${count} ${count === 1 ? "tool" : "tools"}`;

export function statusOf({ status, toolCount }: Connector): string {
  switch (status) {
    case "connected":
      return `Connected, ${tools(toolCount ?? 0)}`;
    case "connecting":
      return "Connecting";
    case "needs_sign_in":
      return "Needs you to sign in";
    case "disabled":
      return "Turned off";
    case "error":
      return "Could not connect";
  }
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
