import { isActive } from "../../core/routines";
import type { Routine, RoutineRun } from "../../core/types";

export function warningFor({ on, health, event, id }: Routine, runs: readonly RoutineRun[]) {
  if (!on || !health) return;
  const { incident, checkedAt, blockedBy, skipped } = health;
  const blocked = blockedBy && runs.find((run) => run.routineId === id && run.id === blockedBy && isActive(run));
  if (blocked) {
    return blocked.outcome === "waiting_approval"
      ? "A check was skipped while an earlier run waited for approval."
      : "A check was skipped because an earlier run is still active.";
  }
  if (incident && event) {
    const service = event.source.kind === "gmail" ? "Gmail" : "GitHub";
    if (incident === "reconnect") return "Gmail needs you to reconnect.";
    if (incident === "recovering") return `${service} responded. Waiting for one more successful check.`;
    const last = checkedAt ? ` Last success at ${new Date(checkedAt).toLocaleString()}.` : "";
    return `Checks for ${service} failed.${last}`;
  }
  if (skipped) return `The hourly limit skipped ${skipped.toLocaleString()} ${skipped === 1 ? "match" : "matches"}.`;
}
