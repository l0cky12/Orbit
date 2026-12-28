import { useState } from "react";
import { outcomeWords } from "../../../core/triggers/words";
import type { LoggedEvent } from "../../../core/triggers/types";
import type { RoutineRun } from "../../../core/types";
import { Icon } from "../../Icon";
import { inView, payloadText, runOf, summaryOfEvent, timeOfEvent, VIEWS, viewLabels, type View } from "./log";

const PAGE = 25;

interface EventItemProps {
  event: LoggedEvent;
  run: RoutineRun | undefined;
  onOpenRun: (runId: string) => void;
}

function EventItem({ event, run, onOpenRun }: EventItemProps) {
  const [open, setOpen] = useState(false);
  const received = new Date(event.receivedAt);
  return (
    <li className="setting-card event" data-event={event.id} data-outcome={event.outcome}>
      <div className="run-head">
        <button data-action="toggle-event" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name={open ? "chevronDown" : "chevronRight"} size={14} />
          <span className="run-text">
            <span className="run-when">
              <time dateTime={received.toISOString()} title={received.toLocaleString()}>{timeOfEvent(event)}</time>
              <span className="run-trigger">{event.type}</span>
            </span>
            <span className="run-summary">{summaryOfEvent(event)}</span>
          </span>
          <span className="run-outcome">{outcomeWords[event.outcome]}</span>
        </button>
        {run && (
          <button className="pill is-quiet" data-action="open-event-run" onClick={() => onOpenRun(run.id)}>
            Open run
          </button>
        )}
      </div>
      {open && (
        <div className="event-body">
          {event.payload === null
            ? <p className="fine">Skydocked did not keep what this event carried, because it was too large.</p>
            : <pre className="event-payload" tabIndex={0} aria-label="What the event carried">{payloadText(event.payload)}</pre>}
        </div>
      )}
    </li>
  );
}

interface EventListProps {
  events: readonly LoggedEvent[];
  history: readonly RoutineRun[];
  onOpenRun: (runId: string) => void;
}

/** The events of a routine, newest first. Everything an outside sender wrote is shown as text. */
export function EventList({ events, history, onOpenRun }: EventListProps) {
  const [view, setView] = useState<View>("all");
  const [shown, setShown] = useState(PAGE);
  const matching = inView(events, view);
  const visible = matching.slice(0, shown);
  const older = matching.length - visible.length;
  return (
    <>
      <div className="event-view" role="radiogroup" aria-label="Show events">
        {VIEWS.map((each) => (
          <label key={each}>
            <input type="radio" name="event-view" value={each} checked={each === view} onChange={() => setView(each)} />
            {viewLabels[each]}
          </label>
        ))}
      </div>
      {matching.length === 0 ? (
        <p className="routines-none" role="status">{events.length === 0 ? "No events yet" : "No events here"}</p>
      ) : (
        <ol className="runs events">
          {visible.map((event) => (
            <EventItem key={event.id} event={event} run={runOf(event, history)} onOpenRun={onOpenRun} />
          ))}
        </ol>
      )}
      {older > 0 && (
        <button className="pill is-quiet runs-older" data-action="older-events" onClick={() => setShown(visible.length + PAGE)}>
          Show {Math.min(older, PAGE)} older {older === 1 ? "event" : "events"}
        </button>
      )}
    </>
  );
}
