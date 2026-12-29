import { useEffect, useSyncExternalStore } from "react";
import { useIsReachable } from "../../native/desktop";
import { providers, useProviders } from "../../ui/models";
import { home, mode } from "../../ui/session";

const noSync = () => () => {};
const offline = () => home?.status.get().state === "offline";

export function RoutineHost() {
  const reachable = useIsReachable();
  const disconnected = useSyncExternalStore(home?.status.subscribe ?? noSync, offline, offline);
  const { overview, checkedAt, checking, trouble } = useProviders();
  const shared = mode.kind === "home" ? mode : null;
  useEffect(() => {
    if (!reachable) return;
    const check = () => void providers.load();
    check();
    window.addEventListener("focus", check);
    window.addEventListener("online", check);
    window.addEventListener("offline", check);
    return () => {
      window.removeEventListener("focus", check);
      window.removeEventListener("online", check);
      window.removeEventListener("offline", check);
    };
  }, [reachable]);
  const provider = overview?.configured;
  return (
    <div className="routine-paused routine-host">
      <strong>{shared ? `Skydocked Home · ${shared.account.email} · ${shared.server}` : "This computer"}</strong>
      <p role="status">
        {!reachable ? "Disconnected · Details may be stale" : trouble ? "Check failed · Details may be stale" : checking || !checkedAt ? "Checking…" : "Connected"}
        {disconnected && " · Home profile may be stale"}
        {checkedAt && ` · Last host check ${new Date(checkedAt).toLocaleString()}`}
        {" · Provider: "}{provider ? [provider.provider, provider.model].filter(Boolean).join(" / ") : "Unknown"}
      </p>
      <p>{shared
        ? "Your private box can run while this computer sleeps or is off. Hosting charges may apply."
        : "Sleep or shutdown stops local checks. Keep this computer awake and agentd running."}
        {" "}Your provider may charge for each run, including Run now.
      </p>
      <details>
        <summary>Check iPhone pairing</summary>
        <p>{shared ? "Sign in to the same Skydocked Home account on your iPhone." : "Connect your iPhone to this computer’s relay."}
          {" "}Open Routines on both devices. Run a harmless check once with Run now, then compare its time and reply on the phone before choosing Resume.
        </p>
      </details>
    </div>
  );
}
