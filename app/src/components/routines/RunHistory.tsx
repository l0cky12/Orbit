import { useEffect, useState } from "react";
import { isActive, runsInView, summaryOf } from "../../core/routines";
import { clock, timeLabel } from "../../core/text";
import type { Item, RoutineRun } from "../../core/types";
import { core, native, useItems } from "../../ui/session";
import { Content } from "../chat/Messages";
import { Icon } from "../Icon";
import { outcomeLabels, triggerLabels } from "./outcome-labels";

const PAGE = 10;

const RunItem = ({ item, runId }: { item: Item; runId: string }) =>
  item.kind === "time" || item.kind === "note" || item.kind === "event" ? (
    <div className="msg-note">{item.kind === "event" ? item.lead : item.label}</div>
  ) : (
    <div className="msg" data-kind={item.kind}>
      <div className="msg-body">
        <Content item={item} botId={runId} />
      </div>
    </div>
  );

function Run({ run, wanted }: { run: RoutineRun; wanted: boolean }) {
  const items = useItems(run.id);
  const [chosen, setChosen] = useState<boolean>();
  const open = chosen ?? wanted;
  useEffect(() => {
    if (open) native?.openRun(run.id);
  }, [open, run.id]);
  const started = new Date(run.startedAt);
  return (
    <li className="setting-card run" data-run={run.id} data-outcome={run.outcome}>
      <div className="run-head">
        <button data-action="toggle-run" aria-expanded={open} onClick={() => setChosen(!open)}>
          <Icon name={open ? "chevronDown" : "chevronRight"} size={14} />
          <span className="run-text">
            <span className="run-when">
              <time dateTime={started.toISOString()} title={started.toLocaleString()}>
                {timeLabel({ label: clock(run.startedAt), at: run.startedAt })}
              </time>
              {run.trigger && <span className="run-trigger">{triggerLabels[run.trigger]}</span>}
            </span>
            <span className="run-summary">{summaryOf(run, items)}</span>
          </span>
          <span className="run-outcome" role="status">{outcomeLabels[run.outcome]}</span>
        </button>
        {isActive(run) && (
          <button className="pill is-quiet" data-action="stop-run" onClick={() => core.stop(run.id)}>
            <Icon name="stop" size={12} />
            Stop
          </button>
        )}
      </div>
      {open && items.length > 0 && (
        <div className="run-items">
          {items.map((item) => (
            <RunItem key={item.id} item={item} runId={run.id} />
          ))}
        </div>
      )}
    </li>
  );
}

/** The runs of one routine, newest first. A run that was asked for opens, and opens again when `times` grows. */
export function RunHistory({ history, runId, times }: { history: readonly RoutineRun[]; runId: string | undefined; times: number }) {
  const [shown, setShown] = useState(PAGE);
  if (history.length === 0) return <p className="routines-none">No runs yet</p>;
  const wanted = history.find(({ id }) => id === runId) ?? history[0];
  const visible = runsInView(history, runId, shown);
  const older = history.length - visible.length;
  return (
    <>
      <ol className="runs">
        {visible.map((run) => (
          <Run key={run.id === runId ? `${run.id}:${times}` : run.id} run={run} wanted={run === wanted} />
        ))}
      </ol>
      {older > 0 && (
        <button className="pill is-quiet runs-older" data-action="older-runs" onClick={() => setShown(visible.length + PAGE)}>
          Show {Math.min(older, PAGE)} older {older === 1 ? "run" : "runs"}
        </button>
      )}
    </>
  );
}
