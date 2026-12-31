import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, channel, openUsedWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

await openUsedWindow("");
Object.assign(document, { querySelectorAll: () => [], getElementById: () => ({}), querySelector: () => null });
let saved;
let list;
answers.save_document = ({ key, text }) => {
  if (key === "skydocked") saved = text;
};
answers.follow_routines = ({ updates }) => void (list = channel(updates));
answers.follow = ({ updates }) => channel(updates)({ kind: "opening", lastSeq: 0 });

const { core, native, saveNow, start, view } = await load("/src/ui/session.ts");
const { createBot, deleteBot, revisit, selectBot, sendAgain, sendMessage, startOver, writeMessage } = await load("/src/ui/actions.ts");
const { pending } = await load("/src/core/attachments/pending.ts");
const { overlays } = await load("/src/ui/overlay-state.ts");
await start();
native.followRoutines();

for (const reset of [false, true]) {
  const action = reset ? "Start over" : "Delete";
  test(`${action} keeps the chat and saved drafts until the shell accepts it`, async () => {
    const other = core.snapshot().bots[0].id;
    const target = core.createBot({ name: "Sam", color: "purple", shape: "crest" });
    if (reset) selectBot(target);
    selectBot(reset ? other : target);
    list({
      routines: [{ botId: target, id: "news", title: "News", schedule: { kind: "interval", everySeconds: 3600 }, paused: false }],
      runs: [],
    });
    const draft = (id) => ({ id: `follow-up-${id}`, sessionId: `session-${id}`, text: `draft-${id}` });
    view.set({
      drafts: { [target]: draft(target).text, [other]: draft(other).text },
      followUpAttempts: { [target]: draft(target), [other]: draft(other) },
      hiddenSuggestions: [target, other],
    });
    pending.set({ files: { [target]: [{ path: "one" }], [other]: [{ path: "two" }] } });
    assert.equal(await saveNow(), true);
    const original = saved;
    const state = () => ({
      selected: view.get().selected,
      routines: core.snapshot().bots.find(({ id }) => id === target)?.routines.map(({ id }) => id),
      draft: view.get().drafts[target],
      attempt: view.get().followUpAttempts?.[target],
      files: pending.get().files,
      saved: saved === original,
    });
    const before = state();
    assert.deepEqual(before.routines, ["news"]);
    const ids = core.snapshot().bots.map(({ id }) => id);

    const gate = Promise.withResolvers();
    const calls = [];
    answers.forget_bot = ({ botId }) => { calls.push(botId); return gate.promise; };
    answers.reset_conversations = ({ botIds }) => { calls.push(botIds); return gate.promise; };
    const run = () => reset ? startOver() : deleteBot(target);
    const changing = run();
    void run();
    if (reset) void deleteBot(target);
    else void startOver();
    await settled();
    assert.match(overlays.get().toast.text, /already checking/i);
    const waiting = state();
    gate.reject({ kind: "queued", message: target });
    await changing;
    await settled();
    assert.deepEqual(waiting, before);
    assert.deepEqual(state(), before);
    assert.deepEqual(calls, [reset ? ids : target]);
    const dialog = overlays.get().dialogs.at(-1);
    assert.equal(dialog.title, "Sam has queued messages");
    assert.match(dialog.body.props.text, /Cancel message/);
    assert.match(dialog.body.props.text, /Resume queue/);
    assert.equal(dialog.body.props.confirm, "Open chat");
    if (reset) {
      revisit(-1);
      assert.equal(view.get().selected, target);
      revisit(1);
      assert.equal(view.get().selected, other);
    }
    dialog.body.props.onSubmit();
    assert.equal(view.get().selected, target);
    overlays.set({ dialogs: [] });

    answers.forget_bot = answers.reset_conversations = () => { throw new Error("Skydocked is offline"); };
    if (reset) view.set({ recording: "simulated" });
    const beforeFailure = view.get();
    await run();
    assert.equal(overlays.get().toast.text, "Skydocked is offline");
    assert.deepEqual(view.get(), beforeFailure);
    assert.deepEqual(state().routines, ["news"]);

    answers.forget_bot = answers.reset_conversations = () => {};
    await run();
    await settled();
    if (reset) assert.equal(view.get().recording, null);
    const { world, view: stored } = JSON.parse(saved).value;
    assert.equal(world.bots.some(({ id }) => id === target), false);
    assert.equal(stored.selected, reset ? "chief-of-staff" : other);
    assert.deepEqual(stored.drafts, reset ? {} : { [other]: draft(other).text });
    assert.deepEqual(stored.followUpAttempts ?? {}, reset ? {} : { [other]: draft(other) });
    assert.deepEqual(stored.hiddenSuggestions, reset ? [] : [other]);
    assert.deepEqual(pending.get().files, reset ? {} : { [other]: [{ path: "two" }] });
  });
}

test("room anchors change only after deletion succeeds and preserve intervening moves", async () => {
  const { groupsOf } = await load("/src/core/arrangement.ts");
  const b = core.createBot({ name: "B", color: "blue", shape: "crest" });
  const a = core.createBot({ name: "A", color: "blue", shape: "crest" });
  const room = { id: "room", section: "", after: b };
  const sidebar = { sections: [], collapsed: [], rooms: [room] };
  view.set({ sidebar });
  const orderOnDisk = async () => {
    assert.equal(await saveNow(), true);
    const { world, view } = JSON.parse(saved).value;
    return groupsOf(world.bots, ["room"], view.sidebar).flatMap(({ entries }) => entries.map(({ id }) => id)).filter((id) => [a, b, "room"].includes(id));
  };
  answers.forget_bot = () => { throw { kind: "queued", message: b }; };
  await deleteBot(b);
  assert.deepEqual(await orderOnDisk(), [a, b, "room"]);
  overlays.set({ dialogs: [] });
  const gate = Promise.withResolvers();
  answers.forget_bot = () => gate.promise;
  view.set({ sidebar: { ...sidebar, rooms: [room, { ...room, id: "other" }] } });
  const deletion = deleteBot(b);
  assert.equal(view.get().sidebar.rooms[0].after, b);
  const moved = { id: "other", section: "Work", after: null };
  view.set({ sidebar: { sections: ["Work"], collapsed: ["Work"], rooms: [room, moved] } });
  gate.resolve();
  await deletion;
  assert.deepEqual(await orderOnDisk(), [a, "room"]);
  assert.deepEqual(view.get().sidebar, { sections: ["Work"], collapsed: ["Work"], rooms: [{ ...room, after: a }, moved] });
});

test("a Bot cannot be created and immediately lost while Start over is pending", async (t) => {
  const gate = Promise.withResolvers();
  const reset = answers.reset_conversations;
  t.after(() => { answers.reset_conversations = reset; });
  answers.reset_conversations = () => gate.promise;
  const look = { name: "Perry", color: "blue", shape: "crest" };
  const resetting = startOver();
  createBot(look);
  const warning = overlays.get().toast?.text;
  const during = core.snapshot().bots.map(({ name }) => name);
  gate.resolve();
  await resetting;
  assert.match(warning, /already checking/i);
  assert.ok(!during.includes(look.name));
  createBot(look);
  assert.equal(core.snapshot().bots.find(({ id }) => id === view.get().selected)?.name, look.name);
});

test("a slow deletion keeps a newer chat selection and does not restore a late attachment", async () => {
  const { attachFiles } = await load("/src/components/chat/attachments.ts");
  const gone = core.createBot({ name: "Jo", color: "purple", shape: "crest" });
  const kept = core.createBot({ name: "Ali", color: "purple", shape: "crest" });
  selectBot(gone);
  const saving = Promise.withResolvers();
  const file = Promise.withResolvers();
  answers.save_attachment = () => { saving.resolve(); return file.promise; };
  const attachment = attachFiles(gone, [new File(["notes"], "notes.txt")]);
  await saving.promise;

  const gate = Promise.withResolvers();
  answers.forget_bot = () => gate.promise;
  const deletion = deleteBot(gone);
  selectBot(kept);
  writeMessage(kept, "New draft");
  gate.resolve();
  await deletion;
  file.resolve("attachments/notes.txt");
  await attachment;
  assert.equal(view.get().selected, kept);
  assert.equal(view.get().drafts[kept], "New draft");
  assert.equal(pending.get().files[gone], undefined);
});

test("a send cannot reopen the chat being removed, and a refusal leaves the draft ready to send", async () => {
  const { watchRoster } = await load("/src/native/roster.ts");
  const sent = [];
  const rosters = [];
  answers.send_message = ({ botId, text }) => void sent.push([botId, text]);
  answers.multi_agent = ({ action }) => void rosters.push(action.bots.map(({ id }) => id));
  view.set({ prefs: { ...view.get().prefs, picksModel: false } });
  watchRoster({ get: () => ({ status: answers.desktop_status() }), subscribe() {} });
  const kept = core.createBot({ name: "Fern", color: "blue", shape: "crest" });
  for (const reset of [false, true]) {
    const id = core.createBot({ name: "Sam", color: "purple", shape: "crest" });
    selectBot(id);
    writeMessage(id, "Draft");
    await settled();
    const before = rosters.length;
    const gate = Promise.withResolvers();
    answers.forget_bot = answers.reset_conversations = () => gate.promise;
    const changing = reset ? startOver() : deleteBot(id);
    core.updateBot({ botId: kept, patch: { name: reset ? "Fern" : "F" } });
    sendMessage("Draft");
    sendAgain(id, "Retry");
    await settled();
    assert.equal(view.get().drafts[id], "Draft");
    assert.deepEqual(sent, []);
    assert.equal(rosters.length, before);
    if (reset) {
      gate.reject(new Error("Skydocked is offline"));
      await changing;
      sendMessage("Draft");
      await settled();
      assert.deepEqual(sent, [[id, "Draft"]]);
      assert.equal(rosters.at(-1).includes(id), true);
    } else {
      sendAgain(kept, "Keep working");
      assert.deepEqual(sent.splice(0), [[kept, "Keep working"]]);
      gate.resolve();
      await changing;
      await settled();
      assert.equal(rosters.at(-1).includes(id), false);
    }
    assert.equal(rosters.length, before + 1);
  }
});

test("Start over unregisters the Bot that keeps its id until agentd has its new chat", async () => {
  const { registeredBots, watchRoster } = await load("/src/native/roster.ts");
  answers.multi_agent = answers.reset_conversations = () => {};
  watchRoster({ get: () => ({ status: answers.desktop_status() }), subscribe() {} });
  await settled();
  assert.ok(registeredBots.get().ids.has("chief-of-staff"));
  const gate = Promise.withResolvers();
  answers.multi_agent = () => gate.promise;
  await startOver();
  await settled();
  assert.equal(registeredBots.get().ids.size, 0);
  gate.resolve();
  await settled();
  assert.ok(registeredBots.get().ids.has("chief-of-staff"));
});
