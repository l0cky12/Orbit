import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

process.env.TZ = "America/Chicago";
const { changeIn, changePrefix, readChange } = await load("/src/components/routines/change.ts");

const routine = { id: "r-1", title: "Morning brief", prompt: "Read my calendar.", when: "Weekdays at 7:30 AM", on: true };
const typed = (text, from = routine) => readChange(from, text);
const when = (text, from = routine) => typed(text, from).routine?.when;

test("the prefix in the message names the routine, also with straight quotes", () => {
  const other = { ...routine, id: "r-2", title: "Morning brief: short" };
  const all = [routine, other];
  assert.deepEqual(changeIn(`${changePrefix(routine)}pause it`, all), { routine, want: "pause it" });
  assert.deepEqual(changeIn('change routine "morning brief": pause it', all), { routine, want: "pause it" });
  assert.equal(changeIn(`${changePrefix(other)}pause it`, all).routine, other);
  const quoted = { ...routine, title: 'The "big" one' };
  assert.equal(changeIn(`${changePrefix(quoted)}pause it`, [quoted]).routine, quoted);
  const gone = changeIn("Change routine “Gone”: pause it", all);
  assert.deepEqual([gone.routine, gone.want], [undefined, "pause it"]);
  assert.match(gone.problem, /no routine/);
  for (const text of ["Change routine work for me", "Please change routine “Morning brief”", "hello", ""]) assert.equal(changeIn(text, all), null);
});

test("the chosen routine wins over another one with the same title", () => {
  const twin = { ...routine, id: "r-2" };
  assert.equal(changeIn(changePrefix(routine), [routine, twin], "r-2").routine, twin);
});

test("no routine is changed when the title fits two and neither was chosen, such as after a reload", () => {
  const twin = { ...routine, id: "r-2" };
  for (const id of [undefined, "r-gone"]) {
    const change = changeIn(`${changePrefix(routine)}delete it`, [routine, twin], id);
    assert.deepEqual([change.routine, change.want], [undefined, "delete it"]);
    assert.match(change.problem, /More than one/);
  }
});

test("a schedule can be written in the usual ways", () => {
  const cases = {
    "run it at 8am": "Weekdays at 8:00 AM",
    "Run it at 8:15 a.m. please": "Weekdays at 8:15 AM",
    "change the time to 14:30": "Weekdays at 2:30 PM",
    "make it noon": "Weekdays at 12:00 PM",
    "move it to Mondays": "Mondays at 7:30 AM",
    "weekends": "Weekends at 7:30 AM",
    "every day": "Every day at 7:30 AM",
    "every morning at 6 am": "Every day at 6:00 AM",
    "every Monday and Friday at 9am": "Mondays and Fridays at 9:00 AM",
    "8am on Mondays": "Mondays at 8:00 AM",
    "Mondays 9am": "Mondays at 9:00 AM",
    "run it every 2 hours": "Every 2 hours",
    "hourly": "Every hour",
  };
  for (const [text, wanted] of Object.entries(cases)) assert.equal(when(text), wanted, text);
  assert.equal(when("run it at 9am", { ...routine, when: "Every 2 hours" }), "Every day at 9:00 AM");
  assert.equal(when("run it at 9am", { ...routine, when: "Weekdays at 7:30 AM (Europe/Paris)" }), "Weekdays at 9:00 AM (Europe/Paris)");
});

test("a schedule that it can't read stays in the message box", () => {
  for (const text of ["run it at 8", "weekly", "run it on the first of every month", "change the schedule", "every evening"]) {
    assert.equal(typed(text).kind, "ask", text);
  }
  assert.match(typed("run it at 7:30 am").text, /already runs weekdays at 7:30 AM/);
  const event = { ...routine, when: "When a message arrives", event: { kind: "event" } };
  assert.match(typed("run it at 8am", event).text, /starts on an event/);
});

test("pause, resume, rename and delete are read as commands", () => {
  assert.equal(typed("Pause it.").routine.on, false);
  assert.equal(typed("pause").routine.on, false);
  assert.equal(typed("turn it on", { ...routine, on: false }).routine.on, true);
  assert.equal(typed("resume it", { ...routine, on: false, restrictedRead: true }).kind, "review");
  assert.equal(typed("pause it", { ...routine, on: false }).kind, "ask");
  assert.equal(typed("delete this routine").kind, "delete");
  const named = typed("call it “Daily Plan”").routine;
  assert.deepEqual([named.title, named.prompt, named.when], ["Daily Plan", routine.prompt, routine.when]);
  const { prompt: _, ...simple } = routine;
  assert.equal(typed("rename it to Plan", simple).routine.prompt, "Morning brief");
  assert.equal(typed(`call it ${"x".repeat(201)}`).kind, "ask");
});

test("anything else is added to the instructions, and the answer says so", () => {
  for (const text of ["Also include 3 headlines", "Make it shorter", "stop listing old tasks", "Skip the weather on weekends and holidays", "remove the weather part"]) {
    const change = typed(text);
    assert.equal(change.routine?.prompt, `Read my calendar.\n${text}`, text);
    assert.equal(change.routine.when, routine.when);
    assert.match(change.said, /added that to the instructions/);
  }
  assert.equal(typed("Make it shorter", { ...routine, restrictedRead: true }).kind, "ask");
  assert.equal(typed("").kind, "ask");
});
