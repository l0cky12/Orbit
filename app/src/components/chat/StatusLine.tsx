import type { Bot } from "../../core/types";
import { core, useStatus, useView } from "../../ui/session";
import { Avatar } from "../Avatar";
import { Icon } from "../Icon";
import { stopReading, toggleReading } from "./reading";

/** What the Bot is doing. Reading aloud comes first, because the user started it. */
export function StatusLine({ bot }: { bot: Bot }) {
  const status = useStatus(bot.id);
  const reading = useView((v) => v.reading);
  const face = reading ? (reading.paused ? "idle" : "speaking") : status?.state;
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
      ) : status && (
        <>
          <span className="status-label shimmer">{status.label}</span>
          <button className="mini status-stop" data-action="stop" aria-label="Stop" onClick={() => core.stop(bot.id)}>
            <Icon name="stop" size={12} />
          </button>
        </>
      )}
    </div>
  );
}
