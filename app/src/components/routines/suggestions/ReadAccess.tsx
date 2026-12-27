import { useEffect, useState } from "react";
import type { Routine } from "../../../core/types";
import { shell, troubleOf } from "../../../native/bridge";
import type { RoutineReadAccess, RoutineReadDetails } from "../../../native/routine-offer";
import "./suggestion.css";

const SOURCE = { tasks: "Google Tasks", calendar: "Google Calendar" };

export function ReadDetails({ read }: { read: RoutineReadDetails }) {
  const tasks = read.service === "tasks";
  const items = read.limit === 1 ? (tasks ? "open task" : "event") : (tasks ? "open tasks" : "events");
  return (
    <div className="routine-suggestion-details">
      <dl>
        <div><dt>Source</dt><dd>{SOURCE[read.service]} · {read.account}</dd></div>
        <div><dt>{tasks ? "Task list" : "Calendar"}</dt><dd>{read.source}</dd></div>
        <div><dt>Reads</dt><dd>Up to {read.limit} {items}{!tasks && ` today in ${read.timezone}`}</dd></div>
        <div><dt>Scheduled model</dt><dd>{read.provider} · {read.model}</dd></div>
        <div><dt>Permitted tool</dt><dd><code>{read.tool}</code></dd></div>
        <div><dt>Approval</dt><dd>{read.approval === "ask" ? "Ask before using this tool" : "Allow this tool without asking"}</dd></div>
      </dl>
      <p className="fine">Scheduled runs count toward your model usage. Your provider’s usual charges apply.</p>
    </div>
  );
}

type Access =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; access: RoutineReadAccess }
  | { state: "updating"; access: RoutineReadAccess }
  | { state: "updated"; access: RoutineReadAccess };

export function useReadAccess(routine: Routine | undefined, saving: boolean) {
  const id = routine?.restrictedRead ? routine.id : undefined;
  const revision = routine?.updatedAt;
  const [view, setView] = useState<Access>({ state: "loading" });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    shell.routineReadAccess(id).then((access) => {
      if (cancelled) return;
      if (revision && revision !== access.updatedAt) {
        setView({ state: "error", message: "This routine changed on another device. Reopen it to review the latest version." });
      } else setView({ state: "ready", access });
    }, (error: unknown) => {
      if (!cancelled) setView({ state: "error", message: troubleOf(error) });
    });
    return () => { cancelled = true; };
  }, [id, revision, retry]);

  if (!id) return null;
  const refresh = () => {
    setView({ state: "loading" });
    setRetry((n) => n + 1);
  };
  const update = async (access: RoutineReadAccess) => {
    if (saving || view.state !== "ready" || access.state !== "changed") return;
    setView({ state: "updating", access });
    try {
      setView({ state: "updated", access: await shell.routineReadAccess(id, access.review) });
    } catch (error) {
      setView({ state: "error", message: troubleOf(error) });
    }
  };
  const problem = (message: string) => (
    <div className="routine-read-access">
      <p role="status">{message}</p>
      <button type="button" className="pill is-quiet" disabled={saving} onClick={refresh}>Check again</button>
    </div>
  );
  const details = () => {
    if (view.state === "loading") return <p role="status">Checking Google access…</p>;
    if (view.state === "error") return problem(view.message);
    const { access } = view;
    if (access.state === "unavailable") return problem(access.reason);
    return (
      <div className="routine-read-access">
        <p>{access.state === "changed" ? "Your Google connection or model settings changed. Review what this routine can read." : "Editing the instructions won’t change what this routine can read."}</p>
        <ReadDetails read={access.read} />
        {access.state === "changed" && <>
          <p>Updating access pauses this routine until you choose Resume.</p>
          <button type="button" className="pill is-quiet" onClick={() => void update(access)} disabled={saving || view.state === "updating"}>
            {view.state === "updating" ? "Updating…" : "Update access"}
          </button>
        </>}
        {view.state === "updated" && <p role="status">Access updated. The routine is paused. Save any other edits separately.</p>}
      </div>
    );
  };
  return { details: details(), updating: view.state === "updating", updatedAt: view.state === "updated" ? view.access.updatedAt : undefined };
}
