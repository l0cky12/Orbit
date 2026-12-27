import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { answers, openWindow } from "./shell.mjs";
import { load } from "./vite.mjs";

openWindow();
const { decisionOwners } = await load("/src/core/decisions.ts");
const { createDecisionReminders } = await load("/src/native/decision-reminders.ts");
const { shell } = await load("/src/native/bridge.ts");

const counts = [{ botId: "editor", count: 1 }, { routineId: "weekly", count: 2 }];

test("the reminder excludes archived Bots and their routines but the manual inbox can still open them", () => {
  const bots = [
    { id: "editor", routines: [{ id: "weekly" }] },
    { id: "archived", hidden: true, routines: [{ id: "later" }] },
  ];
  const owners = decisionOwners(bots, "reminder");
  assert.equal(owners.count([...counts, { botId: "archived", count: 8 }, { routineId: "later", count: 1 }, { botId: "gone", count: 3 }]), 3);
  assert.equal(owners.includes({ bot: { id: "editor" } }), true);
  assert.equal(owners.includes({ bot: { id: "archived" } }), false);
  assert.equal(owners.includes({ bot: { id: null }, routineId: "weekly" }), true);
  assert.equal(owners.includes({ bot: { id: null }, routineId: "later" }), false);
  assert.equal(owners.includes({ bot: { id: "editor" }, routineId: "removed" }), false);
  assert.equal(owners.includes({ bot: { id: null } }), false);
  const inbox = decisionOwners(bots, "inbox");
  assert.equal(inbox.includes({ bot: { id: "archived" } }), true);
  assert.equal(inbox.includes({ bot: { id: null }, routineId: "later" }), true);
  assert.equal(inbox.includes({ bot: { id: null } }), true);
  assert.equal(inbox.includes({ bot: { id: "another-workspace" } }), false);
  assert.equal(inbox.includes({ bot: { id: null }, routineId: "removed" }), false);
});

test("the reminder requests counts only and still allows an older inbox to open manually", async () => {
  const calls = [];
  const old = { decisions: [{ kind: "question" }] };
  answers.decision_inbox = (args) => {
    calls.push(args);
    return old;
  };
  assert.deepEqual(await shell.decisionCounts(), []);
  assert.deepEqual(await shell.decisionInbox(), old.decisions);
  assert.deepEqual(calls[0], { countsOnly: true });
  assert.ok(!calls[1]?.countsOnly);
});

test("a burst of changes during one lookup triggers only one fresh read, and drops the old result", async () => {
  const pending = [];
  const reminder = createDecisionReminders(() => new Promise((resolve) => pending.push(resolve)));
  reminder.refresh();
  await setImmediate();
  assert.equal(pending.length, 0);
  reminder.setActive(true);
  await setImmediate();
  for (let n = 0; n < 50; n++) reminder.refresh();
  assert.equal(pending.length, 1);
  pending[0]([{ botId: "hidden", count: 50 }]);
  await setImmediate();
  assert.equal(pending.length, 2);
  assert.deepEqual(reminder.store.get().counts, []);
  pending[1](counts);
  await setImmediate();
  assert.deepEqual(reminder.store.get().counts, counts);
  reminder.refresh();
  await setImmediate();
  reminder.setActive(false);
  pending[2](counts);
  await setImmediate();
  assert.deepEqual(reminder.store.get().counts, []);
  assert.equal(pending.length, 3);
});

test("a failed lookup clears stale counts until the next focus", async () => {
  let offline = false;
  const reminder = createDecisionReminders(async () => {
    if (offline) throw new Error("offline");
    return counts;
  });
  reminder.setActive(true);
  await setImmediate();
  assert.deepEqual(reminder.store.get().counts, counts);
  offline = true;
  reminder.refresh();
  await setImmediate();
  assert.deepEqual(reminder.store.get().counts, []);
  offline = false;
  reminder.refresh();
  await setImmediate();
  assert.deepEqual(reminder.store.get().counts, counts);
});

test("snooze ignores late results, expires once after an hour and never hides the manual inbox", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let requests = 0;
  const first = Promise.withResolvers();
  const reminder = createDecisionReminders(async () => ++requests === 1 ? first.promise : counts);
  reminder.setActive(true);
  await setImmediate();
  reminder.snooze();
  first.resolve(counts);
  reminder.setActive(false);
  reminder.setActive(true);
  reminder.refresh();
  t.mock.timers.tick(3_599_999);
  await setImmediate();
  assert.equal(requests, 1);
  assert.deepEqual(reminder.store.get().counts, []);
  assert.equal(reminder.store.get().snoozed, true);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(requests, 2);
  assert.deepEqual(reminder.store.get().counts, counts);
  assert.equal(reminder.store.get().snoozed, false);
  reminder.snooze();
  reminder.reset();
  await setImmediate();
  assert.deepEqual(reminder.store.get().counts, counts);
  t.mock.timers.tick(3_600_000);
  await setImmediate();
  assert.equal(requests, 3);
});
