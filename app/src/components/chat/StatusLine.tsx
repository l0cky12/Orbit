import { runsOfBot } from "../../core/activity";
import { isActive, isWaiting } from "../../core/routines";
import type { Bot, RoutineRun, Status } from "../../core/types";
import { core, native, useItems, useStatus, useView, useWorld } from "../../ui/session";
import { Avatar } from "../Avatar";
import { Icon } from "../Icon";
import { stopReading, toggleReading } from "./reading";

const WAITING: Status = { state: "idle", label: "Waiting for your approval" };

const statusOfRun = ({ outcome }: RoutineRun, title: string): Status =>
  outcome === "waiting_approval"
    ? { state: "idle", label: `${title} is waiting for your approval` }
    : { state: "working", label: `Running ${title}` };

export function StatusLine({ bot }: { bot: Bot }) {
  const status = useStatus(bot.id);
  const waiting = isWaiting(useItems(bot.id));
  const turn = status ?? (waiting ? WAITING : undefined);
  const chat = Boolean(native && turn);
  const run = useWorld((world) => runsOfBot(bot, world.runs).find(isActive));
  const routine = bot.routines.find(({ id }) => id === run?.routineId);
  const shown = turn
    ? { status: turn, stop: "Stop", target: bot.id }
    : run && routine && { status: statusOfRun(run, routine.title), stop: `Stop ${routine.title}`, target: run.id };
  const reading = useView((v) => v.reading);
  const face = reading ? (reading.paused ? "idle" : "speaking") : shown?.status.state;
  /* The request itself is announced, so this label would say it twice. */
  const isTold = !reading && shown?.status === WAITING;
  return (
    <div className={face ? "status is-entering" : "status"} id="status" aria-live={isTold ? "off" : "polite"}>
      {face && (
        <span className="status-face">
          <Avatar bot={bot} size="22px" state={face} key={bot.id} />
        </span>
      )}
      {shown && !(chat && reading) && <span className="status-label shimmer">{shown.status.label}</span>}
      {shown && !chat && (
        <button
          className="mini status-stop"
          data-action="stop"
          aria-label={shown.stop}
          onKeyDown={(event) => event.repeat && event.preventDefault()}
          onClick={({ detail }) => detail < 2 && core.stop(shown.target)}
        >
          <Icon name="stop" size={12} />
        </button>
      )}
      {reading && (
        <>
          <span className="status-label">{reading.started ? "Reading aloud" : "Preparing the voice"}</span>
          <button className="mini" data-action="read-pause" onClick={toggleReading}>{reading.paused ? "Resume" : "Pause"}</button>
          <button className="mini" data-action="read-stop" aria-label="Stop reading" onClick={stopReading}>Stop</button>
        </>
      )}
    </div>
  );
}
