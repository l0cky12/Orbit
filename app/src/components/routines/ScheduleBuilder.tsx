import { useId } from "react";
import { DAYS } from "../../native/schedule";
import { Field } from "../dialogs/form";
import { chooseRepeat, UNIT_SECONDS, type Draft, type Repeat, type Unit } from "./schedule-draft";
import type { Preview } from "./schedule-preview";

const REPEATS: readonly (readonly [Repeat, string])[] = [
  ["daily", "Daily"],
  ["weekdays", "Weekdays"],
  ["days", "Chosen days"],
  ["interval", "Interval"],
  ["advanced", "Advanced"],
];
const UNITS = Object.keys(UNIT_SECONDS) as Unit[];

interface ScheduleBuilderProps {
  draft: Draft;
  onChange: (draft: Draft) => void;
}

export function ScheduleBuilder({ draft, onChange }: ScheduleBuilderProps) {
  const id = useId();
  const { repeat, time, days, count, unit, text } = draft;
  const change = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  return (
    <>
      <div className="field">
        <span id={id}>When</span>
        <div className="schedule-repeat" role="radiogroup" aria-labelledby={id}>
          {REPEATS.map(([value, label]) => (
            <label key={value}>
              <input type="radio" name="repeat" value={value} checked={value === repeat} onChange={() => onChange(chooseRepeat(draft, value))} />
              {label}
            </label>
          ))}
        </div>
      </div>
      {repeat === "days" && (
        <div className="schedule-days" role="group" aria-label="Days">
          {DAYS.map((name, day) => (
            <label key={name}>
              <input
                type="checkbox" name="day" value={day} aria-label={name} checked={days.includes(day)}
                onChange={(event) => change({ days: event.target.checked ? [...days, day] : days.filter((each) => each !== day) })}
              />
              {name.slice(0, 3)}
            </label>
          ))}
        </div>
      )}
      {(repeat === "daily" || repeat === "weekdays" || repeat === "days") && (
        <Field label="Time" name="time" type="time" value={time} onChange={(event) => change({ time: event.target.value })} />
      )}
      {repeat === "interval" && (
        <div className="schedule-interval">
          <Field label="Every" name="count" type="number" min={1} value={count} onChange={(event) => change({ count: event.target.value })} />
          <select name="unit" aria-label="Unit" value={unit} onChange={(event) => change({ unit: event.target.value as Unit })}>
            {UNITS.map((each) => <option key={each} value={each}>{`${each}s`}</option>)}
          </select>
        </div>
      )}
      {repeat === "advanced" && (
        <Field label="Text or cron" name="when" value={text} onChange={(event) => change({ text: event.target.value })} />
      )}
    </>
  );
}

const dayOf = (run: Date, now = new Date()) =>
  run.toLocaleDateString("en-US", {
    weekday: "short", month: "short", day: "numeric",
    ...(run.getFullYear() !== now.getFullYear() && { year: "numeric" }),
  });
const timeOf = (run: Date, seconds: boolean) =>
  run.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", ...(seconds && { second: "2-digit" }) });

interface SchedulePreviewProps {
  preview: Preview;
  /** The routine already has this schedule, so saving leaves its planned times alone. */
  kept: boolean;
}

export function SchedulePreview({ preview, kept }: SchedulePreviewProps) {
  if ("problem" in preview) {
    return (
      <div className="schedule-preview">
        {kept
          ? <p role="status">Skydocked can't preview this schedule. It stays as it is until you change it.</p>
          : <p role="status" className="schedule-problem">{preview.problem}</p>}
      </div>
    );
  }
  const { schedule, summary, runs } = preview;
  const counted = schedule.kind === "interval";
  const seconds = counted ? schedule.everySeconds % 60 !== 0 : runs.some((run) => run.getSeconds() !== 0);
  if (counted && kept) {
    return (
      <div className="schedule-preview">
        <p role="status">{summary}</p>
        <p className="fine">The planned times stay as they are. Change the schedule to see new ones.</p>
      </div>
    );
  }
  return (
    <div className="schedule-preview">
      <p role="status">{summary}</p>
      <h3>Next {runs.length} runs, in your local time</h3>
      <ol>
        {runs.map((run) => (
          <li key={run.getTime()}>
            <time dateTime={run.toISOString()}>
              <span>{dayOf(run)}</span> <span>{timeOf(run, seconds)}</span>
            </time>
          </li>
        ))}
      </ol>
      {counted && <p className="fine">Counted from the moment you save.</p>}
    </div>
  );
}
