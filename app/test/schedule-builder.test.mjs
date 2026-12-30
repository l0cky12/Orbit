import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { load } from "./vite.mjs";

process.env.TZ = "America/Chicago";
const { chooseRepeat, draftOf, isSameWhen, writeDraft } = await load("/src/components/routines/schedule-draft.ts");
const { previewOf } = await load("/src/components/routines/schedule-preview.ts");
const { parseWhen } = await load("/src/native/schedule.ts");

const runsOf = (when, now) => previewOf(when, new Date(now)).runs.map((run) => run.toISOString());
const problemOf = (when) => previewOf(when).problem;

test("each choice in the builder writes text that Skydocked reads, and opens again as the same choice", () => {
  const start = draftOf("Weekdays at 9:00 AM");
  for (const [choice, when, schedule] of [
    [{ repeat: "daily", time: "00:05" }, "Every day at 12:05 AM", "5 0 * * *"],
    [{ repeat: "weekdays", time: "09:00" }, "Weekdays at 9:00 AM", "0 9 * * 1-5"],
    [{ repeat: "days", time: "14:30", days: [5, 1, 3] }, "Mondays, Wednesdays and Fridays at 2:30 PM", "30 14 * * 1,3,5"],
    [{ repeat: "days", time: "12:00", days: [6, 0] }, "Weekends at 12:00 PM", "0 12 * * 0,6"],
    [{ repeat: "interval", count: "2", unit: "hour" }, "Every 2 hours", 7_200],
    [{ repeat: "interval", count: "1", unit: "hour" }, "Every hour", 3_600],
    [{ repeat: "interval", count: "45", unit: "minute" }, "Every 45 minutes", 2_700],
    [{ repeat: "interval", count: "48", unit: "hour" }, "Every 2 days", 172_800],
  ]) {
    assert.deepEqual(writeDraft({ ...start, ...choice }), { when });
    assert.deepEqual(parseWhen(when), typeof schedule === "number"
      ? { kind: "interval", everySeconds: schedule }
      : { kind: "cron", expression: schedule, timezone: "America/Chicago" });
    const opened = draftOf(when);
    for (const [name, value] of Object.entries(choice)) assert.deepEqual(opened[name], name === "days" ? value.toSorted() : value, `${when}: ${name}`);
  }
});

test("a schedule the choices cannot show opens in Advanced with its own text", () => {
  for (const when of [
    "0 9 1 * *", "*/15 9-17 * * 1-5", "0 0 9 * * *", "0 9 * * 1,5-1", "Every 90 seconds", "Weekdays at 9:00 AM (Europe/Paris)", "99 9 * * *", "Fridays when it rains",
  ]) {
    const { repeat, text } = draftOf(when);
    assert.deepEqual([repeat, text], ["advanced", when]);
    assert.deepEqual(writeDraft(draftOf(when)), { when });
  }
});

test("a cron schedule that a choice can show opens as that choice", () => {
  assert.equal(draftOf("0 9 * * *").repeat, "daily");
  assert.equal(draftOf("0 9 * * MON-FRI").repeat, "weekdays");
  assert.deepEqual(draftOf("5 7 * * 7,3").days, [0, 3]);
  assert.deepEqual(draftOf("5 7 * * sun,wed").days, [0, 3]);
  assert.deepEqual(draftOf("0 9 * * TUE-THU").days, [2, 3, 4]);
  assert.deepEqual(draftOf("0 9 * * 1,5-7").days, [0, 1, 5, 6]);
  assert.equal(draftOf("0 9 * * 5-1").repeat, "advanced");
});

test("editing only the time keeps every day in a range ending on Sunday", () => {
  const draft = draftOf("0 9 * * MON,FRI-SUN");
  assert.deepEqual(writeDraft({ ...draft, time: "10:00" }), { when: "Sundays, Mondays, Fridays and Saturdays at 10:00 AM" });
  assert.deepEqual(draftOf("0 9 * * 0-SUN").days, [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(draftOf("0 9 * * SUN-SUN").days, [0]);
});

test("two texts for one schedule count as the same", () => {
  assert.equal(isSameWhen("Every 2 hours", "every 120 minutes"), true);
  assert.equal(isSameWhen("Every 2 hours", "Every 3 hours"), false);
  assert.equal(isSameWhen("0 0 9 * * *", "0 0 9 * * *"), true);
  assert.equal(isSameWhen("0 0 9 * * *", "0 0 8 * * *"), false);
});

test("an invalid cron hour cannot count as an unchanged afternoon routine", () => {
  assert.equal(isSameWhen("0 25 * * *", "Every day at 1:00 PM"), false);
  assert.equal(isSameWhen("0 24 * * 1-5", "Weekdays at 12:00 PM"), false);
  assert.equal(isSameWhen("0 13 * * *", "Every day at 1:00 PM"), true);
});

test("Advanced starts with the chosen schedule, and keeps a text that no choice can write", () => {
  const visit = (when) => chooseRepeat({ ...chooseRepeat(draftOf(when), "daily"), time: "18:15" }, "advanced").text;
  assert.equal(visit("Weekdays at 9:00 AM"), "Every day at 6:15 PM");
  assert.equal(visit("0 9 1 * *"), "0 9 1 * *");
  assert.equal(visit(" "), "Every day at 6:15 PM");
});

test("a choice that is not finished says what is missing", () => {
  const start = draftOf("Weekdays at 9:00 AM");
  for (const [choice, problem] of [
    [{ repeat: "days", days: [] }, "Choose at least one day."],
    [{ repeat: "daily", time: "" }, "Choose a time."],
    [{ repeat: "interval", count: "" }, "Choose a whole number of hours, 1 or more."],
    [{ repeat: "interval", count: "0", unit: "minute" }, "Choose a whole number of minutes, 1 or more."],
    [{ repeat: "interval", count: "1.5" }, "Choose a whole number of hours, 1 or more."],
    [{ repeat: "advanced", text: "  " }, "Write when it should run."],
  ]) {
    assert.deepEqual(writeDraft({ ...start, ...choice }), { problem });
  }
});

test("the summary says when it runs in plain words", () => {
  for (const [when, summary] of [
    ["Weekdays at 9:00 AM", "Runs on weekdays at 9:00 AM"],
    ["daily at 14:30", "Runs every day at 2:30 PM"],
    ["mon and fri at 8am", "Runs on Mondays and Fridays at 8:00 AM"],
    ["Every 2 hours", "Runs every 2 hours"],
    ["0 9 1 * *", "Runs on the cron schedule 0 9 1 * *"],
  ]) {
    assert.equal(previewOf(when).summary, summary);
  }
});

test("the next five runs skip the days that were not chosen", () => {
  assert.deepEqual(runsOf("Weekdays at 9:00 AM", "2026-12-03T15:00:00Z"), [
    "2026-12-04T15:00:00.000Z", "2026-12-07T15:00:00.000Z", "2026-12-08T15:00:00.000Z", "2026-12-09T15:00:00.000Z", "2026-12-10T15:00:00.000Z",
  ]);
  assert.deepEqual(runsOf("Mondays and Fridays at 2:30 PM", "2026-12-03T15:00:00Z"), [
    "2026-12-04T20:30:00.000Z", "2026-12-07T20:30:00.000Z", "2026-12-11T20:30:00.000Z", "2026-12-14T20:30:00.000Z", "2026-12-18T20:30:00.000Z",
  ]);
});

test("Advanced previews cron schedules with seconds, special days, years and aliases", () => {
  const now = "2030-01-01T12:45:00Z";
  for (const [when, first] of [
    ["30 0 9 * * * (UTC)", "2030-01-02T09:00:30.000Z"],
    ["0 9 L * *", "2030-01-31T15:00:00.000Z"],
    ["0 9 ? * MON", "2030-01-07T15:00:00.000Z"],
    ["0 0 9 * * * 2031", "2031-01-01T15:00:00.000Z"],
    ["@daily", "2030-01-02T06:00:00.000Z"],
  ]) {
    const preview = previewOf(when, new Date(now));
    assert.equal(preview.runs?.[0]?.toISOString(), first, when);
    assert.deepEqual(writeDraft(draftOf(when)), { when });
  }
  assert.match(problemOf("60 0 9 * * *"), /Invalid value for second/);
});

test("an interval counts from now", () => {
  assert.deepEqual(runsOf("Every 2 hours", "2026-12-03T15:10:00Z"), [
    "2026-12-03T17:10:00.000Z", "2026-12-03T19:10:00.000Z", "2026-12-03T21:10:00.000Z", "2026-12-03T23:10:00.000Z", "2026-12-04T01:10:00.000Z",
  ]);
});

test("a run keeps its local time when the clocks change", () => {
  assert.deepEqual(runsOf("Every day at 9:00 AM", "2027-03-12T16:00:00Z").slice(0, 2), ["2027-03-13T15:00:00.000Z", "2027-03-14T14:00:00.000Z"]);
  assert.deepEqual(runsOf("Every day at 2:30 AM", "2027-03-13T12:00:00Z").slice(0, 2), ["2027-03-14T08:00:00.000Z", "2027-03-15T07:30:00.000Z"]);
  assert.deepEqual(runsOf("Every day at 1:30 AM", "2026-10-31T12:00:00Z").slice(0, 2), ["2026-11-01T06:30:00.000Z", "2026-11-02T07:30:00.000Z"]);
});

test("a schedule in another time zone runs on that zone's clock", () => {
  assert.equal(runsOf("Weekdays at 9:00 AM (Europe/Paris)", "2026-12-03T15:00:00Z")[0], "2026-12-04T08:00:00.000Z");
});

test("a schedule that agentd would refuse or never run says why", () => {
  assert.match(problemOf("soon"), /^Skydocked can't read this\. Write it like /);
  assert.equal(problemOf("99 9 * * *"), "This cron schedule doesn't work. Invalid value for minute: 99");
  assert.equal(problemOf("0 9 * * * (Mars/Olympus)"), "Skydocked doesn't know the time zone Mars/Olympus.");
  assert.equal(problemOf("0 0 30 2 *"), "This schedule never runs.");
  assert.equal(problemOf("Every 30 seconds"), "The shortest interval is 1 minute.");
  assert.equal(problemOf("Every 366 days"), "The longest interval is 365 days.");
});

test("the app and agentd use the same version of croner", async () => {
  const versionIn = async (lock) => JSON.parse(await readFile(new URL(lock, import.meta.url), "utf8")).packages["node_modules/croner"].version;
  assert.equal(await versionIn("../package-lock.json"), await versionIn("../../package-lock.json"));
});

test("zero stays invalid under padding and unit changes", () => {
  for (const unit of ["second", "minute", "hour", "day"]) {
    for (const zeros of ["0", "00", "000"]) {
      assert.equal(parseWhen(`Every ${zeros} ${unit}s`), null);
      assert.deepEqual(parseWhen(`Every ${zeros}1 ${unit}s`), parseWhen(`Every ${unit}`));
    }
  }
});

test("editing the time preserves each weekday range through Sunday", () => {
  for (const [index, day] of ["MON", "TUE", "WED", "THU", "FRI", "SAT"].entries()) {
    const draft = draftOf(`0 9 * * ${day}-SUN`);
    const saved = writeDraft({ ...draft, time: "10:00" });
    const expected = [0, 1, 2, 3, 4, 5, 6].filter((n) => !n || n > index);
    assert.deepEqual(draft.days, expected, day);
    assert.equal(isSameWhen(saved.when, `0 10 * * ${expected.join(",")}`), true, day);
  }
});

test("invalid cron hours never alias a valid afternoon", () => {
  for (let hour = 24; hour <= 99; hour++) {
    const display = `Every day at ${hour % 12 || 12}:00 PM`;
    assert.equal(isSameWhen(`0 ${hour} * * *`, display), false, display);
  }
});

test("each second in a UTC cron preview survives the clock boundary", () => {
  const now = new Date("2030-01-01T09:00:00Z");
  for (let second = 0; second < 60; second++) {
    const when = `${second} 0 9 * * * (UTC)`;
    const first = previewOf(when, now).runs?.[0];
    assert.equal(first?.getTime(), now.getTime() + (second || 86400) * 1000, when);
  }
});
