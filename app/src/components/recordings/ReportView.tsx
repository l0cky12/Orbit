import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { clockOf, isBare, lengthOf, lineOf, minutesOf, nameOf, NOTHING, stageOf, talkOf, topicCount, whenOf } from "../../core/meeting-report";
import type { OpenMeeting, Point, Report } from "../../core/recordings";
import { useWorld } from "../../ui/session";
import { cssVars } from "../Avatar";
import { Icon } from "../Icon";
import { enabled as remindersEnabled } from "../reminders/client";
import { openReminder } from "../reminders/Editor";
import { writeReport } from "./state";

/** Everything that Skydocked keeps about one meeting. A preview leaves out what somebody would use. */
export function ReportView({ meeting, preview = false }: { meeting: OpenMeeting; preview?: boolean }) {
  const { content, old, notice } = meeting;
  return (
    <article className="report">
      <h2>{content?.title ?? nameOf(meeting)}</h2>
      {notice && <p className="report-notice">{notice}</p>}
      <Facts meeting={meeting} />
      {content ? <Written report={content} meeting={meeting} /> : old ? old.summary && <section><h3>Summary</h3><p className="report-plain">{old.summary}</p></section> : <Unwritten meeting={meeting} />}
      {!preview && <Transcript meeting={meeting} />}
    </article>
  );
}

function Facts({ meeting }: { meeting: OpenMeeting }) {
  const attendees = meeting.content?.attendees ?? [];
  const length = [lengthOf(meeting), meeting.content && topicCount(meeting.content)].filter(Boolean).join(", ");
  return (
    <dl className="report-facts">
      <div><dt>When</dt><dd>{whenOf(meeting).replace(/\s([AP]M)/g, "\u00a0$1")}</dd></div>
      {attendees.length > 0 && <div><dt>Attendees</dt><dd>{attendees.join(", ")}</dd></div>}
      {length && <div><dt>Length</dt><dd>{length}</dd></div>}
    </dl>
  );
}

function Unwritten({ meeting }: { meeting: OpenMeeting }) {
  switch (stageOf(meeting)) {
    case "live":
      return <p role="status">The call is still being recorded. The report comes when it ends.</p>;
    case "writing":
      return <p role="status" className="shimmer">{meeting.isLocal ? "Saving the transcript…" : "Writing the report…"}</p>;
    case "failed":
      return (
        <div className="report-failed">
          <p>The report could not be written. The transcript is saved on this computer.</p>
          <button className="pill" onClick={() => void writeReport(meeting.id)}>Try again</button>
        </div>
      );
    case "local":
      return <p>This transcript stayed on this computer. No model read it, so there is no report.</p>;
    case "ready":
    case "none":
      return <p>There is no report for this call.</p>;
  }
}

function Written({ report, meeting }: { report: Report; meeting: OpenMeeting }) {
  const { topics, nextSteps, notDone } = report;
  const base = useId();
  const view = useRef<HTMLDivElement>(null);
  if (isBare(report)) return <p>{meeting.hasWords ? NOTHING : "Skydocked heard nobody speak in this call."}</p>;
  const links = [
    ...topics.map(({ title }, at) => ({ id: `${base}-${at}`, title })),
    ...(nextSteps.length ? [{ id: `${base}-steps`, title: "Next steps" }] : []),
    ...(notDone.length ? [{ id: `${base}-undone`, title: "What I didn’t do" }] : []),
  ];
  return (
    <div className="report-body" ref={view}>
      {links.length > 1 && <Contents links={links} view={view} />}
      {topics.length > 0 && <Time report={report} />}
      {topics.map(({ title, points }, at) => (
        <section key={at}>
          <h3 id={`${base}-${at}`} tabIndex={-1}>{title}</h3>
          <Points points={points} />
        </section>
      ))}
      {nextSteps.length > 0 && (
        <section>
          <h3 id={`${base}-steps`} tabIndex={-1}>Next steps</h3>
          <NextSteps steps={nextSteps} meeting={meeting} />
        </section>
      )}
      {notDone.length > 0 && (
        <section>
          <h3 id={`${base}-undone`} tabIndex={-1}>What I didn’t do</h3>
          <ul>
            {notDone.map(({ request, by, why }, at) => (
              <li key={at}>{request}{by && ` (asked by ${by})`}<ul><li>{why}</li></ul></li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

interface Link {
  readonly id: string;
  readonly title: string;
}

const scrollerOf = (element: Element | null) => element?.closest<HTMLElement>("[data-report-scroller]") ?? null;

/** The last heading that has passed the top of the panel, or the last one of all at its end. */
function useHere(links: readonly Link[], view: RefObject<HTMLDivElement | null>) {
  const ids = links.map(({ id }) => id).join(" ");
  const [here, setHere] = useState(links[0]?.id);
  useEffect(() => {
    const scroller = scrollerOf(view.current);
    if (!scroller) return;
    const headings = ids.split(" ").flatMap((id) => document.getElementById(id) ?? []);
    const look = () => {
      const line = scroller.getBoundingClientRect().top + scroller.clientHeight / 4;
      const isAtEnd = scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
      const passed = headings.findLast((heading) => heading.getBoundingClientRect().top <= line);
      setHere((isAtEnd ? headings.at(-1) : passed ?? headings[0])?.id);
    };
    look();
    scroller.addEventListener("scroll", look, { passive: true });
    return () => scroller.removeEventListener("scroll", look);
  }, [ids, view]);
  return here;
}

function Contents({ links, view }: { links: readonly Link[]; view: RefObject<HTMLDivElement | null> }) {
  const here = useHere(links, view);
  const open = (id: string) => {
    const heading = document.getElementById(id);
    heading?.scrollIntoView({ block: "start" });
    heading?.focus({ preventScroll: true });
  };
  return (
    <nav className="report-contents" aria-label="On this page">
      <p aria-hidden="true">On this page</p>
      {links.map(({ id, title }) => (
        <a key={id} href={`#${id}`} aria-current={id === here ? "location" : undefined} onClick={(event) => {
          event.preventDefault();
          open(id);
        }}>{title}</a>
      ))}
    </nav>
  );
}

function Time({ report }: { report: Report }) {
  const { topics } = report;
  const most = Math.max(1, ...topics.map(({ minutes }) => minutes));
  const longest = topics.findIndex(({ minutes }) => minutes === most);
  return (
    <section>
      <h3>Where the time went</h3>
      <div className="report-time">
        {topics.length > 1 && (
          <ul>
            {topics.map(({ title, minutes }, at) => (
              <li key={at} data-longest={at === longest || undefined}>
                <span>{title}</span>
                <i aria-hidden="true" style={cssVars({ "--share": `${(minutes / most) * 100}%` })} />
                <b>{minutesOf(minutes)}</b>
              </li>
            ))}
          </ul>
        )}
        <p>{talkOf(report)}</p>
      </div>
    </section>
  );
}

const Points = ({ points }: { points: readonly Point[] }) => (
  <ul>
    {points.map((point, at) => (
      <li key={at}>
        {lineOf(point)}
        {point.details.length > 0 && <ul>{point.details.map((detail, index) => <li key={index}>{detail}</li>)}</ul>}
      </li>
    ))}
  </ul>
);

const COLUMNS = ["Task", "Owner", "Due", "Why"] as const;
/** A long call can have dozens of steps, the most important first. */
const FIRST_STEPS = 10;

/** The roles are written out because a narrow window shows the rows as blocks, and that takes the meaning of a table away. */
function NextSteps({ steps, meeting }: { steps: Report["nextSteps"]; meeting: OpenMeeting }) {
  const isKnown = useWorld(({ bots }) => bots.some(({ id, shared }) => id === meeting.bot && !shared));
  const reminds = remindersEnabled && isKnown;
  const [showsAll, setShowsAll] = useState(false);
  // A button for one or two more rows would take their place.
  const shown = showsAll || steps.length <= FIRST_STEPS + 2 ? steps : steps.slice(0, FIRST_STEPS);
  const rest = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    if (showsAll) rest.current?.focus({ preventScroll: true });
  }, [showsAll]);
  return (
    <>
      <table className="report-steps" role="table" aria-label="Next steps">
        <thead role="rowgroup">
          <tr role="row">
            {COLUMNS.map((name) => <th key={name} role="columnheader" scope="col">{name}</th>)}
            {reminds && <th role="columnheader" scope="col"><span className="report-hidden">Reminder</span></th>}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {shown.map(({ task, owner, due, why }, at) => (
            <tr key={at} role="row" {...(at === FIRST_STEPS && { ref: rest, tabIndex: -1 })}>
              <td role="cell">{task}</td>
              <td role="cell" data-label="Owner">{owner}</td>
              <td role="cell" data-label="Due">{due}</td>
              <td role="cell" data-label="Why">{why}</td>
              {reminds && (
                <td role="cell">
                  <button className="round" aria-label={`Remind me: ${task}`} title="Remind me" onClick={() => openReminder({ botId: meeting.bot, source: { meeting: meeting.id, quote: task }, label: task })}>
                    <Icon name="clock" size={16} />
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {shown.length < steps.length && <button className="pill report-more" onClick={() => setShowsAll(true)}>Show {steps.length - shown.length} more</button>}
    </>
  );
}

function Transcript({ meeting: { lines, old, content } }: { meeting: OpenMeeting }) {
  // Without a report the transcript is all there is.
  const [open, setOpen] = useState(!content && !old?.summary);
  if (!lines.length && !old?.transcript) return null;
  return (
    <details className="report-transcript" open={open} onToggle={({ currentTarget }) => setOpen(currentTarget.open)}>
      <summary>Transcript</summary>
      {open && (lines.length ? (
        <ol>
          {lines.map(({ id, speaker, text, start }) => (
            <li key={id}>
              <time>{clockOf(start)}</time>
              <b>{speaker}</b>
              <span>{text}</span>
            </li>
          ))}
        </ol>
      ) : <p className="report-plain">{old?.transcript}</p>)}
    </details>
  );
}
