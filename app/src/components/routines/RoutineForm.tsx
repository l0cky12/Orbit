import { useEffect, useRef, useState } from "react";
import type { Routine } from "../../core/types";
import { build } from "../../ui/build";
import { core } from "../../ui/session";
import { Field, FormButtons, textIn } from "../dialogs/form";
import { draftOf, isSameWhen, writeDraft, type Draft } from "./schedule-draft";
import { previewOf } from "./schedule-preview";
import { ScheduleBuilder, SchedulePreview } from "./ScheduleBuilder";

interface RoutineFormProps {
  botId: string;
  routine: Routine | undefined;
  onSaved: ((routineId: string) => void) | undefined;
}

export function RoutineForm({ botId, routine, onSaved }: RoutineFormProps) {
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  const usual = routine?.when || "Weekdays at 9:00 AM";
  const [changed, setChanged] = useState<Draft>();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const written = changed ? writeDraft(changed) : { when: usual };
  const preview = "when" in written ? previewOf(written.when, new Date(now)) : written;
  const kept = "when" in written && routine !== undefined && isSameWhen(written.when, routine.when);
  const save = (form: FormData) => {
    const title = textIn(form, "title").trim() || routine?.title;
    if (!title || !("when" in written)) return;
    const id = core.saveRoutine({ botId, routine: { on: true, ...routine, title, when: written.when } });
    onSaved?.(id);
  };
  return (
    <form method="dialog" onSubmit={(event) => save(new FormData(event.currentTarget))}>
      {!routine && <p>{build.routines.note}</p>}
      <Field label="What should happen" name="title" defaultValue={routine?.title} maxLength={60} required ref={first} />
      <ScheduleBuilder draft={changed ?? draftOf(usual)} onChange={setChanged} />
      <SchedulePreview preview={preview} kept={kept} />
      <FormButtons confirm={routine ? "Save" : "Create"} disabled={"problem" in preview && !kept} />
    </form>
  );
}
