import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { answers, openWindow, page } from "./shell.mjs";
import { load } from "./vite.mjs";

process.env.TZ = "America/New_York";
openWindow("");
const { localDate, readLocal } = await load("/src/core/reminders.ts");

test("local reminders distinguish both 1:30 hours and reject nonexistent times", () => {
  const time = "2030-11-03T01:30";
  for (const later of [false, true]) {
    const at = readLocal(time, later);
    assert.equal(new Date(at).toISOString(), later ? "2030-11-03T06:30:00.000Z" : "2030-11-03T05:30:00.000Z");
    assert.equal(localDate(at), time);
  }
  assert.throws(() => readLocal("2030-03-10T02:30", false), /valid local time/);
});

test("the private editor starts from the selected words and keeps the second hour when editing", async () => {
  const { openReminder } = await load("/src/components/reminders/Editor.tsx");
  const { overlays } = await load("/src/ui/overlay-state.ts");
  const plan = { source: { message: 14 }, label: "Bring a note", kind: "remind", owner: "Me", at: Date.parse("2030-11-03T06:30Z") };
  openReminder({ botId: "pip", ...plan, item: { id: "example", version: 1, plan }, days: [0, 3, 4] });
  const html = renderToStaticMarkup(overlays.get().dialogs.at(-1).body);
  for (const phrase of ["Bring a note", "Ask if I heard back", "Track until done", "Prepare for an event", "Watch a Google task", "Quiet hours", "second occurrence", "Save reminder"]) {
    assert.ok(html.includes(phrase), phrase);
  }
  assert.match(html, /<input[^>]*name="later"[^>]*checked=""/);
  assert.equal((html.match(/<input[^>]*name="day"[^>]*checked=""/g) ?? []).length, 3);
});

test("a due reminder uses a private desktop preview and stays quiet in the active chat", async (t) => {
  const { core, currentBot, start } = await load("/src/ui/session.ts");
  const { runReminders } = await load("/src/components/reminders/client.ts");
  const notices = [];
  answers.notify = ({ notice }) => { notices.push(notice); };
  await start();
  const bot = currentBot();
  assert.ok(core.snapshot().bots.includes(bot));
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  answers.claim_reminders = () => ({ bots: [bot.id], delay: 12000 });
  runReminders();
  await flush();
  assert.equal(notices.length, 1);
  assert.equal(notices[0].title, "Private reminder");
  assert.equal(notices[0].body, "Open Skydocked to review it.");
  page.focused = true;
  t.mock.timers.tick(12000);
  await flush();
  assert.equal(notices.length, 1);
});
