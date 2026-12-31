import { reportText } from "../../core/meeting-report";
import { copyText } from "../../ui/actions";
import { Icon } from "../Icon";
import { Loading } from "../Loading";
import { usePanelFocus } from "../pages/panel-focus";
import { closePage, useViewer } from "../pages/state";
import { ReportView } from "./ReportView";
import { askToDelete, useMeeting } from "./state";
import "../pages/pages.css";
import "./recordings.css";

export function MeetingPanel() {
  const { id, shows } = useViewer();
  return id !== null && shows === "meeting" && <Panel id={id} key={id} />;
}

function Panel({ id }: { id: string }) {
  const loaded = useMeeting(id);
  const close = usePanelFocus();
  const meeting = loaded.kind === "open" ? loaded.meeting : null;
  const content = meeting?.content;
  return (
    <aside className="page-panel" id="meeting-panel" aria-label="Meeting">
      <header className="page-head report-head">
        {content && <button className="pill" onClick={() => void copyText(reportText(meeting, content), "Copied the report")}>Copy report</button>}
        {meeting && <button className="pill" onClick={() => askToDelete(meeting)}>Delete meeting</button>}
        <button ref={close} className="round" aria-label="Close meeting" onClick={closePage}><Icon name="close" size={16} /></button>
      </header>
      {meeting ? <div className="report-scroll scrolls" data-report-scroller tabIndex={0} role="region" aria-label="Report"><ReportView meeting={meeting} /></div>
        : loaded.kind === "loading" ? <Loading label="Opening the meeting" />
        : <p className="page-trouble" role="status">{loaded.kind === "gone" ? "This meeting is no longer on this computer." : `The meeting could not be opened yet. ${loaded.kind === "trouble" ? loaded.reason : ""}`}</p>}
    </aside>
  );
}
