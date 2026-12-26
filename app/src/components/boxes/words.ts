import type { BoxHost, BoxState } from "../../core/boxes/types";

const STATES: Readonly<Record<BoxState, string>> = { starting: "Starting", running: "Running", unhealthy: "Not answering", stopped: "Stopped" };
export const badgeOf = (state: BoxState) => STATES[state];

export function noteOf({ status }: BoxHost): string {
  if (status.state === "error") return `Not available: ${status.message}`;
  if (!status.hasImage) return "This host has no box image yet. Run scripts/proxmox-box-host.sh on it, then come back.";
  return `Docker ${status.engine}. ${status.phoneReady ? "Phones on your tailnet can connect." : "Only this computer can connect."}`;
}

export const canCreate = ({ status }: BoxHost) => status.state === "ready" && status.hasImage;
