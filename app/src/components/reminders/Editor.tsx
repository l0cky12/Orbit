import { useState } from "react";
import { localDate, readLocal, taskMinute, taskTime, type Choices, type ReadSource, type Reminder, type ReminderPlan, type ReminderSource } from "../../core/reminders";
import { shell, troubleOf } from "../../native/bridge";
import { localZone } from "../../native/schedule";
import { openDialog, toast } from "../../ui/overlay-state";
import { useGoogle } from "../connectors/google/state";
import { AreaField, Field, SubmitForm, textIn } from "../dialogs/form";
import { change } from "./client";
import "./reminders.css";

type Entry = { botId: string; source: ReminderSource; label: string; item?: Reminder; days?: number[] };
const KINDS = {
  remind: "Remind me",
  reply: "Ask if I heard back",
  goal: "Track until done",
  prepare: "Prepare for an event",
  task: "Watch a Google task",
};

export function openReminder(props: Entry) {
  openDialog({ title: props.item ? "Edit reminder" : "Private reminder", icon: "clock", className: "dialog-small dialog-routine reminder-editor", body: <Editor {...props} /> });
}

function pickDate(date: string | null) {
  return date?.includes("T") ? new Date(date).toLocaleString() : date ?? "No due date";
}

type Pick = { link: NonNullable<ReminderPlan["link"]>; date: string | null };
function Picker({ botId, service, onPick }: { botId: string; service: ReadSource["service"]; onPick: (choice: Pick | null) => void }) {
  const { overview, trouble } = useGoogle();
  const accounts = overview?.services.find((s) => s.id === service)?.accounts ?? [];
  const [email, setEmail] = useState("");
  const [container, setContainer] = useState(service === "tasks" ? "@default" : "primary");
  const [loaded, setLoaded] = useState<Choices>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const clear = () => { setLoaded(undefined); onPick(null); };
  const load = async () => {
    clear();
    setChecking(true);
    setError("");
    try { setLoaded(await shell.reminderChoices(botId, { service, email, container })); }
    catch (reason) { setError(troubleOf(reason)); }
    finally { setChecking(false); }
  };
  return <>
    <label className="field"><span>Google account</span>
      <select value={email} required disabled={checking} onChange={(e) => { setEmail(e.target.value); clear(); }}>
        <option value="">Choose an account</option>
        {accounts.map((a) => <option key={a.id} disabled={!!a.problem} value={a.email}>{a.email}</option>)}
      </select>
    </label>
    {trouble && <p role="alert">{trouble}</p>}
    {overview && !accounts.length && <p>Connect this Google service in Settings first.</p>}
    <Field label={service === "tasks" ? "Task list ID" : "Calendar ID"} name="container" required disabled={checking}
      value={container} onChange={(e) => { setContainer(e.target.value); clear(); }} />
    <button className="pill" type="button" disabled={!email || !container || checking} onClick={() => void load()}>
      {checking ? "Checking…" : service === "calendar" ? "Show timed events · next 90 days" : "Show open tasks"}
    </button>
    {error && <p role="alert">{error}</p>}
    {loaded && (!loaded.items.length ? <p role="status">No matching items found.</p> :
      <label className="field"><span>{service === "tasks" ? "Task" : "Event"}</span>
        <select required defaultValue="" onChange={(e) => {
          const row = loaded.items.find((i) => i.id === e.target.value);
          onPick(row ? { date: row.date, link: { service, email, container, id: row.id, binding: loaded.binding } } : null);
        }}>
          <option value="">Choose one</option>
          {loaded.items.map((i) => <option key={i.id} value={i.id}>{pickDate(i.date)} · {i.title} · {i.id.slice(-6)}</option>)}
        </select>
      </label>)}
  </>;
}

function Editor({ botId, source, label, item, days }: Entry) {
  const old = item?.plan;
  const [kind, setKind] = useState<ReminderPlan["kind"]>(old?.kind ?? "remind");
  const [calendar, setCalendar] = useState(old?.link?.service === "calendar");
  const [pick, setPick] = useState<Pick | null>(old?.link ? { link: old.link, date: old.date ?? null } : null);
  const [quiet, setQuiet] = useState(!!old?.quiet);
  const [repeat, setRepeat] = useState(!!days || !!old?.repeat);
  const [date, setDate] = useState(() => localDate(old?.at ?? Date.now() + 3600000));
  const linked = kind === "task" || (kind === "prepare" && calendar);
  let repeated = false;
  try { repeated = readLocal(date, true) !== readLocal(date, false); } catch { /* The form reports an invalid local time on submit. */ }
  const save = async (form: FormData) => {
    if (linked && !pick) throw new Error("Select the item to watch.");
    const timezone = localZone();
    const at = kind === "task" ? old?.at ?? Date.now()
      : linked && pick?.date ? Date.parse(pick.date) : readLocal(date, form.has("later"));
    const selected = form.getAll("day").map(Number);
    if (kind === "remind" && repeat && !selected.length) throw new Error("Choose at least one day.");
    const words = textIn(form, "label");
    const plan: ReminderPlan = {
      kind, source, timezone, at, owner: textIn(form, "owner"), lead: Number(textIn(form, "lead")),
      label: kind === "prepare" && words === label.slice(0, 2000) ? "" : words,
      onlyChanges: form.has("changes"),
      ...(kind === "task" && { taskMinute: taskMinute(textIn(form, "time")) }),
      ...(linked && pick), ...(selected.length && { repeat: selected }),
      ...(quiet && { quiet: { timezone, start: textIn(form, "start"), end: textIn(form, "end") } }),
    };
    await change(botId, { kind: "save", plan, ...(item && { edit: { id: item.id, version: item.version } }) });
    toast("Private reminder saved");
  };
  return <SubmitForm confirm="Save reminder" busyLabel="Saving…" troubleClass="schedule-problem" submit={save}>
    <label className="field"><span>What should happen?</span>
      <select value={kind} disabled={!!item} onChange={(e) => { setKind(e.target.value as ReminderPlan["kind"]); setPick(null); }}>
        {Object.entries(KINDS).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </label>
    <AreaField label={kind === "goal" ? "What counts as done?" : kind === "prepare" ? "Bring this back before the event" : "Reminder"}
      name="label" rows={3} required maxLength={2000} defaultValue={old?.label || label.slice(0, 2000)} />
    <Field label="Who is responsible?" name="owner" defaultValue={old?.owner ?? "Me"} required maxLength={100} />
    {kind === "prepare" && !item && <label className="routine-change-alerts"><input type="checkbox" checked={calendar}
      onChange={(e) => { setCalendar(e.target.checked); setPick(null); }} />Link a Google Calendar event</label>}
    {linked && (old?.link ? <p>{old.link.email} · {old.link.container} · {pickDate(old.date ?? null)}</p>
      : <Picker key={kind} botId={botId} service={kind === "task" ? "tasks" : "calendar"} onPick={setPick} />)}
    {kind === "task" ? <Field type="time" name="time" required label="On the due date at" defaultValue={old ? taskTime(old) : "09:00"} />
      : !linked && <Field type="datetime-local" name="at" required value={date} onChange={(e) => setDate(e.target.value)}
        label={kind === "prepare" ? "Event starts" : "Check back"} />}
    {repeated && !linked && <label className="routine-change-alerts"><input type="checkbox" name="later" defaultChecked={old?.at === readLocal(date, true)} />Use the second occurrence after the clock change</label>}
    {kind === "prepare" && <Field type="number" name="lead" label="Minutes before the event" min={1} max={10080} defaultValue={old?.lead ?? 30} required />}
    {linked && <>
      <label className="routine-change-alerts"><input type="checkbox" name="changes" defaultChecked={old?.onlyChanges} />Only if the date changes</label>
      <p className="fine">Checks every six hours, when due and before showing a saved alert again. {kind === "task" ? "Tracking ends when Google marks it complete." : "Cancelled events stay quiet."} No model receives this data.</p>
    </>}
    {kind === "remind" && <>
      <label className="routine-change-alerts"><input type="checkbox" checked={repeat} onChange={(e) => setRepeat(e.target.checked)} />Repeat after I mark it done</label>
      {repeat && <div className="schedule-days" role="group" aria-label="Repeat on">
        {Array.from({ length: 7 }, (_, day) => {
          const sample = new Date(2023, 0, 1 + day);
          return <label key={day}><input type="checkbox" name="day" value={day} defaultChecked={(days ?? old?.repeat)?.includes(day)}
            aria-label={sample.toLocaleDateString(undefined, { weekday: "long" })} />{sample.toLocaleDateString(undefined, { weekday: "short" })}</label>;
        })}
      </div>}
    </>}
    <label className="routine-change-alerts"><input type="checkbox" checked={quiet} onChange={(e) => setQuiet(e.target.checked)} />Quiet hours for this reminder</label>
    {quiet && <div className="schedule-interval">
      <Field type="time" name="start" label="Start" defaultValue={old?.quiet?.start ?? "22:00"} required />
      <Field type="time" name="end" label="End" defaultValue={old?.quiet?.end ?? "07:00"} required />
    </div>}
    <p className="fine">{localZone()} · Only you see this. Skydocked checks missed reminders when it wakes. Keep the desktop app running for alerts.</p>
  </SubmitForm>;
}
