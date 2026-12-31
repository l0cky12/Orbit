import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { addEvents, emptyChat } = await load("/src/native/events.ts");
const { clockOf, lengthOf, nameOf, reportText, stageOf, talkOf, whenOf } = await load("/src/core/meeting-report.ts");
const { sampleRecordings } = await load("/src/core/sample-recordings.ts");
const { item, parseWorld } = await load("/src/core/saved.ts");
const { sampleWithRuns } = await load("/src/core/sample.ts");
const { announcement, firstLine } = await load("/src/core/text.ts");
const { conversationHtml } = await load("/src/components/conversation-html.ts");

const at = "2026-12-15T18:00:00Z";
const noted = (from) => addEvents(emptyChat, [
  { seq: 7, at, kind: "turn_started", turnId: "n", text: "The report of your call is ready.", from: { kind: "meeting", ...from } },
  { seq: 8, at, kind: "turn_ended", turnId: "n", status: "completed", reason: "" },
]).items.filter(({ kind }) => kind !== "time");

test("an event about a meeting becomes a card that holds only a reference", () => {
  const text = "The report of your call is ready.";
  assert.deepEqual(noted({ meeting: "a" }), [{ id: "t7", kind: "meeting", meeting: "a", text }]);
  assert.deepEqual(noted({ meeting: "a", catchUp: 0 }), [{ id: "t7", kind: "meeting", meeting: "a", text, catchUp: 0 }]);
  assert.deepEqual(noted({}), [{ id: "t7", kind: "text", from: "bot", md: text }]);
});

test("a card is kept, announced and exported as its plain line", () => {
  const card = { id: "t7", kind: "meeting", meeting: "a", text: "The report is <ready>.", catchUp: 2 };
  assert.deepEqual(item(JSON.parse(JSON.stringify(card)), "item"), card);
  assert.equal(announcement(card), card.text);
  assert.equal(firstLine(card), card.text);
  assert.match(conversationHtml([card], "Pip", () => ""), /The report is &lt;ready&gt;\./);
});

test("a saved chat from before loses the suggestion that opened the old meeting form", () => {
  const old = sampleWithRuns();
  const [first, ...rest] = old.bots;
  const clock = { icon: "clock", label: "Create a routine" };
  const saved = { ...old, bots: [{ ...first, suggestions: [{ icon: "calendar", label: "Add to meeting" }, clock] }, ...rest] };
  assert.deepEqual(parseWorld(JSON.parse(JSON.stringify(saved))).bots[0].suggestions, [clock]);
});

test("the time of a call names its day, its zone and a second day only when it has one", () => {
  const when = (startedAt, endedAt, zone = "America/Chicago") => whenOf({ startedAt, endedAt }, zone).replace(/\s/g, " ");
  assert.equal(when("2027-01-05T15:00:00Z", "2027-01-05T18:00:00Z"), "Tue, Jan 5, 2027, 9:00 AM to 12:00 PM CST");
  assert.equal(when("2027-01-05T15:00:00Z", "2027-01-05T18:00:00Z", "Asia/Tokyo"), "Wed, Jan 6, 2027, 12:00 AM to 3:00 AM GMT+9");
  assert.equal(when("2027-01-06T05:30:00Z", "2027-01-06T07:00:00Z"), "Tue, Jan 5, 2027, 11:30 PM to Wed, Jan 6, 1:00 AM CST");
  assert.equal(when("2027-01-05T15:00:00Z", null), "Tue, Jan 5, 2027, 9:00 AM CST");
});

test("lengths and minutes are counted in words", () => {
  const length = (minutes) => lengthOf({ startedAt: at, endedAt: new Date(Date.parse(at) + minutes * 60_000).toISOString() });
  assert.deepEqual([0.2, 1, 60, 61, 192].map(length), ["Less than a minute", "1 minute", "1 hour", "1 hour 1 minute", "3 hours 12 minutes"]);
  assert.equal(talkOf({ talk: 180, rest: 12 }), "180 minutes of discussion, plus 12 minutes of small talk and breaks");
  assert.equal(talkOf({ talk: 1, rest: 0 }), "1 minute of discussion");
  assert.deepEqual([0, 65_000, 3_725_900].map(clockOf), ["0:00", "1:05", "1:02:05"]);
  assert.match(nameOf({ title: null, startedAt: at }), /^Call on Tue, Dec 15$/);
});

test("a meeting is in one stage", () => {
  const stage = (state, report = "none", isLocal = false) => stageOf({ state, report, isLocal });
  assert.deepEqual(["starting", "recording", "stopping", "writing", "done"].map((state) => stage(state)), ["live", "live", "writing", "writing", "none"]);
  assert.deepEqual([stage("done", "ready"), stage("done", "failed"), stage("done", "none", true)], ["ready", "failed", "local"]);
});

test("the copied report leaves out an owner and a date that nobody named", async () => {
  sampleRecordings.showPast();
  const meeting = await sampleRecordings.open("demo-launch");
  const text = reportText(meeting, meeting.content, "UTC");
  assert.match(text, /^Tidepool 2\.0 launch plan\n\nWhen: Tue, Dec 15, 2026/);
  assert.match(text, /Length: 3 hours, 5 topics/);
  assert.match(text, /- Ask two more companies for a price for the security test\n {2}- Due: end of January\n {2}- Why: The first offer was \$18,000/);
  assert.doesNotMatch(text, /unassigned|null|undefined/i);
  const short = await sampleRecordings.open("demo-short");
  assert.match(reportText(short, short.content, "UTC"), /Nothing was decided, and nobody took on a task\.$/);
});
