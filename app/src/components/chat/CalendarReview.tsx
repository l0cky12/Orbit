import { useEffect, useState } from "react";
import { oneLine, visible } from "../../core/text";
import type { ApprovalItem } from "../../core/types";
import { shell, troubleOf, type CalendarPreview, type CalendarSlot } from "../../native/bridge";
import { core, useWorld } from "../../ui/session";

function period(slot: CalendarSlot, timeZone: string) {
  if (!slot.start.includes("T")) return `${slot.start} until ${slot.end} (end date excluded)`;
  const format = new Intl.DateTimeFormat(undefined, {
    timeZone, year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", timeZoneName: "shortOffset",
  });
  return `${format.format(new Date(slot.start))} to ${format.format(new Date(slot.end))}`;
}

export function CalendarReview({ item, botId, change }: { item: ApprovalItem; botId: string; change: NonNullable<ApprovalItem["calendar"]> }) {
  const isRun = useWorld(world => world.runs.some(run => run.id === botId));
  const [preview, setPreview] = useState<CalendarPreview>();
  const [extra, setExtra] = useState("");
  const [slot, setSlot] = useState<CalendarSlot>();
  const [editing, setEditing] = useState(false);
  const [problem, setProblem] = useState("");
  const [working, setWorking] = useState(false);
  const busy = working || item.state === "processing";
  useEffect(() => {
    if (!preview) return;
    const timer = setTimeout(() => {
      setPreview(undefined);
      setProblem("This check expired. Check again before saving.");
    }, Math.max(0, preview.expires - Date.now()));
    return () => clearTimeout(timer);
  }, [preview]);

  async function review(action: { token: string } | { slot?: CalendarSlot; calendars: string[] }) {
    if (busy) return;
    setWorking(true);
    setProblem("");
    setPreview(undefined);
    try {
      const result = await shell.calendarReview({ conversation: botId, isRun, callId: item.id, action });
      if ("token" in result) {
        setPreview(result);
        setEditing(false);
      }
    } catch (error) {
      setProblem(visible(troubleOf(error)));
    } finally {
      setWorking(false);
    }
  }
  function check(time = slot) {
    const calendars = extra.split(",").map(id => id.trim()).filter(Boolean);
    void review({ calendars, ...(time && { slot: time }) });
  }
  const conflict = Boolean(preview?.overlaps.length);
  const removed = preview?.previousGuests.filter(email => !preview.guests.includes(email)) ?? [];
  return (
    <section className="card approval calendar-review" aria-label="Calendar change">
      <h3 className="card-title">{change.edit ? "Change event" : "Add event"} on {change.target}</h3>
      <p className="card-subtitle">{change.account}</p>
      {!preview && !editing && <p dir="auto">{slot?.start || change.start || "Original start"} to {slot?.end || change.end || "original end"}</p>}
      <details><summary>Original request</summary><pre className="approval-detail">{item.detail}</pre></details>
      <p className="card-subtitle">Check this calendar and up to eight others. For timed events, look for another slot within eight hours.</p>
      <label>Also check calendar IDs, separated by commas
        <input value={extra} disabled={busy} onChange={e => { setExtra(e.target.value); setPreview(undefined); }} />
      </label>
      {editing && slot && <>
        <p>Use dates or times with a UTC offset, such as 2026-11-01T01:30:00-05:00.</p>
        <label>Start<input dir="ltr" value={slot.start} disabled={busy} onChange={e => setSlot({ ...slot, start: e.target.value })} /></label>
        <label>End<input dir="ltr" value={slot.end} disabled={busy} onChange={e => setSlot({ ...slot, end: e.target.value })} /></label>
      </>}
      <div role="status">
        {working && "Checking Calendar…"}
        {preview && <>
          <p className="card-subtitle">Checked {preview.calendars.map(oneLine).join(", ")} in {preview.zone}</p>
          {preview.title !== undefined && <p>Event <bdi>{oneLine(preview.title) || "Untitled"}</bdi></p>}
          {preview.location !== undefined && <p>Location <bdi>{oneLine(preview.location) || "Cleared"}</bdi></p>}
          {preview.description !== undefined && <p>Description <bdi>{visible(preview.description) || "Cleared"}</bdi></p>}
          {preview.previous && <p>Was {period(preview.previous, preview.zone)}</p>}
          <p>{period(preview, preview.zone)}</p>
          {conflict ? preview.overlaps.map((e, index) => <p key={index}>Busy {period(e, preview.zone)}</p>) : <p>No overlaps on the checked calendars.</p>}
          <p>{preview.guests.length ? `Google will notify ${preview.guests.map(oneLine).join(", ")}.` : "No guests on this event."}</p>
          {removed.length > 0 && <p>Google can also notify removed guests {removed.map(oneLine).join(", ")}.</p>}
          <p className="card-subtitle">Saving checks these calendars again.</p>
        </>}
      </div>
      {problem && <p role="alert">{problem}</p>}
      {preview?.alternative && <button className="link-button" disabled={busy} onClick={() => {
        setSlot(preview.alternative);
        check(preview.alternative);
      }}>Check {period(preview.alternative, preview.zone)}</button>}
      <footer className="card-actions">
        <button className="pill is-quiet" disabled={busy} onClick={() => core.resolveApproval({ botId, itemId: item.id, allow: false })}>Cancel</button>
        {!editing && <button className="pill is-quiet" disabled={busy} onClick={() => {
          setSlot({ start: preview?.start ?? slot?.start ?? change.start, end: preview?.end ?? slot?.end ?? change.end });
          setEditing(true);
          setProblem("");
          setPreview(undefined);
        }}>Change time</button>}
        {preview
          ? <button className="pill is-solid" disabled={busy} onClick={() => void review({ token: preview.token })}>{conflict ? "Keep time and save" : "Confirm and save"}</button>
          : <button className="pill is-solid" disabled={busy} onClick={() => check()}>Check availability</button>}
      </footer>
    </section>
  );
}
