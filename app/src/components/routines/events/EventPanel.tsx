import type { EventRoutine, Poll } from "../../../core/triggers/types";
import type { RoutineRun } from "../../../core/types";
import { EventList } from "./EventList";
import { HookCard } from "./HookCard";
import { checkedText } from "./log";
import { useEventLog } from "./state";

const SERVICES = { github: "GitHub", gmail: "Gmail" } as const;

function PollCard({ service, poll }: { service: string; poll: Poll }) {
  return (
    <section className="event-poll">
      <h3>{service}</h3>
      <div className="setting-card">
        <div className="setting-row">
          <span>
            <b>{`Skydocked looks at ${service} about once a minute`}</b>
            <small>{checkedText(poll)}</small>
          </span>
        </div>
      </div>
      {poll.problem !== null && <p className="event-problem" role="alert">{poll.problem}</p>}
    </section>
  );
}

interface EventPanelProps {
  routine: EventRoutine;
  history: readonly RoutineRun[];
  onOpenRun: (runId: string) => void;
}

/** Where a routine that events start gets them from, and every event it has seen. It reads agentd every 5 seconds. */
export function EventPanel({ routine, history, onOpenRun }: EventPanelProps) {
  const { log, trouble, refresh } = useEventLog(routine);
  const { kind } = routine.event.source;
  return (
    <div className="event-panel">
      {log?.hook && <HookCard routineId={routine.id} hook={log.hook} onChanged={refresh} />}
      {log?.poll && kind !== "webhook" && <PollCard service={SERVICES[kind]} poll={log.poll} />}
      {trouble !== null && <p className="event-problem" role="alert">{trouble}</p>}
      <h3>Event log</h3>
      {log ? <EventList events={log.events} history={history} onOpenRun={onOpenRun} /> : trouble === null && <p className="routines-none" role="status">Loading</p>}
    </div>
  );
}
