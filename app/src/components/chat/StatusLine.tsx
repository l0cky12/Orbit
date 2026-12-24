import { runsOfBot } from "../../core/activity";
import { isActive } from "../../core/routines";
import type { Bot, RoutineRun, Status } from "../../core/types";
import { core, useStatus, useView, useWorld } from "../../ui/session";
import { Avatar } from "../Avatar";
import { Icon } from "../Icon";
import { stopReading, toggleReading } from "./reading";

const statusOfRun = ({ outcome }: RoutineRun, title: string): Status =>
  outcome === "waiting_approval"
    ? { state: "idle", label: `${title} is waiting for your approval` }
    : { state: "working", label: `Running ${title}` };

export function StatusLine({ bot }: { bot: Bot }) {
  const turn = useStatus(bot.id);
  const run = useWorld((world) => runsOfBot(bot, world.runs).find(isActive));
  const routine = bot.routines.find(({ id }) => id === run?.routineId);
  const shown = turn
    ? { status: turn, stop: "Stop", target: bot.id }
    : run && routine && { status: statusOfRun(run, routine.title), stop: `Stop ${routine.title}`, target: run.id };
  const reading = useView((v) => v.reading);
  const face = reading ? (reading.paused ? "idle" : "speaking") : shown?.status.state;
  return (
    <div className={face ? "status is-entering" : "status"} id="status" aria-live="polite">
      {face && (
        <span className="status-face">
          <Avatar bot={bot} size="22px" state={face} key={bot.id} />
        </span>
      )}
      {reading ? (
        <>
          <span className="status-label">Reading aloud, simulated without sound</span>
          <button className="mini" data-action="read-pause" onClick={toggleReading}>{reading.paused ? "Resume" : "Pause"}</button>
          <button className="mini" data-action="read-stop" onClick={stopReading}>Stop</button>
        </>
      ) : shown && (
        <>
          <span className="status-label shimmer">{shown.status.label}</span>
          <button className="mini status-stop" data-action="stop" aria-label={shown.stop} onClick={({ detail }) => detail < 2 && core.stop(shown.target)}>
            <Icon name="stop" size={12} />
          </button>
        </>
      )}
    </div>
  );
}
