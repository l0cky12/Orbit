import { useEffect, useId, useRef, useState } from "react";
import { eventText } from "../../core/triggers/words";
import type { Routine } from "../../core/types";
import { troubleOf } from "../../native/bridge";
import { build } from "../../ui/build";
import { core, mode } from "../../ui/session";
import { Field, FormButtons, textIn } from "../dialogs/form";
import { useGmailAccounts, withAccount } from "./events/accounts";
import { draftOfEvent, writeEvent, type EventDraft } from "./events/event-draft";
import { EventBuilder } from "./events/EventBuilder";
import { TestFilter } from "./events/TestFilter";
import { draftOf, isSameWhen, writeDraft, type Draft } from "./schedule-draft";
import { previewOf } from "./schedule-preview";
import { ScheduleBuilder, SchedulePreview } from "./ScheduleBuilder";

type Kind = "schedule" | "event";

const KINDS: readonly (readonly [Kind, string])[] = [
  ["schedule", "On a schedule"],
  ["event", "On an event"],
];

interface RoutineFormProps {
  botId: string;
  routine: Routine | undefined;
  onSaved: ((routineId: string) => void) | undefined;
}

export function RoutineForm({ botId, routine, onSaved }: RoutineFormProps) {
  const first = useRef<HTMLInputElement>(null);
  const kindLabel = useId();
  useEffect(() => first.current?.focus(), []);
  const timed = routine && !routine.event ? routine : undefined;
  const usual = timed?.when || "Weekdays at 9:00 AM";
  const [kind, setKind] = useState<Kind>(routine?.event ? "event" : "schedule");
  const [changed, setChanged] = useState<Draft>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [eventDraft, setEventDraft] = useState<EventDraft>(() => draftOfEvent(routine?.event));
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const written = changed ? writeDraft(changed) : { when: usual };
  const preview = "when" in written ? previewOf(written.when, new Date(now)) : written;
  const kept = "when" in written && timed !== undefined && isSameWhen(written.when, timed.when);
  const shared = mode.kind === "home";
  const accounts = useGmailAccounts(!shared && kind === "event");
  const shownEvent = withAccount(eventDraft, accounts);
  const writtenEvent = shared && routine?.event ? { event: routine.event } : writeEvent(shownEvent);
  const problem = kind === "event" ? "problem" in writtenEvent : "problem" in preview && !kept;
  const save = async (form: HTMLFormElement) => {
    if (saving) return;
    const fields = new FormData(form);
    const title = textIn(fields, "title").trim();
    const changeAlerts = fields.has("changeAlerts");
    if (!title) {
      setError("Enter a routine title.");
      first.current?.focus();
      return;
    }
    const { event: _before, ...rest }: Partial<Routine> = routine ?? {};
    let plan: Pick<Routine, "when" | "event"> | Pick<Routine, "when">;
    if (kind === "event") {
      if ("problem" in writtenEvent) return;
      plan = { when: eventText(writtenEvent.event), event: writtenEvent.event };
    } else {
      if (!("when" in written)) return;
      plan = { when: written.when };
    }
    setSaving(true);
    setError("");
    try {
      const id = await core.saveRoutine({ botId, routine: { on: true, ...rest, title, ...plan, changeAlerts } });
      onSaved?.(id);
      form.closest("dialog")?.close();
    } catch (failure) {
      setError(troubleOf(failure));
      setSaving(false);
    }
  };
  return (
    <form method="dialog" onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }}>
      {!routine && <p>{build.routines.note}</p>}
      <Field label="What should happen" name="title" defaultValue={routine?.title} maxLength={60} required ref={first} />
      {(!shared || routine?.event) && <div className="field">
        <span id={kindLabel}>Start</span>
        <div className="schedule-repeat" role="radiogroup" aria-labelledby={kindLabel}>
          {KINDS.map(([value, label]) => (
            <label key={value}>
              <input type="radio" name="kind" value={value} checked={value === kind} onChange={() => setKind(value)} />
              {shared && value === "event" ? "Keep paused" : label}
            </label>
          ))}
        </div>
      </div>}
      {shared && routine?.event && <p>{kind === "event"
        ? "Event triggers stay on the original computer. You can still use Run now in Orbit Home."
        : "This replaces the event trigger. Choose Resume after saving to start the schedule."}</p>}
      {kind === "schedule" ? (
        <>
          <ScheduleBuilder draft={changed ?? draftOf(usual)} onChange={setChanged} />
          <SchedulePreview preview={preview} kept={kept} />
        </>
      ) : !shared && (
        <>
          <EventBuilder draft={shownEvent} accounts={accounts} onChange={setEventDraft} />
          {"problem" in writtenEvent
            ? <p className="schedule-problem" role="status">{writtenEvent.problem}</p>
            : <TestFilter key={JSON.stringify([writtenEvent.event.source, writtenEvent.event.filter])} event={writtenEvent.event} routineId={routine?.id} />}
        </>
      )}
      <label className="routine-change-alerts">
        <input type="checkbox" name="changeAlerts" defaultChecked={routine?.changeAlerts} />
        Alert only when the result changes
      </label>
      {error && <p role="alert" className="schedule-problem">Not saved. {error}</p>}
      <FormButtons confirm={saving ? "Saving…" : routine ? "Save" : "Create"} disabled={problem || saving} />
    </form>
  );
}
