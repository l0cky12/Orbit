import type { Box, BoxHost } from "../../core/boxes/types";

/** agentd gives a reason only when setup went wrong. */
export const hasFailed = ({ state, detail }: Box) => state === "unhealthy" && detail !== undefined;

export function badgeOf(box: Box): string {
  if (box.conflict) return "Assignment conflict";
  if (hasFailed(box)) return "Setup failed";
  return { starting: "Starting", running: "Running", unhealthy: "Not answering", stopped: "Stopped" }[box.state];
}

export function noteOf({ status, platform = "docker" }: BoxHost, inHome = false): string {
  if (status.state === "error") return `${status.kind === "image_missing" ? "Missing image" : "Unavailable"}: ${status.message}`;
  if (platform !== "docker") return status.hasImage ? "Each computer is a VM of its own." : "The image was not found on this host.";
  if (!status.hasImage) return `Docker ${status.engine}. It downloads the desktop image with your first computer.`;
  if (inHome) return `Docker ${status.engine}. The Home server manages this host.`;
  return `Docker ${status.engine}. ${status.phoneReady ? "Phones on your tailnet can connect." : "Only this PC can connect."}`;
}

export const canCreate = ({ status, platform = "docker" }: BoxHost) => status.state === "ready" && (status.hasImage || platform === "docker");
