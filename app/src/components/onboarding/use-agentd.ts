import { isNative, type AgentdState } from "../../native/bridge";
import { useDesktopStatus } from "../../native/desktop";

const SIMULATED: AgentdState = { state: "connected", url: "" };
const CONNECTING: AgentdState = { state: "connecting" };

export function useAgentd(): AgentdState {
  const status = useDesktopStatus();
  return isNative ? status?.agentd ?? CONNECTING : SIMULATED;
}
