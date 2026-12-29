import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { eventText } from "../../core/triggers/words";
import type { Routine } from "../../core/types";
import { isNative, troubleOf } from "../../native/bridge";
import type { RoutineOffer, SuggestionDraft } from "../../native/routine-offer";
import { whenText } from "../../native/schedule";
import { build } from "../../ui/build";
import { core, mode } from "../../ui/session";
import { AreaField, Field, FormButtons, textIn } from "../dialogs/form";
import { useGmailAccounts, withAccount } from "./events/accounts";
import { draftOfEvent, writeEvent, type EventDraft } from "./events/event-draft";
import { EventBuilder } from "./events/EventBuilder";
import { TestFilter } from "./events/TestFilter";
import { draftOf, isSameWhen, writeDraft, type Draft } from "./schedule-draft";
import { previewOf, previewSchedule } from "./schedule-preview";
import { RoutineHost } from "./RoutineHost";
import { ScheduleBuilder, SchedulePreview } from "./ScheduleBuilder";
import { useReadAccess } from "./suggestions/ReadAccess";

type Kind = "schedule" | "event";

const KINDS: readonly (readonly [Kind, string])[] = [
  ["schedule", "On a schedule"],
  ["event", "On an event"],
];

interface RoutineFormProps {
  botId: string;
  routine: Routine | undefined;
  onSaved: ((routineId: string) => void) | undefined;
  review?: {
    readonly current: boolean;
    readonly offer: RoutineOffer;
    readonly details: ReactNode;
    readonly create: (draft: SuggestionDraft) => Promise<string>;
  };
}

export function RoutineForm({ botId, routine, onSaved, review }: RoutineFormProps) {
  const first = useRef<HTMLInputElement>(null);
  const submitted = useRef(false);
  const kindLabel = useId();
  useEffect(() => first.current?.focus(), []);
  const timed = routine && !routine.event ? routine : undefined;
  const offered = review?.offer.schedule;
  const usual = offered ? whenText(offered) : timed?.when || "Weekdays at 9:00 AM";
  const initialPrompt = review?.offer.prompt ?? routine?.prompt;
  const [kind, setKind] = useState<Kind>(routine?.event ? "event" : "schedule");
  const [changed, setChanged] = useState<Draft>();
  const [editedPrompt, setEditedPrompt] = useState<string>();
  const [saving, setSaving] = useState(false);
  const access = useReadAccess(routine, saving);
  const [error, setError] = useState("");
  const [eventDraft, setEventDraft] = useState<EventDraft>(() => draftOfEvent(routine?.event));
  const [now, setNow] = useState(Date.now);
  const stale = review && (!review.current || Date.parse(review.offer.expiresAt) <= now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const written = changed ? writeDraft(changed) : { when: usual };
  const preview = "when" in written
    ? offered && isSameWhen(written.when, usual)
      ? previewSchedule(offered, new Date(now))
      : previewOf(written.when, new Date(now))
    : written;
  const kept = "when" in written && timed !== undefined && isSameWhen(written.when, timed.when);
  const shared = mode.kind === "home";
  const accounts = useGmailAccounts(!shared && kind === "event");
  const shownEvent = withAccount(eventDraft, accounts);
  const writtenEvent = shared && routine?.event ? { event: routine.event } : writeEvent(shownEvent);
  const problem = kind === "event" ? "problem" in writtenEvent : "problem" in preview && !kept;
  const save = async (form: HTMLFormElement) => {
    if (submitted.current || stale || problem || access?.updating) return;
    const fields = new FormData(form);
    const enteredTitle = textIn(fields, "title");
    const title = enteredTitle === routine?.title ? enteredTitle : enteredTitle.trim();
    const changeAlerts = fields.has("changeAlerts");
    if (!title) {
      setError("Enter a routine title.");
      first.current?.focus();
      return;
    }
    const prompt = editedPrompt ?? initialPrompt;
    if (prompt !== undefined && !prompt.trim()) {
      setError("Enter the instructions for this routine.");
      form.querySelector<HTMLTextAreaElement>("[name=prompt]")?.focus();
      return;
    }
    const { event: _before, ...rest }: Partial<Routine> = routine ?? {};
    let plan: Pick<Routine, "when" | "event"> | Pick<Routine, "when">;
    if (kind === "event") {
      if ("problem" in writtenEvent) return;
      plan = { when: eventText(writtenEvent.event), event: writtenEvent.event };
    } else {
      if (!("when" in written)) return;
      plan = { when: kept ? usual : written.when };
    }
    let submit: () => string | Promise<string>;
    if (review) {
      if ("problem" in preview || prompt === undefined) return;
      const draft = { title, prompt: prompt.trim(), schedule: preview.schedule, changeAlerts };
      submit = () => review.create(draft);
    } else {
      const updated = access?.updatedAt ? { on: false, updatedAt: access.updatedAt } : {};
      submit = () => core.saveRoutine({ botId, routine: { on: !fields.has("startPaused"), ...rest, ...updated, title, ...plan, changeAlerts, ...(prompt !== undefined && { prompt }) } });
    }
    const dialog = form.closest("dialog");
    submitted.current = true;
    setSaving(true);
    setError("");
    try {
      const id = await submit();
      onSaved?.(id);
      dialog?.close();
    } catch (failure) {
      setError(troubleOf(failure));
      submitted.current = false;
      setSaving(false);
    }
  };
  return (
    <form method="dialog" onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget); }}>
      {review?.details ?? access?.details ?? (!routine && !isNative && <p>{build.routines.note}</p>)}
      <Field
        label={initialPrompt === undefined ? "What should happen" : "Routine title"}
        name="title"
        defaultValue={review?.offer.title ?? routine?.title}
        maxLength={routine ? 200 : 60}
        required
        ref={first}
      />
      {initialPrompt !== undefined && (
        <AreaField
          label="What should happen" name="prompt" defaultValue={initialPrompt} rows={4} required
          onChange={(event) => setEditedPrompt(event.target.value)}
        />
      )}
      {!review && !routine?.restrictedRead && (!shared || routine?.event) && <div className="field">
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
        ? "Event triggers stay on the original computer. You can still use Run now in Skydocked Home."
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
      {isNative && <RoutineHost />}
      {isNative && !routine && !review && kind === "schedule" && (
        <label className="routine-change-alerts">
          <input type="checkbox" name="startPaused" />
          Start paused so I can test with Run now before enabling the schedule
        </label>
      )}
      <label className="routine-change-alerts">
        <input type="checkbox" name="changeAlerts" defaultChecked={routine?.changeAlerts} />
        Alert only when the result changes
      </label>
      {error && <p role="alert" className="schedule-problem">Not saved. {error}</p>}
      {stale && !saving && <p role="status" className="schedule-problem">This suggestion is no longer available. Copy any edits you want to keep before closing.</p>}
      <FormButtons confirm={saving ? "Saving…" : review ? "Create routine" : routine ? "Save" : "Create"} disabled={stale || problem || saving || !!access?.updating} />
    </form>
  );
}
