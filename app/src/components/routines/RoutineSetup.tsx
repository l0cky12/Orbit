import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { adding, pending } from "../../core/attachments/pending";
import { build } from "../../ui/build";
import { isInterviewing } from "../../ui/interview";
import { toast } from "../../ui/overlay-state";
import type { RoutineSetupState } from "../../ui/state";
import type { Bot, Routine } from "../../core/types";
import type { Question, Settlement } from "../../core/question-card";
import { timeOf } from "../../native/schedule";
import { writeMessage } from "../../ui/actions";
import { core, useView, view } from "../../ui/session";
import { askRoutine } from "../dialogs/bot-dialogs";
import { Icon } from "../Icon";
import { QuestionCardView } from "../question-card/QuestionCardView";

const starter = "Help me set up a routine. Ask me what it should do and when it should run, and suggest a few ideas I can start from.";
const editText = (routine: Routine) => `Edit your routine: ${routine.title}`;

function updateSetup(botId: string, setup: RoutineSetupState | undefined) {
  view.set({ routineSetups: { ...view.get().routineSetups, [botId]: setup } });
}

export function cancelSetup(botId: string) {
  const setup = view.get().routineSetups?.[botId];
  const draft = view.get().drafts[botId];
  if (setup && !setup.request && draft === (setup.edit?.prefix ?? starter)) writeMessage(botId, "");
  updateSetup(botId, undefined);
}

const hasExtras = (botId: string) => pending.get().files[botId]?.length || adding.has(botId) || view.get().replyTargets[botId];

export function startRoutine(botId: string, routine?: Routine) {
  const { drafts, routineSetups, recording } = view.get();
  const current = routineSetups?.[botId];
  if (drafts[botId]?.trim() || hasExtras(botId) || recording || isInterviewing(botId) || (current?.request && !current.saved)) {
    return askRoutine(botId, routine);
  }
  flushSync(() => {
    view.set({ drawer: null });
    updateSetup(botId, { id: crypto.randomUUID(), ...(routine && { edit: { id: routine.id, prefix: editText(routine) } }) });
    writeMessage(botId, routine ? editText(routine) : starter);
  });
  const field = document.getElementById("composer-input");
  if (field instanceof HTMLTextAreaElement) {
    field.focus();
    if (routine) field.setSelectionRange(field.value.length, field.value.length);
    else field.select();
  }
}

export function submitRoutine(bot: Bot, setup: RoutineSetupState, draft: string) {
  if (!draft.trim()) return;
  if (hasExtras(bot.id)) return toast("Remove attachments and replies before setting up a routine.");
  if (setup.edit) {
    const { id: editId, prefix } = setup.edit;
    const routine = bot.routines.find(({ id }) => id === editId);
    if (!routine) return toast("This routine no longer exists.");
    const instructions = draft.startsWith(prefix) ? draft.slice(prefix.length).trim() : draft.trim();
    askRoutine(bot.id, instructions ? { ...routine, prompt: instructions } : routine);
    updateSetup(bot.id, undefined);
  } else {
    updateSetup(bot.id, { ...setup, request: draft });
  }
  writeMessage(bot.id, "");
}

const guided = {
  validate(question: Question, value: string) {
    if (question.id === "time" && !timeOf(value.toLowerCase())) return "Enter a time like 7:30 AM or 14:00.";
  },
};

const options = (...labels: string[]) => labels.map(label => ({ id: label, label }));
const weatherOptions = options("Today's forecast and temperatures", "Rain or snow heads-up", "What to wear", "Only message me when bad weather is coming");

function questionsFor(weather: boolean, task: string): Question[] {
  const zone = new Intl.DateTimeFormat("en-US", { timeZoneName: "longGeneric" }).formatToParts().find(part => part.type === "timeZoneName")?.value;
  return [
    weather
      ? { id: "city", prompt: "Which city should I check the weather for?", options: options("Chicago", "New York"), allowCustom: true }
      : { id: "task", prompt: "What should the routine do?", options: task ? options(task) : options("Review my calendar", "Summarize my tasks"), allowCustom: true },
    { id: "time", prompt: `What time should it run each day (${zone?.replace(/ Time$/, " time") ?? "local time"})?`, options: options("6:00 AM", "7:00 AM", "8:00 AM"), allowCustom: true },
    weather
      ? { id: "include", prompt: "What should each update include?", options: weatherOptions, select: "multiple" }
      : { id: "days", prompt: "Which days should it run?", options: options("Every day", "Weekdays", "Weekends") },
  ];
}

export function RoutineSetup({ botId }: { botId: string }) {
  const setup = useView(v => v.routineSetups?.[botId]);
  if (!setup?.request) return null;
  return <SetupCard key={setup.id} botId={botId} setup={setup} request={setup.request} />;
}

function SetupCard({ botId, setup, request }: { botId: string; setup: RoutineSetupState; request: string }) {
  const { id, saved } = setup;
  const task = request.replace(starter, "").trim();
  const weather = /\bweather\b/i.test(task);
  const [questions] = useState(() => questionsFor(weather, task));
  const end = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [saved]);

  async function settle(settlement: Settlement) {
    if (settlement.state === "dismissed") {
      cancelSetup(botId);
      askRoutine(botId);
      return;
    }
    const [subject, time, details] = settlement.answers.map(answer => answer.custom ?? answer.optionIds.join(", "));
    if (!subject || !time || !details) throw new Error("Answer each question before saving.");
    const name = weather ? `Daily ${subject} Weather${details.includes("What to wear") ? " & What to Wear" : ""}` : subject;
    const title = Array.from(name).slice(0, 60).join("");
    const when = `${weather ? "Every day" : details} around ${time}`;
    const prompt = weather ? `${task}\nCheck the weather for ${subject}. Include: ${details}.\nUse weather_forecast and its local date for the heading. Cite Open-Meteo. If unavailable, report that instead of running a command or opening a browser.` : subject;
    if (view.get().routineSetups?.[botId] !== setup || setup.saving || setup.saved) return;
    updateSetup(botId, { ...setup, saving: true });
    try {
      await core.saveRoutine({ botId, routine: { title, prompt, on: true, when } });
      if (view.get().routineSetups?.[botId]?.id === id) updateSetup(botId, { ...setup, saved: { title, when, settlement } });
    } catch (error) {
      if (view.get().routineSetups?.[botId]?.id === id) updateSetup(botId, setup);
      throw error;
    }
  }

  return (
    <div className="routine-setup" ref={end}>
      <article className="msg from-user"><div className="msg-body"><div className="bubble">{request}</div></div></article>
      {weather && <article className="msg from-bot"><div className="msg-body"><div className="bubble">
        Happy to set that up. Here are a few ways you could start:
        <ul>
          <li>A morning forecast with the day's high and low, the chance of rain, and what to wear</li>
          <li>A rain or snow alert that only messages you when bad weather is coming</li>
          <li>A weekday commute check at the times you leave and come home</li>
          <li>A Sunday-evening look at the week ahead</li>
        </ul>
      </div></div></article>}
      <article className="msg from-bot"><div className="msg-body"><div className="bubble">{weather ? "Daily weather routine" : "Set up a routine"}</div></div></article>
      <QuestionCardView botId={botId} card={{ callId: id, questions, settlement: saved?.settlement ?? null }} guided={guided} source={{ busy: !!setup.saving, settle }} />
      {saved && <>
        <div className="msg-event" role="status">Created routine <Icon name="clock" size={13} /> {saved.title}</div>
        <article className="msg from-bot"><div className="msg-body"><div className="bubble">Your routine is set up. {saved.when}. {build.routines.note}</div></div></article>
      </>}
    </div>
  );
}
