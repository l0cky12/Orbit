import { useEffect, useRef, useState } from "react";
import { troubleOf } from "../../native/bridge";
import { activeRun, historyOf } from "../../core/routines";
import { clock, timeLabel } from "../../core/text";
import type { Routine } from "../../core/types";
import { build } from "../../ui/build";
import { openDialog, toast } from "../../ui/overlay-state";
import { core, native, useWorld } from "../../ui/session";
import { askRoutine } from "../dialogs/bot-dialogs";
import { ask } from "../dialogs/form";
import { Icon } from "../Icon";
import { outcomeLabels } from "./outcome-labels";
import { RunHistory } from "./RunHistory";
import { runNow, type RunNow } from "./run-now";

const NOTICES = {
  started: "Run started. It is at the top of the history.",
  busy: "The last run is still going, so Orbit did not start another. Wait for it to end, or stop it, then try again.",
} satisfies Record<RunNow, string>;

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
  const [notice, setNotice] = useState<RunNow>();
  const attempts = useRef(0);
  const start = () => {
    const attempt = ++attempts.current;
    setNotice(undefined);
    runNow(runs, botId, routine.id).then(
      (answer) => attempt === attempts.current && setNotice(answer),
      (error: unknown) => toast(troubleOf(error)),
    );
  };
  return (
    <>
      <h2>{routine.title}</h2>
      <p className="routine-when">{routine.on ? routine.when : `Paused · ${routine.when}`}</p>
      {!routine.on && <p className="routine-paused">It does not run on its schedule until you resume it. Run now still works.</p>}
      <div className="routine-actions">
        <button className="pill is-solid" data-action="run-routine" onClick={start}>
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
      <p className="routine-notice" role="status" data-notice={notice}>
        {notice && NOTICES[notice]}
      </p>
      <p className="fine">{build.routines.note}</p>
      <h3>History</h3>
      <RunHistory history={historyOf(runs, routine.id)} runId={runId} />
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
    const [last] = historyOf(runs, id);
    if (active) return outcomeLabels[active.outcome];
    if (!on) return "Paused";
    return last ? `${outcomeLabels[last.outcome]} · ${timeLabel({ label: clock(last.startedAt), at: last.startedAt })}` : "";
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
