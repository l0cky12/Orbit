import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { answers, openWindow } from "./shell.mjs";
import { load } from "./vite.mjs";

process.env.TZ = "America/Chicago";
const { createNative } = await load("/src/native/core.ts");
const { createRoutineSuggestions } = await load("/src/native/routine-suggestions.ts");
const { previewSchedule } = await load("/src/components/routines/schedule-preview.ts");
const { changeOf, placeListing } = await load("/src/native/routines.ts");

const tasks = "mcp__orbit-tasks__list_tasks";
const calendar = "mcp__orbit-calendar__list_events";
const at = "2026-12-15T15:00:00.000Z";
const account = "skydocked-fixture@example.test";
const schedule = { kind: "cron", expression: "0 9 * * 1-5", timezone: "America/Chicago" };
const offer = {
  id: "offer-1", kind: "starter", service: "tasks", title: "Friday task review",
  source: "list-0123", limit: 7, timezone: schedule.timezone,
  prompt: "Summarize open Google Tasks and call out overdue tasks.", schedule, account, tool: tasks,
  provider: "fixture-provider", model: "fixture-model", approval: "ask", expiresAt: new Date(Date.now() + 600_000).toISOString(),
};
const events = (turnId, tool = tasks, input = { account, includeCompleted: false }) =>
  [
    { kind: "turn_started", text: "Show my open Google Tasks" },
    { kind: "tool_call", callId: "call", tool, input, access: "safe" },
    { kind: "tool_result", callId: "call", status: "ok", output: "[]" },
    { kind: "assistant_message", content: [{ type: "text", text: "No open tasks." }] },
    { kind: "turn_ended", status: "completed", reason: "done" },
  ].map((event, index) => ({ ...event, turnId, seq: 11 + index, at }));

function setup(answers = {}) {
  const calls = [];
  let enabled = answers.enabled ?? true;
  let visible = true;
  let dismissed = false;
  const suggestions = createRoutineSuggestions({
    routineSuggestionSettings: answers.settings ?? (async () => ({ enabled })),
    setRoutineSuggestionSettings: async (next, reset) => {
      enabled = next;
      if (reset) dismissed = false;
      return { enabled };
    },
    suggestRoutine: async (turn) => {
      calls.push(["suggest", turn]);
      if (answers.check) return answers.check(turn);
      return { suggestion: answers.suggest ? await answers.suggest() : dismissed ? null : { ...offer } };
    },
    dismissRoutineSuggestion: async (ref) => {
      calls.push(["dismiss", ref]);
      dismissed = true;
    },
    createSuggestedRoutine: async (ref, draft) => {
      calls.push(["create", ref, draft]);
      return answers.create ? answers.create() : "routine-1";
    },
  }, () => visible);
  suggestions.setBot("bot");
  return { suggestions, calls, show: (next) => { visible = next; }, enabled: (next) => { enabled = next; } };
}

const live = { sessionId: "session", after: 10 };
const emit = (suggestions, values, evidence = live) =>
  suggestions.update("bot", { kind: "events", events: values, live: evidence });
const flush = () => new Promise((resolve) => setImmediate(resolve));
const ref = { botId: "bot", sessionId: "session", offerId: offer.id };

test("a visible desktop send reaches the offer route only after a live reply and successful turn end", async () => {
  const { suggestions, calls } = setup();
  const follows = new Map();
  let sent;
  const core = createNative({
    routineSuggestions: suggestions,
    shell: {
      follow: async (id, update) => void follows.set(id, update),
      sendMessage: async (message) => { sent = message; },
    },
    saved: { read: () => undefined, write() {} },
    onRefused() {},
    onArrived() {},
    onTrouble: assert.fail,
    onNews() {},
    onTurnEnded() {},
  });
  await core.load();
  await suggestions.refresh();
  const botId = core.snapshot().bots[0].id;
  suggestions.setBot(botId);
  const update = follows.get(botId);
  update({ kind: "opening", lastSeq: 10 });
  core.send({ botId, text: "Show my open Google Tasks" });
  const read = events(sent.turnId);
  update({ kind: "events", events: read.slice(0, -1), live });
  assert.deepEqual(calls, []);
  update({ kind: "events", events: read.slice(-1), live });
  await flush();
  assert.deepEqual(calls, [["suggest", { botId, sessionId: live.sessionId, turnId: sent.turnId, timezone: "America/Chicago" }]]);
  assert.deepEqual(suggestions.store.get().offer, { botId, sessionId: live.sessionId, replyId: "t14", offer });
  suggestions.setBot("another");
  core.open("another");
  core.adopt(core.snapshot(), [botId]);
  suggestions.setBot(botId);
  assert.equal(suggestions.store.get().offer, null, "Home replaced the original conversation while another Bot was open");
});

test("history, reconnect, other sends, voice and mixed or failed turns make no offer request", async () => {
  const { suggestions, calls, show } = setup();
  await suggestions.refresh();
  const read = events("turn");
  emit(suggestions, read);
  for (const [changed, evidence] of [
    [read, { ...live, after: 15 }],
    [[{ ...read[0], voiceCall: "offline" }, ...read.slice(1)], live],
    [[{ ...read[0], from: { kind: "teammate" } }, ...read.slice(1)], live],
    [[{ ...read[0], assisted: true }, ...read.slice(1)], live],
    [[...read.slice(0, 2), { ...read[1], seq: 13, callId: "second", tool: "mcp__orbit-tasks__create_task" }, ...read.slice(2)], live],
    [[...read.slice(0, 2), { ...read[2], status: "error" }, ...read.slice(3)], live],
    [[...read.slice(0, -1), { ...read.at(-1), status: "failed" }], live],
    [events("turn", tasks, { account, includeCompleted: true }), live],
    [events("turn", calendar, { account, from: "2026-12-14T06:00:00Z", until: "2026-12-15T06:00:00Z" }), live],
    [events("turn", calendar, { account, from: "2026-12-15T15:00:00Z", until: "2026-12-15T16:00:00Z" }), live],
  ]) {
    suggestions.sent("bot", "turn");
    emit(suggestions, changed, evidence);
  }
  suggestions.sent("bot", "turn");
  emit(suggestions, read.slice(0, 3));
  suggestions.update("bot", { kind: "disconnected" });
  emit(suggestions, read.slice(3), { ...live, after: 12 });
  suggestions.sent("bot", "turn");
  show(false);
  emit(suggestions, read);
  await flush();
  assert.deepEqual(calls, []);
});

test("today's Calendar read can show a repeat offer", async () => {
  const repeat = { ...offer, service: "calendar", kind: "repeat", tool: calendar };
  const { suggestions } = setup({ suggest: () => repeat });
  await suggestions.refresh();
  suggestions.sent("bot", "turn");
  emit(suggestions, events("turn", calendar, { account, from: "2026-12-15T06:00:00Z", until: "2026-12-16T06:00:00Z" }));
  await flush();
  assert.deepEqual(suggestions.store.get().offer?.offer, repeat);
});

test("a foreground read that finishes while away is considered once on return, after checking consent", async () => {
  for (const active of [true, false]) {
    const { suggestions, calls, show, enabled } = setup();
    await suggestions.refresh();
    suggestions.sent("bot", "turn");
    show(false);
    emit(suggestions, events("turn"));
    await flush();
    assert.deepEqual(calls, []);
    enabled(active);
    show(true);
    // Clearing the unread badge can update the Bot before the focus listener runs.
    suggestions.setBot("bot");
    const checking = suggestions.refresh();
    suggestions.setBot("bot");
    assert.deepEqual(calls, []);
    await checking;
    suggestions.setBot("bot");
    await flush();
    assert.deepEqual(calls.map(([name]) => name), active ? ["suggest"] : []);
    assert.equal(suggestions.store.get().offer?.replyId, active ? "t14" : undefined);
  }
});

test("a failed focus check waits for fresh consent before asking about a recent reply", async () => {
  for (const active of [true, false]) {
    let settings = { enabled: true };
    async function readSettings() {
      if (!settings) throw new Error("Unavailable");
      return settings;
    }
    const { suggestions, calls, show } = setup({ settings: readSettings });
    await suggestions.refresh();
    suggestions.sent("bot", "turn");
    show(false);
    emit(suggestions, events("turn"));
    settings = null;
    show(true);
    await suggestions.refresh();
    suggestions.setBot("bot", false);
    suggestions.setBot("bot");
    await flush();
    assert.deepEqual(calls, []);
    assert.equal(suggestions.store.get().offer, null);
    settings = { enabled: active };
    await suggestions.refresh();
    await flush();
    assert.equal(calls.length, active ? 1 : 0);
    assert.equal(suggestions.store.get().offer?.replyId, active ? "t14" : undefined);
  }
});

test("a covered chat resumes just the recent reply and drops it after expiry or a session reset", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  for (const state of ["recent", "expired", "cleared", "disconnected", "reset"]) {
    const { suggestions, calls } = setup();
    await suggestions.refresh();
    suggestions.sent("bot", "turn");
    suggestions.setBot("bot", false);
    emit(suggestions, events("turn"));
    assert.deepEqual(calls, []);
    if (state === "expired") t.mock.timers.tick(600_001);
    if (state === "reset") suggestions.invalidate();
    if (state === "cleared" || state === "disconnected") suggestions.update("bot", { kind: state });
    suggestions.setBot("bot", true);
    await flush();
    assert.deepEqual(calls.map(([name]) => name), state === "recent" ? ["suggest"] : [], state);
  }
});

test("nothing is tracked or requested while suggestions are off", async () => {
  const { suggestions, calls } = setup({ enabled: false });
  await suggestions.refresh();
  suggestions.sent("bot", "turn");
  emit(suggestions, events("turn"));
  await flush();
  assert.deepEqual(calls, []);
  assert.equal(suggestions.store.get().offer, null);
});

test("consent must be enabled before the manual send and is rechecked on refresh", async () => {
  const { suggestions, calls, enabled } = setup({ enabled: false });
  await suggestions.refresh();
  const read = events("turn");
  suggestions.sent("bot", "turn");
  await suggestions.changeSettings(true);
  emit(suggestions, read);
  assert.deepEqual(calls, []);
  suggestions.sent("bot", "turn");
  enabled(false);
  await suggestions.refresh();
  emit(suggestions, read);
  assert.deepEqual(calls, []);
});

test("leaving the window or covering the chat keeps the current review without tracking background sends", async () => {
  const delayed = Promise.withResolvers();
  const { suggestions, calls, show } = setup({ suggest: () => delayed.promise });
  await suggestions.refresh();
  suggestions.sent("bot", "turn");
  emit(suggestions, events("turn"));
  show(false);
  delayed.resolve(offer);
  await flush();
  const shown = suggestions.store.get().offer;
  assert.ok(shown);
  show(true);
  suggestions.setBot("bot", false);
  suggestions.sent("bot", "covered");
  emit(suggestions, events("covered"));
  suggestions.setBot("bot", true);
  await flush();
  assert.deepEqual(calls.map(([name]) => name), ["suggest"]);
  assert.equal(suggestions.isCurrent(shown), true);
  await suggestions.dismiss(shown);
});

test("a late offer waits for its own Bot and never follows the user into another chat", async () => {
  const delayed = Promise.withResolvers();
  const { suggestions, calls } = setup({ suggest: () => delayed.promise });
  await suggestions.refresh();
  suggestions.sent("bot", "turn");
  emit(suggestions, events("turn"));
  suggestions.setBot("another");
  delayed.resolve(offer);
  await flush();
  assert.equal(suggestions.store.get().offer, null);
  suggestions.update("another", { kind: "disconnected" });
  suggestions.setBot("bot");
  const shown = suggestions.store.get().offer;
  assert.deepEqual(shown, { botId: "bot", sessionId: "session", replyId: "t14", offer });
  suggestions.setBot("another");
  assert.equal(suggestions.store.get().offer, null);
  await assert.rejects(suggestions.dismiss(shown), /no longer available/);
  suggestions.setBot("bot");
  assert.equal(suggestions.isCurrent(shown), true);
  suggestions.update("bot", { kind: "cleared" });
  await assert.rejects(suggestions.dismiss(shown), /no longer available/);
  await assert.rejects(suggestions.create(shown, { title: offer.title, prompt: offer.prompt, schedule }), /no longer available/);
  assert.deepEqual(calls.map(([name]) => name), ["suggest"]);
});

test("clearing an old chat releases a queued lookup for the new Bot", async () => {
  const delayed = Promise.withResolvers();
  let first = true;
  const { suggestions, calls } = setup({ suggest() {
    if (!first) return { ...offer, id: "other" };
    first = false;
    return delayed.promise;
  } });
  await suggestions.refresh();
  suggestions.sent("bot", "turn");
  emit(suggestions, events("turn"));
  suggestions.setBot("another");
  suggestions.sent("another", "second");
  suggestions.update("another", { kind: "events", events: events("second"), live: { ...live, sessionId: "new" } });
  assert.equal(calls.length, 1);
  suggestions.update("bot", { kind: "cleared" });
  await flush();
  assert.deepEqual(calls.map(([, turn]) => turn.sessionId), ["session", "new"]);
  delayed.resolve(offer);
  await flush();
  assert.equal(suggestions.store.get().offer?.offer.id, "other");
  suggestions.setBot("bot");
  assert.equal(suggestions.store.get().offer, null);
});

test("a parked or in-flight suggestion cannot outlive its session, connection or consent", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  for (const phase of ["pending", "received"]) {
    for (const reason of ["cleared", "disconnected", "replaced", "offline", "settings", "expired"]) {
      const delayed = Promise.withResolvers();
      const { suggestions } = setup({ suggest: () => delayed.promise });
      const draft = { ...offer, expiresAt: new Date(Date.now() + 600_000).toISOString() };
      await suggestions.refresh();
      suggestions.sent("bot", "turn");
      emit(suggestions, events("turn"));
      suggestions.setBot("another");
      if (phase === "received") {
        delayed.resolve(draft);
        await flush();
      }
      if (reason === "cleared" || reason === "disconnected") suggestions.update("bot", { kind: reason });
      if (reason === "replaced") suggestions.invalidate("bot");
      if (reason === "offline") suggestions.setBot(null);
      if (reason === "settings") {
        await suggestions.changeSettings(false);
        await suggestions.changeSettings(true);
      }
      if (reason === "expired") t.mock.timers.tick(600_001);
      suggestions.setBot("bot");
      delayed.resolve(draft);
      await flush();
      assert.equal(suggestions.store.get().offer, null, phase + " " + reason);
    }
  }
});

test("dismissal is sent to the owning session and reset allows another offer", async () => {
  const { suggestions, calls } = setup();
  await suggestions.refresh();
  const finish = async (turnId) => {
    suggestions.sent("bot", turnId);
    emit(suggestions, events(turnId));
    await flush();
  };
  await finish("turn");
  await suggestions.dismiss(suggestions.store.get().offer);
  assert.deepEqual(calls[1], ["dismiss", ref]);
  await finish("next");
  assert.equal(suggestions.store.get().offer, null);
  await suggestions.changeSettings(true, true);
  await finish("again");
  assert.equal(suggestions.store.get().offer.offer.id, offer.id);
});

test("save forwards the edited title, full prompt and timed schedule once", async () => {
  const delayed = Promise.withResolvers();
  const { suggestions, calls } = setup({ create: () => delayed.promise });
  await suggestions.refresh();
  suggestions.sent("bot", "turn");
  emit(suggestions, events("turn"));
  await flush();
  const shown = suggestions.store.get().offer;
  const draft = { title: "Monday planning", prompt: "Give a task summary.\n".repeat(12), schedule: { ...schedule, expression: "25 8 * * 1" } };
  const preview = previewSchedule(draft.schedule, new Date(at));
  assert.equal(preview.runs.length, 5);
  assert.notEqual(preview.runs[0].getDay(), 2);
  const saving = suggestions.create(shown, draft);
  await assert.rejects(suggestions.create(shown, draft), /already saving/);
  assert.deepEqual(calls[1], ["create", ref, draft]);
  delayed.resolve("routine-1");
  assert.equal(await saving, "routine-1");
  assert.equal(suggestions.store.get().offer, null);
});

test("the routines listing keeps a full prompt and a title-only edit preserves an external schedule", () => {
  const expectedPrompt = "Keep these instructions.\n".repeat(30);
  const external = { kind: "cron", expression: "0 8 1 * MON#2", timezone: "Europe/Paris" };
  const stored = { id: "routine-1", botId: "bot", title: "Edited title", prompt: expectedPrompt, paused: false, schedule: external };
  const [routine] = placeListing(
    { bots: [{ id: "bot" }], conversations: {} },
    { routines: [stored], runs: [] },
  ).bots[0].routines;
  assert.equal(routine.prompt, expectedPrompt);
  assert.deepEqual(changeOf(stored, { ...routine, title: "A new title" }), { title: "A new title" });
  assert.deepEqual(changeOf(stored, { ...routine, prompt: expectedPrompt + "One more line." }), { prompt: expectedPrompt + "One more line." });
});

test("a reviewed routine keeps the access marker even when its title and prompt match", () => {
  const stored = { id: "saved", botId: "bot", title: "Summary", prompt: "Summary", paused: true, restrictedRead: true, schedule };
  const [routine] = placeListing({ bots: [{ id: "bot" }], conversations: {} }, { routines: [stored], runs: [] }).bots[0].routines;
  assert.equal(routine.restrictedRead, true);
  assert.equal(routine.prompt, stored.prompt);
  assert.deepEqual(changeOf(stored, { ...routine, title: "My summary" }), { title: "My summary" });
});

test("the access review shows the fixed Google source and item limit independently of the prompt", async () => {
  openWindow("");
  const { ReadDetails } = await load("/src/components/routines/suggestions/ReadAccess.tsx");
  const render = (change) => renderToStaticMarkup(createElement(ReadDetails, { read: { ...offer, ...change } }));
  const tasks = render({ prompt: "A new prompt" });
  for (const part of [offer.source, account, "7 open tasks", offer.provider, offer.model, "Follows your Permissions settings"]) assert.ok(tasks.includes(part), part);
  const agenda = render({ service: "calendar", source: "planning@example.test", approval: "allow", tool: calendar });
  for (const part of ["planning@example.test", "7 events", "America/Chicago", "Follows your Permissions settings"]) assert.ok(agenda.includes(part), part);
});

test("an expired or withdrawn review keeps the fields but cannot create a routine", async () => {
  openWindow("");
  const { RoutineForm } = await load("/src/components/routines/RoutineForm.tsx");
  const render = (current, expiresAt) => renderToStaticMarkup(createElement(RoutineForm, {
    botId: "bot",
    review: { current, offer: { ...offer, expiresAt }, details: "Review access", create: assert.fail },
  }));
  const valid = render(true, offer.expiresAt);
  assert.doesNotMatch(valid, /no longer available/);
  assert.match(valid, /<button type="submit"[^>]*>Create routine/);
  for (const html of [render(false, offer.expiresAt), render(true, new Date(0).toISOString())]) {
    assert.match(html, /no longer available/);
    assert.match(html, /name="title"/);
    assert.match(html, /name="prompt"/);
    assert.match(html, /<button type="submit"[^>]*disabled/);
  }
});

test("the Tauri bridge serializes settings, lookup, dismissal and guarded creation", async () => {
  openWindow("");
  const { shell } = await load("/src/native/bridge.ts");
  const requests = [];
  for (const command of [
    "routine_suggestion_settings", "set_routine_suggestion_settings", "suggest_routine", "dismiss_routine_suggestion", "create_suggested_routine", "routine_read_access",
  ]) answers[command] = (data) => { requests.push([command, data]); return command === "suggest_routine" ? { suggestion: offer } : null; };
  await shell.routineSuggestionSettings();
  await shell.setRoutineSuggestionSettings(false, true);
  const turn = { botId: "bot", sessionId: "session", turnId: "turn", timezone: "America/Chicago" };
  assert.deepEqual(await shell.suggestRoutine(turn), { suggestion: offer });
  await shell.suggestRoutine({ ...turn, count: true });
  await shell.dismissRoutineSuggestion(ref);
  const draft = { title: offer.title, prompt: offer.prompt, schedule };
  await shell.createSuggestedRoutine(ref, draft);
  await shell.routineReadAccess("saved");
  await shell.routineReadAccess("saved", "reviewed-state");
  assert.deepEqual(requests, [
    ["routine_suggestion_settings", {}],
    ["set_routine_suggestion_settings", { enabled: false, resetDismissals: true }],
    ["suggest_routine", turn],
    ["suggest_routine", { ...turn, count: true }],
    ["dismiss_routine_suggestion", ref],
    ["create_suggested_routine", { ...ref, draft }],
    ["routine_read_access", { routineId: "saved" }],
    ["routine_read_access", { routineId: "saved", review: "reviewed-state" }],
  ]);
});

test("the chat offer shows the proposed time and explains repeats without exposing the account or prompt", async () => {
  openWindow("");
  const { RoutineSuggestion } = await load("/src/components/routines/suggestions/Suggestion.tsx");
  const render = (change) => renderToStaticMarkup(createElement(RoutineSuggestion, { shown: { offer: { ...offer, ...change } } }));
  const starter = render({ schedule: { ...schedule, expression: "0 9 * * 5" } });
  assert.match(starter, /Fridays at 9:00 AM/);
  assert.doesNotMatch(starter, /three days/);
  const repeat = render({ kind: "repeat", service: "calendar", schedule: { ...schedule, expression: "30 8 * * 1-5" } });
  assert.match(repeat, /Weekdays at 8:30 AM/);
  assert.match(repeat, /checked your calendar around this time on three days/);
  for (const row of [starter, repeat]) {
    assert.ok(!row.includes(account) && !row.includes(offer.prompt));
    assert.match(row, /Review routine/);
    assert.match(row, /Dismiss/);
  }
});

test("only the verified reply can count a read, once, while consent and the chat remain current", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  for (const reason of ["count", "expired", "switched", "cleared", "off", "ineligible"]) {
    const { suggestions, calls } = setup({
      check: ({ count }) => count ? { counted: true, suggestion: { ...offer, kind: "repeat" } } : { eligible: reason !== "ineligible", suggestion: null },
    });
    await suggestions.refresh();
    suggestions.sent("bot", "turn");
    const read = events("turn");
    read[0].text = "¿Qué tareas tengo?";
    emit(suggestions, read);
    await flush();
    assert.equal(suggestions.store.get().offer, null);
    assert.equal(suggestions.countAction("bot", "t13"), undefined);
    assert.equal(suggestions.countAction("other", "t14"), undefined);
    const count = suggestions.countAction("bot", "t14");
    if (reason === "ineligible") {
      assert.equal(count, undefined);
      continue;
    }
    assert.ok(count);
    if (reason === "expired") t.mock.timers.tick(600_001);
    if (reason === "switched") suggestions.setBot("another");
    if (reason === "cleared") suggestions.update("bot", { kind: "cleared" });
    if (reason === "off") await suggestions.changeSettings(false);
    assert.equal(await count(), reason === "count");
    assert.equal(await count(), false);
    assert.equal(calls.length, reason === "count" ? 2 : 1);
    if (reason === "count") {
      assert.deepEqual(calls[1][1], { ...calls[0][1], count: true });
      assert.equal(suggestions.store.get().offer.offer.kind, "repeat");
    }
  }
});

test("the routine action follows the device language and has an English fallback", async () => {
  openWindow("");
  const { countReadText } = await load("/src/components/chat/menus.tsx");
  for (const [locale, label] of [["es-MX", "Contar para rutinas"], ["de", "Für Routinen mitzählen"], ["fr-CA", "Compter pour les routines"], ["en", "Count for routines"], ["ja", "Count for routines"]]) {
    assert.equal(countReadText(locale).label, label);
  }
});
