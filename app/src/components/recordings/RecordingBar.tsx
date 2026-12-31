import { useEffect, useState } from "react";
import { clockOf } from "../../core/meeting-report";
import type { Meeting } from "../../core/recordings";
import { cx } from "../../lib/cx";
import { focusComposer } from "../../ui/actions";
import { Icon } from "../Icon";
import { Switch } from "../Switch";
import { hasRecordings } from "./client";
import { change, overview } from "./state";
import "./recordings.css";

/** In every chat and room, because one computer records one call at a time and it must never be hidden. */
export const RecordingBar = () => hasRecordings && <ActiveRecording />;

function ActiveRecording() {
  overview.usePolling();
  const active = overview.useValue((value) => value?.active ?? null);
  return active && <Bar meeting={active} />;
}

const TITLES = { starting: "Starting the recording…", recording: "Recording", stopping: "Saving the last words…" } as const;
const titleOf = ({ state }: Meeting) => (state === "starting" || state === "stopping" ? TITLES[state] : TITLES.recording);

const audienceOf = ({ isLocal, provider }: Meeting) =>
  isLocal ? "The transcript stays on this computer. You get no report." : `The transcript goes to ${provider ?? "your Bot’s provider"} for the report.`;

function Bar({ meeting }: { meeting: Meeting }) {
  const { id, state, isMuted, isLocal, warning, startedAt } = meeting;
  const isEnding = state === "stopping";
  const stop = async () => {
    // The button goes away with the recording.
    if (await change({ kind: "stop", id })) focusComposer();
  };
  return (
    <section className={cx("recording", state === "recording" && "is-live")} aria-label="Recording">
      <p className="recording-title">
        <i aria-hidden="true" />
        <b role="status">{titleOf(meeting)}</b>
        {state === "recording" && <Clock since={Date.parse(startedAt)} />}
      </p>
      {!isEnding && (
        <>
          <button className="pill" aria-label={isMuted ? "Unmute your microphone" : "Mute your microphone"} onClick={() => void change({ kind: "mute", id, on: !isMuted })}>
            <Icon name={isMuted ? "micOff" : "mic"} size={15} />
            {isMuted ? "Unmute" : "Mute"}
          </button>
          <button className="pill recording-stop" aria-label="Stop recording" onClick={() => void stop()}>
            <Icon name="stop" size={14} />
            Stop
          </button>
        </>
      )}
      <p className={cx("recording-note", warning && "is-warning")} role="status">{warning || audienceOf(meeting)}</p>
      {!isEnding && (
        <span className="recording-local">
          <span aria-hidden="true">Keep on this computer</span>
          <Switch on={isLocal} label="Keep on this computer" onToggle={() => void change({ kind: "local", id, on: !isLocal })} />
        </span>
      )}
    </section>
  );
}

function Clock({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="recording-clock" role="timer" aria-label="Recording time">{clockOf(now - since)}</span>;
}
