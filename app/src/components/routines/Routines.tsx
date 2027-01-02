import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isNative, troubleOf } from "../../native/bridge";
import { activeRun, historyOf } from "../../core/routines";
import { clock, timeLabel } from "../../core/text";
import type { Bot, Routine } from "../../core/types";
import { toggleRoutine } from "../../ui/actions";
import { build } from "../../ui/build";
import { openDialog, toast } from "../../ui/overlay-state";
import { core, mode, useWorld } from "../../ui/session";
import { fitComposer } from "../chat/fit-composer";
import { openApps } from "../dialogs/apps";
import { askRoutine } from "../dialogs/bot-dialogs";
import { SubmitForm } from "../dialogs/form";
import { Icon } from "../Icon";
import { triggers } from "./events/client";
import { warningFor } from "./health";
import { EventPanel } from "./events/EventPanel";
import { outcomeLabels } from "./outcome-labels";
import { RoutineHost } from "./RoutineHost";
import { RunHistory } from "./RunHistory";
import { runNow, type RunNow } from "./run-now";

const NOTICES = {
  started: "Run started. It is at the top of the history.",
  busy: "The last run is still going, so Skydocked did not start another. Wait for it to end, or stop it, then try again.",
} satisfies Record<RunNow, string>;

export const confirmDeleteRoutine = (botId: string, { id, title, updatedAt }: Routine, onDeleted?: () => void) =>
  openDialog({
    className: "dialog-small routine-delete",
    title: `Delete “${title}”`,
    body: (
      <SubmitForm confirm="Delete" busyLabel="Deleting…" danger lockFields troubleClass="routine-error"
        submit={async () => {
          await core.deleteRoutine({ botId, routineId: id, baseUpdatedAt: updatedAt });
          onDeleted?.();
        }}>
        <p>This deletes the routine and its history and stops all runs. This can't be undone.</p>
      </SubmitForm>
    ),
  });

export function RoutineHealthNotice({ bot }: { bot: Bot }) {
  const runs = useWorld((world) => world.runs);
  const warnings = bot.routines.map((routine) => {
    const text = warningFor(routine, runs);
    return text && (
      <div className="setting-card routine-warning" key={routine.id}>
        <span>{routine.title}. {text}</span>
        <button className="pill is-quiet" onClick={() => openRoutines(bot.id, routine.id, routine.health?.blockedBy ?? undefined)}>
          Review
        </button>
      </div>
    );
  }).filter(Boolean);
  useLayoutEffect(fitComposer, [bot.routines, runs]);
  return warnings.length ? <div className="routine-warnings" role="status">{warnings}</div> : null;
}

function Skipped({ routine }: { routine: Routine }) {
  const [saving, setSaving] = useState(false);
  const { health } = routine;
  if (!health?.skipped) return null;
  const review = async () => {
    setSaving(true);
    try {
      await triggers.reviewSkipped(routine.id, health.through);
    } catch (error) {
      toast(troubleOf(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="setting-card routine-warning">
      <span>
        The hourly limit skipped {health.skipped.toLocaleString()} {health.skipped === 1 ? "match" : "matches"}.
        {routine.event && ' Choose "At limit" in the event log to see recent skips.'} Skydocked won't replay them.
      </span>
      <button className="pill is-quiet" disabled={saving} onClick={review}>Mark reviewed</button>
    </div>
  );
}

function RoutinePage({ botId, routine, runId }: { botId: string; routine: Routine; runId: string | undefined }) {
  const localTrigger = mode.kind === "home" && !!routine.event;
  const runs = useWorld((world) => world.runs);
  const checks = historyOf(runs, routine.id);
  const last = checks[0];
  const warning = warningFor(routine, checks);
  const [notice, setNotice] = useState<RunNow>();
  const [opened, setOpened] = useState({ runId, times: 0 });
  const attempts = useRef(0);
  const history = useRef<HTMLHeadingElement>(null);
  const openRun = (id: string) => {
    setOpened(({ times }) => ({ runId: id, times: times + 1 }));
    history.current?.focus({ preventScroll: true });
    history.current?.scrollIntoView({ block: "start" });
  };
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
      <dl className="routine-checks">
        <dt>Last check</dt><dd>{last ? new Date(last.startedAt).toLocaleString() : "No checks yet"}</dd>
        <dt>Next check</dt><dd>{!routine.on ? "Paused" : routine.event ? "On the next matching event" : routine.nextRunAt ? new Date(routine.nextRunAt).toLocaleString() : "On schedule"}</dd>
        {routine.changeAlerts && <><dt>Comparison value</dt><dd>{routine.comparisonValue ?? "Waiting for a successful reply"}</dd></>}
      </dl>
      {warning && routine.health?.incident && (
        <div className="setting-card routine-warning">
          <span>{warning}</span>
          {routine.event?.source.kind === "gmail" && routine.health.incident !== "recovering" && (
            <button className="pill is-quiet" onClick={openApps}>Connect apps</button>
          )}
        </div>
      )}
      <Skipped routine={routine} />
      {routine.on && !localTrigger && <p className="routine-paused">Pause stops scheduled and event-triggered checks. Run now and pending decisions stay available.</p>}
      {!routine.on && (
        <p className="routine-paused">
          {localTrigger
            ? "Event triggers stay on the original computer. Use Run now, or edit this routine to choose a schedule."
            : routine.event ? "It does not start on events until you resume it. Run now still works." : "It does not run on its schedule until you resume it. Run now still works."}
        </p>
      )}
      {isNative && <RoutineHost />}
      <div className="routine-actions">
        <button className="pill is-solid" data-action="run-routine" onClick={start}>
          Run now
        </button>
        {!localTrigger && <button
          className="pill is-quiet"
          data-action="pause-routine"
          onClick={() => void toggleRoutine(botId, routine)}
        >
          {routine.on ? "Pause" : "Resume"}
        </button>}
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
      {!isNative && <p className="fine">{build.routines.note}</p>}
      {routine.event && !localTrigger && <EventPanel routine={{ id: routine.id, event: routine.event }} history={checks} onOpenRun={openRun} />}
      <h3 ref={history} tabIndex={-1}>History</h3>
      <RunHistory history={checks} runId={opened.runId} times={opened.times} />
    </>
  );
}

function Routines({ botId, first, runId }: { botId: string; first: string | undefined; runId: string | undefined }) {
  const routines = useWorld((world) => world.bots.find(({ id }) => id === botId)?.routines) ?? [];
  const runs = useWorld((world) => world.runs);
  const [chosen, setChosen] = useState(first);
  const nav = useRef<HTMLElement>(null);
  useEffect(() => nav.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus({ focusVisible: false }), []);
  const shown = routines.find(({ id }) => id === chosen) ?? routines[0];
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
