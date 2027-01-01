import { useEffect, useRef, useState, type ReactNode } from "react";
import { nameOf, stageOf, type Stage } from "../../core/meeting-report";
import type { OpenMeeting } from "../../core/recordings";
import { shell } from "../../native/bridge";
import { params } from "../../ui/params";
import { SCROLLER_ID } from "../chat/scrolling";
import { Icon } from "../Icon";
import { openMeeting } from "../pages/state";
import { ReportView } from "./ReportView";
import { useMeeting, writeReport, type Loaded } from "./state";
import "../pages/pages.css";
import "./recordings.css";

const GONE = "This meeting is no longer on this computer.";

/** A card reads its meeting once it is close to the window, because a long call has thousands of words. */
function useNear() {
  const card = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      setNear(true);
      observer.disconnect();
    }, { root: card.current?.closest(`#${SCROLLER_ID}`) ?? null, rootMargin: "400px" });
    if (card.current) observer.observe(card.current);
    return () => observer.disconnect();
  }, []);
  return { card, near };
}

export function MeetingCard({ id, botId }: { id: string; botId: string }) {
  const { card, near } = useNear();
  return <div className="meeting-card" ref={card}>{near ? <Card id={id} botId={botId} /> : <Note title="Meeting" />}</div>;
}

const ReportIcon = () => <span className="page-card-icon" aria-hidden="true"><i /><i /><i /><i /></span>;

function Note({ title, text, children }: { title: string; text?: string; children?: ReactNode }) {
  return (
    <div className="meeting-note">
      <ReportIcon />
      <div role="status">
        <b>{title}</b>
        {text && <p>{text}</p>}
      </div>
      {children && <div className="meeting-actions">{children}</div>}
    </div>
  );
}

const troubleIn = (loaded: Exclude<Loaded, { kind: "open" }>) =>
  loaded.kind === "gone" ? { title: "Deleted meeting", text: GONE }
  : loaded.kind === "trouble" ? { title: "Meeting", text: `The meeting could not be opened yet. ${loaded.reason}` }
  : { title: "Meeting" };

function Card({ id, botId }: { id: string; botId: string }) {
  const loaded = useMeeting(id);
  if (loaded.kind !== "open") return <Note {...troubleIn(loaded)} />;
  const { meeting } = loaded;
  const open = () => params.quick === null ? openMeeting(id) : void shell.openMain(botId);
  const stage = stageOf(meeting);
  if (stage === "ready") return <ReportCard meeting={meeting} open={open} />;
  return (
    <Note title={nameOf(meeting)} text={textOf(stage, meeting)}>
      {stage === "failed" && <button className="pill is-solid" onClick={() => void writeReport(id)}>Try again</button>}
      {stage !== "live" && stage !== "writing" && meeting.hasWords && <button className="pill" onClick={open}>Open transcript</button>}
    </Note>
  );
}

function textOf(stage: Exclude<Stage, "ready">, { isLocal, hasWords }: OpenMeeting): string {
  switch (stage) {
    case "live":
      return "The call is being recorded.";
    case "writing":
      return isLocal ? "Saving the transcript…" : "Writing the report…";
    case "failed":
      return "The report could not be written. The transcript is saved on this computer.";
    case "local":
      return hasWords ? "The transcript stayed on this computer, so there is no report." : "Skydocked heard nobody speak in this call.";
    case "none":
      return "There is no report for this call.";
    default:
      return stage satisfies never;
  }
}

function ReportCard({ meeting, open }: { meeting: OpenMeeting; open: () => void }) {
  return (
    <div className="page-card">
      <div className="page-crop" inert><div className="report-preview"><ReportView meeting={meeting} preview /></div></div>
      <button className="page-open" onClick={open}>
        <ReportIcon />
        <span className="page-card-text">
          <b>{nameOf(meeting)}</b>
          <small>Meeting report</small>
        </span>
      </button>
    </div>
  );
}

export function CatchUpCard({ id, catchUp }: { id: string; catchUp: number }) {
  const loaded = useMeeting(id);
  if (loaded.kind !== "open") return <Note {...troubleIn(loaded)} />;
  const found = loaded.meeting.catchUps.find((each) => each.id === catchUp);
  if (!found) return <Note title="Catch-up" text="This catch-up is no longer on this computer." />;
  return (
    <div className="meeting-catch-up">
      <b>The call so far <Icon name="clock" size={13} /> <time dateTime={found.at}>{new Date(found.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}</time></b>
      <ul>{found.points.map((point, at) => <li key={at}>{point}</li>)}</ul>
    </div>
  );
}
