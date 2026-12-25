import { useEffect, useRef, useState } from "react";
import { activeRun, isActive, runsOf } from "../../core/routines";
import { clock, timeLabel } from "../../core/text";
import type { Item, Routine, RoutineRun } from "../../core/types";
import { build } from "../../ui/build";
import { openDialog } from "../../ui/overlay-state";
import { core, native, useItems, useWorld } from "../../ui/session";
import { Content } from "../chat/Messages";
import { askRoutine } from "../dialogs/bot-dialogs";
import { ask } from "../dialogs/form";
import { Icon } from "../Icon";
import { outcomeLabels } from "./outcome-labels";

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
  return (
    <li className="setting-card run" data-run={run.id} data-outcome={run.outcome}>
      <div className="run-head">
        <button data-action="toggle-run" aria-expanded={open} onClick={() => setChosen(!open)}>
          <Icon name={open ? "chevronDown" : "chevronRight"} size={14} />
          <b>{timeLabel({ label: clock(run.startedAt), at: run.startedAt })}</b>
          <span role="status">{outcomeLabels[run.outcome]}</span>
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

const confirmDeleteRoutine = (botId: string, { id, title }: Routine) =>
  ask({
    title: `Delete ${title}?`,
    text: "Its run history goes too, and a run in progress is stopped. You can't undo this.",
    confirm: "Delete",
    danger: true,
    onSubmit: () => core.deleteRoutine({ botId, routineId: id }),
  });

function RoutinePage({ botId, routine, runId }: { botId: string; routine: Routine; runId: string | undefined }) {
  const runs = useWorld((world) => world.runs);
  const history = runsOf(runs, routine.id).toReversed();
  const wanted = history.find(({ id }) => id === runId) ?? history[0];
  return (
    <>
      <h2>{routine.title}</h2>
      <p className="routine-when">{routine.on ? routine.when : `Paused · ${routine.when}`}</p>
      <div className="routine-actions">
        <button
          className="pill is-solid"
          data-action="run-routine"
          disabled={activeRun(runs, routine.id) !== undefined}
          onClick={() => core.runRoutine({ botId, routineId: routine.id })}
        >
          Run now
        </button>
        <button
          className="pill is-quiet"
          data-action="pause-routine"
          onClick={() => core.saveRoutine({ botId, routine: { ...routine, on: !routine.on } })}
        >
          {routine.on ? "Pause" : "Resume"}
        </button>
        <button className="pill is-quiet" data-action="edit-this-routine" onClick={() => askRoutine(botId, routine)}>
          Edit
        </button>
        <button className="pill is-quiet" data-action="delete-routine" onClick={() => confirmDeleteRoutine(botId, routine)}>
          Delete
        </button>
      </div>
      <p className="fine">{build.routines.note}</p>
      <h3>History</h3>
      {history.length > 0 ? (
        <ol className="runs">
          {history.map((run) => (
            <Run key={run.id} run={run} wanted={run === wanted} />
          ))}
        </ol>
      ) : (
        <p className="routines-none">No runs yet</p>
      )}
    </>
  );
}

function Routines({ botId, first, runId }: { botId: string; first: string | undefined; runId: string | undefined }) {
  const routines = useWorld((world) => world.bots.find(({ id }) => id === botId)?.routines) ?? [];
  const runs = useWorld((world) => world.runs);
  const [chosen, setChosen] = useState(first);
  const nav = useRef<HTMLElement>(null);
  useEffect(() => nav.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus({ focusVisible: false }), []);
  const wanted = chosen && native ? native.routineId(chosen) : chosen;
  const shown = routines.find(({ id }) => id === wanted) ?? routines[0];
  const state = ({ id, on }: Routine) => {
    const active = activeRun(runs, id);
    return active ? outcomeLabels[active.outcome] : on ? "" : "Paused";
  };
  return (
    <>
      <nav className="settings-nav" aria-label="Routines" ref={nav}>
        {routines.map((routine) => (
          <button
            key={routine.id}
            data-page={routine.id}
            aria-current={routine === shown ? "page" : "false"}
            onClick={() => setChosen(routine.id)}
          >
            <Icon name="clock" size={17} />
            <span>
              <b>{routine.title}</b>
              <small>{state(routine)}</small>
            </span>
          </button>
        ))}
        <button className="pill is-quiet routines-new" data-action="new-routine" onClick={() => askRoutine(botId, undefined, setChosen)}>
          New routine
        </button>
      </nav>
      <div className="settings-page scrolls" tabIndex={-1}>
        {shown ? <RoutinePage key={shown.id} botId={botId} routine={shown} runId={runId} /> : <p className="routines-none">No routines yet</p>}
      </div>
    </>
  );
}

export const openRoutines = (botId: string, routineId?: string, runId?: string, onClose = () => {}) =>
  openDialog({
    className: "dialog-wide dialog-settings dialog-routines",
    label: "Routines",
    body: <Routines botId={botId} first={routineId} runId={runId} />,
    onClose,
  });
