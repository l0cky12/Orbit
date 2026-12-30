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

  const { openRoom, closeRoom } = await load("/src/components/multi-agent/state.ts");
  for (const inRoom of [true, false]) {
    if (inRoom) openRoom("room");
    else closeRoom();
    for (const focused of [true, false]) {
      page.focused = focused;
      core.updateBot({ botId: bot.id, patch: { unread: false } });
      const before = notices.length;
      t.mock.timers.tick(12000);
      await flush();
      assert.equal(notices.length - before, Number(inRoom || !focused));
      assert.equal(!!currentBot().unread, inRoom);
    }
  }
  page.focused = true;
});

test("task wall time survives the spring gap for tomorrow and for an undated task", async (t) => {
  const { taskMinute, taskTime } = await load("/src/core/reminders.ts");
  const { openReminder } = await load("/src/components/reminders/Editor.tsx");
  const { overlays } = await load("/src/ui/overlay-state.ts");
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-03-08T12:00Z") });
  const minute = taskMinute("02:30");
  assert.equal(minute, 150);
  assert.throws(() => taskMinute("24:00"), /valid time/);
  for (const date of ["2026-03-09", null]) {
    const plan = { source: { message: 14 }, label: "Check", kind: "task", owner: "Me", date, at: Date.now(), taskMinute: minute,
      link: { service: "tasks", email: "a@example.test", container: "@default" } };
    assert.equal(taskTime(plan), "02:30");
    openReminder({ botId: "pip", ...plan, item: { id: "task", version: 1, plan } });
    const html = renderToStaticMarkup(overlays.get().dialogs.at(-1).body);
    assert.match(html, /name="time"[^>]*value="02:30"/);
  }
});

test("a failed first list retries while visible, keeps the last good list and stops on an empty success", async (t) => {
  const { watchReminders } = await load("/src/components/reminders/client.ts");
  const events = new EventTarget();
  const original = window.addEventListener;
  window.addEventListener = events.addEventListener.bind(events);
  window.removeEventListener = events.removeEventListener.bind(events);
  t.after(() => {
    window.addEventListener = original;
    delete window.removeEventListener;
    delete document.hidden;
    delete answers.chat_reminders;
  });
  const seen = [];
  const calls = [];
  const items = [{ id: "one", plan: {} }];
  answers.chat_reminders = ({ botId, action }) => {
    calls.push({ botId, ...action });
    if (calls.length === 3) return { items };
    if (calls.length >= 5) return { items: [] };
    throw new Error("offline");
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const tick = async ms => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
  const stop = watchReminders("pip", state => seen.push(state));
  await tick(0);
  assert.deepEqual(seen.at(-1), { items: [], unavailable: true });
  await tick(2000);
  await tick(3999);
  assert.equal(calls.length, 2);
  await tick(1);
  assert.deepEqual(seen.at(-1), { items, unavailable: false });
  assert.deepEqual(calls[2], { kind: "list", botId: "pip", verify: true });
  await tick(30000);
  assert.deepEqual(seen.at(-1), { items, unavailable: true });
  document.hidden = true;
  await tick(30000);
  assert.equal(calls.length, 4);
  document.hidden = false;
  events.dispatchEvent(new Event("visibilitychange"));
  await tick(0);
  assert.deepEqual(seen.at(-1), { items: [], unavailable: false });
  await tick(60000);
  assert.equal(calls.length, 5);
  stop();
});
