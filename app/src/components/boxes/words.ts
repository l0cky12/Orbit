import type { BoxHost, BoxState } from "../../core/boxes/types";

const STATES: Readonly<Record<BoxState, string>> = { starting: "Starting", running: "Running", unhealthy: "Not answering", stopped: "Stopped" };
export const badgeOf = (state: BoxState) => STATES[state];

export function noteOf({ status, platform }: BoxHost): string {
  if (status.state === "error") return `Not available: ${status.message}`;
  if (platform && platform !== "docker") return status.hasImage ? status.engine : "This host has no guest image yet.";
  if (!status.hasImage) return "Docker will download the configured image when you create a computer.";
  return `Docker ${status.engine}. ${status.phoneReady ? "Phones on your tailnet can connect." : "Only this computer can connect."}`;
}

export const canCreate = ({ status, platform }: BoxHost) => status.state === "ready" && (status.hasImage || !platform || platform === "docker");
