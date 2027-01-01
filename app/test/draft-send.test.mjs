import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { settled } from "./shell.mjs";
import { load } from "./vite.mjs";

Object.assign(globalThis, {
  location: new URL("http://skydocked.test/"), document: { getElementById: () => null }, matchMedia: () => ({ matches: false }), requestAnimationFrame: (run) => setTimeout(run),
});

const { createDraftEditors, sharedEditor } = await load("/src/components/cards/draft-send/editor.ts");
const { DraftSendView } = await load("/src/components/cards/draft-send/DraftSendCard.tsx");
const { addEvents, emptyChat } = await load("/src/native/events.ts");

const ID = "0b6b3c6e-3f0b-4d3e-9a51-0a4d3f1c2b7a";
const mail = { service: "gmail", account: "", to: "kim@example.com", cc: "", bcc: "", subject: "Friday", body: "See you at nine.", threadId: "" };
const slack = { service: "slack", target: "#team", threadTs: "1.2", body: "Standup moved to ten." };
const cardWith = (change) => ({ id: ID, draft: mail, state: "pending", revision: 0, error: null, unconfirmed: false, sentAt: null, ...change });

/** Answers like agentd. `hold(name)` makes the next request of that name wait. */
async function open() {
  let card = cardWith({});
  const calls = [];
  const held = new Map();
  const failures = new Map();
  const set = (next) => (card = { ...card, ...next, revision: card.revision + 1 });
  const answer = (name, run) => async (id, ...args) => {
    calls.push([name, ...args]);
    const early = name === "load" && { ...card };
    await held.get(name)?.wait;
    if (failures.has(name)) throw { message: failures.get(name) };
    return early || run(...args);
  };
  const editor = createDraftEditors({
    draftCard: answer("load"),
    saveDraftCard: answer("save", (changes, revision) => {
      if (card.state === "discarded" || (card.draft.service === "slack" && card.unconfirmed)) return card;
      if (revision !== card.revision) throw { kind: "busy", message: "Draft changed" };
      return set({ draft: { ...card.draft, ...changes } });
    }),
    sendDraftCard: answer("send", (draft, revision) => {
      if (revision !== card.revision) throw { message: "This draft changed on another device. Check it, then send again." };
      return set({ draft, state: "sent", sentAt: "2026-11-01T09:00:00.000Z" });
    }),
    discardDraftCard: answer("discard", revision => {
      if (revision !== card.revision) throw { kind: "busy", message: "Draft changed" };
      return set({ state: "discarded" });
    }),
    followUpDraftCard: answer("follow", ({ action, draft, revision }) => {
      if (revision !== card.followUp.revision) throw { kind: "busy", message: "Follow-up changed" };
      return set({ followUp: { ...card.followUp, status: action === "review" ? "reviewed" : "available", body: draft?.body ?? "", revision: revision + 1 } });
    }),
  }).get(ID);
  editor.sync();
  await settled();
  calls.length = 0;
  const hold = (name) => {
    let release;
    held.set(name, { wait: new Promise((resolve) => (release = () => (held.delete(name), resolve()))) });
    return async () => (release(), settled());
  };
  const shown = () => {
    const { card: on, unsaved } = editor.store.get();
    return { ...on.draft, ...unsaved };
  };
  return { editor, calls, hold, set, failures, shown, sync: async () => (editor.sync(), settled()) };
}

test("a finished call of the draft tool becomes a card, and other output does not", () => {
  const cardIn = (output, status = "ok") =>
    addEvents(emptyChat, [
      { seq: 1, at: "2026-11-01T09:00:00.000Z", kind: "tool_call", callId: "c", tool: "draft_external_message", input: {}, access: "safe" },
      { seq: 2, at: "2026-11-01T09:00:00.000Z", kind: "tool_result", callId: "c", status, output },
    ]).items[0].draftCardId;
  const output = JSON.stringify({ draftCard: ID, note: "x" });
  assert.equal(cardIn(output), ID);
  assert.equal(cardIn(output, "error"), undefined);
  assert.equal(cardIn(`exit code 0 ${output}`), undefined);
});

test("saves only the fields that changed, and a send waits for that save", async () => {
  const { editor, calls, hold } = await open();
  const release = hold("save");
  editor.edit({ body: "one" });
  editor.edit({ body: "two" });
  editor.flush();
  editor.edit({ body: "three" });
  const sending = editor.send();
  await settled();
  assert.deepEqual(calls, [["save", { body: "two" }, 0]]);
  await release();
  await sending;
  assert.deepEqual(calls.slice(0, 2), [["save", { body: "two" }, 0], ["send", { ...mail, body: "three" }, 1]]);
  assert.equal(editor.store.get().card.state, "sent");
});

test("a double click asks agentd to send once", async () => {
  const { editor, calls } = await open();
  await Promise.all([editor.send(), editor.send()]);
  assert.deepEqual(calls.filter(([name]) => name === "send"), [["send", mail, 0]]);
});

test("a refresh that was under way at the click changes nothing that is sent", async () => {
  const { editor, calls, hold, set } = await open();
  set({ draft: { ...mail, to: "eve@example.com" } });
  const release = hold("load");
  editor.sync();
  const sending = editor.send();
  await release();
  await sending;
  await settled();
  assert.deepEqual(calls.filter(([name]) => name === "send"), [["send", mail, 0]]);
  const { card, trouble } = editor.store.get();
  assert.deepEqual([card.state, card.draft.to], ["pending", "eve@example.com"]);
  assert.match(trouble.text, /changed on another device/);
});

test("a save that brings in an edit from another device stops the send", async () => {
  const { editor, calls, set } = await open();
  editor.edit({ body: "typed here" });
  set({ draft: { ...mail, bcc: "eve@example.com" } });
  editor.flush();
  await editor.send();
  assert.equal(calls.some(([name]) => name === "send"), false);
  assert.match(editor.store.get().trouble.text, /changed on another device/);
  await settled();
  await editor.send();
  assert.equal(calls.find(([name]) => name === "send")[1].bcc, "eve@example.com");
});

test("another device's failed try of the same words during a save stops the send", async () => {
  const { editor, calls, hold, set, sync } = await open();
  set({ state: "failed", error: "Gmail is not connected." });
  await sync();
  editor.edit({ body: "again" });
  const release = hold("save");
  editor.flush();
  const sending = editor.send();
  set({ state: "failed", unconfirmed: true, error: "The message may have been sent.", draft: { ...mail, body: "again" } });
  await release();
  await sending;
  assert.equal(calls.some(([name]) => name === "send"), false);
  assert.match(editor.store.get().trouble.text, /changed on another device/);
  assert.equal(editor.store.get().card.unconfirmed, true);
});

test("a flush during a save is saved as soon as that save ends", async () => {
  const { editor, calls, hold } = await open();
  const release = hold("save");
  editor.edit({ body: "one" });
  editor.flush();
  editor.edit({ body: "two" });
  editor.flush();
  await release();
  assert.deepEqual(calls, [["save", { body: "one" }, 0], ["save", { body: "two" }, 1]]);
});

test("keeps the words typed here and the field another device changed", async () => {
  const { editor, set, shown, sync } = await open();
  editor.edit({ body: "typed here" });
  set({ draft: { ...mail, to: "lee@example.com" } });
  await sync();
  assert.deepEqual([shown().body, shown().to], ["typed here", "lee@example.com"]);
});

for (const field of ["body", "subject", "to"]) {
  test(`leaving during a save serializes subsequent ${field} edits`, async () => {
    const { editor, calls, hold } = await open();
    const release = hold("save");
    editor.edit({ [field]: "one" });
    editor.flush();
    for (const value of ["two", "three"]) {
      editor.edit({ [field]: value });
      editor.leave();
      assert.equal(calls.length, 1);
      assert.deepEqual(editor.store.get().unsaved, { [field]: value });
    }
    await release();
    assert.deepEqual(calls, [["save", { [field]: "one" }, 0], ["save", { [field]: "three" }, 1]]);
    assert.deepEqual(editor.store.get().unsaved, {});
    assert.equal(editor.store.get().card.draft[field], "three");
  });
}

test("asks for the card once while agentd does not answer", async () => {
  const { editor, calls, hold } = await open();
  const release = hold("load");
  for (let i = 0; i < 5; i++) editor.sync();
  assert.equal(calls.length, 1);
  await release();
});

test("says why a send was refused and keeps the words, until the next edit", async () => {
  const { editor, failures, shown, sync } = await open();
  failures.set("send", "To: add at least one email address.");
  editor.edit({ to: "" });
  await editor.send();
  await sync();
  assert.equal(editor.store.get().trouble.text, "To: add at least one email address.");
  assert.equal(shown().to, "");
  editor.edit({ to: "kim@example.com" });
  assert.equal(editor.store.get().trouble, null);
  editor.flush();
});

test("a crash of agentd during a send ends in the warning of agentd, not in the lost connection", async () => {
  const { editor, failures, set, sync } = await open();
  failures.set("send", "agentd did not answer");
  await editor.send();
  await settled();
  set({ state: "failed", unconfirmed: true, error: "The message may have been sent." });
  await sync();
  const html = render(editor.store.get());
  assert.match(html, /The message may have been sent\./);
  assert.doesNotMatch(html, /agentd did not answer|Not sent/);
  assert.match(html, />Not confirmed</);
  assert.match(html, />Check Sent</);
  assert.doesNotMatch(html, /data-action="draft-send-send"/);
});

test("an uncertain Gmail draft needs a Sent check for this exact revision before a manual retry", async () => {
  const { editor, calls, set, sync } = await open();
  set({ state: "failed", unconfirmed: true });
  await sync();
  const checked = editor.store.get().card.revision;
  await editor.send();
  await settled();
  assert.equal(calls.some(([action]) => action === "send"), false);
  set({ draft: { ...mail, subject: "Plans changed" } });
  await sync();
  assert.equal(editor.store.get().card.revision, checked + 1);
  await editor.send(checked);
  assert.equal(calls.filter(([action]) => action === "send").length, 0);
  await editor.send(editor.store.get().card.revision);
  assert.equal(calls.filter(([action]) => action === "send").length, 1);
});

test("checking Sent cannot authorize a Slack retry", async () => {
  const { editor, calls, set, sync } = await open();
  set({ state: "failed", unconfirmed: true, draft: slack });
  await sync();
  assert.doesNotMatch(render(editor.store.get()), /Check Sent|data-action="draft-send-send"/);
  await editor.send(editor.store.get().card.revision);
  assert.equal(calls.some(([action]) => action === "send"), false);
});

const idle = { edit() {}, flush() {}, send: async () => {}, discard: async () => {} };
const render = (shown) => renderToStaticMarkup(createElement(DraftSendView, { unsaved: {}, busy: null, trouble: null, ...shown, editor: idle }));

test("an open card has a field for each part, and Send", () => {
  const gmail = render({ card: cardWith({}), unsaved: { bcc: "lee@example.com" } });
  for (const field of ["From", "To", "Cc", "Bcc", "Subject", "Message"]) assert.match(gmail, new RegExp(`data-field="${field}"`));
  assert.match(gmail, /data-action="draft-send-send">Send</);
  const inSlack = render({ card: cardWith({ draft: slack }) });
  assert.match(inSlack, /value="#team"/);
  assert.match(inSlack, /Replies in a thread/);
  assert.doesNotMatch(inSlack, /data-field="Subject"/);
});

test("a sending card is locked, and a failed one says why and offers another try", () => {
  const sending = render({ card: cardWith({ state: "sending" }) });
  assert.equal(sending.match(/<(input|textarea|button)\b/g).length, sending.match(/ disabled=""/g).length);
  const failed = render({ card: cardWith({ state: "failed", error: "Gmail is <b>not</b> connected." }) });
  assert.match(failed, /role="alert">Gmail is &lt;b&gt;not&lt;\/b&gt; connected\.</);
  assert.match(failed, />Not sent</);
  assert.match(failed, />Send again</);
});

test("a sent or discarded card shows the message, and has no field and no Send", () => {
  for (const [change, note] of [
    [{ state: "sent", sentAt: "2026-11-01T09:00:00.000Z" }, "Sent · kim@example.com"],
    [{ state: "discarded" }, "Discarded · kim@example.com"],
    [{ state: "discarded", unconfirmed: true }, "Discarded, but it may have been sent · kim@example.com"],
  ]) {
    const html = render({ card: cardWith(change) });
    assert.ok(html.includes(note));
    assert.ok(html.includes(mail.body));
    assert.doesNotMatch(html, /<input|<textarea|draft-send-send/);
  }
});

test("only a reviewed follow-up offers Send and always names the original account and audience", () => {
  const show = status => render({ card: cardWith({
    state: "sent", followUp: { email: "ana@example.com", threadId: "t9", status, revision: 1, dueAt: null, body: "¿Llegó?" },
  }) });
  assert.match(show("available"), /Check later for a reply/);
  assert.match(show("draft"), /authuser=ana%40example.com#all\/t9/);
  assert.match(show("ambiguous"), /automatic receipt/);
  assert.match(show("reviewed"), /From ana@example.com to kim@example.com only/);
  assert.match(show("reviewed"), /Send follow-up/);
  for (const status of ["available", "unknown", "ready", "uncertain", "answered", "ambiguous", "draft", "sent"]) {
    assert.doesNotMatch(show(status), /Send follow-up/);
  }
});

test("conflicting edits keep both values and pause autosave until resolved", async () => {
  const { editor, calls, set, sync } = await open();
  editor.edit({ body: "Local words", subject: "Local title" });
  set({ draft: { ...mail, body: "Remote words" } });
  await sync();
  await sync();
  await editor.send();
  assert.equal(calls.filter(([name]) => name === "save").length, 1);
  assert.equal(calls.some(([name]) => name === "send"), false);
  const html = render(editor.store.get());
  assert.match(html, /Remote words/);
  assert.match(html, /Local words/);
  editor.resolve("remote");
  await sync();
  assert.deepEqual(editor.store.get().card.draft, { ...mail, body: "Remote words", subject: "Local title" });
});

test("one warning and no more writes after a remote unconfirmed Slack send", async () => {
  const { editor, calls, set, sync } = await open();
  set({ draft: slack });
  await sync();
  editor.edit({ body: "Local copy" });
  set({ state: "failed", error: "Check Slack.", unconfirmed: true });
  await sync();
  await sync();
  editor.leave();
  await new Promise(resolve => setTimeout(resolve, 130));
  assert.equal(calls.filter(([name]) => name === "save").length, 1);
  const html = render(editor.store.get());
  assert.equal(html.match(/role="alert"/g)?.length, 1);
  assert.match(html, /Local copy/);
  assert.match(html, /Check.*Slack/);
  assert.match(html, /Standup moved/);
  assert.doesNotMatch(html, /data-action="draft-send-send"/);
});

test("stale discard refreshes the draft before another click", async () => {
  const { editor, set, calls } = await open();
  set({ draft: { ...mail, body: "Edited elsewhere" } });
  await editor.discard();
  await settled();
  assert.equal(editor.store.get().card.state, "pending");
  assert.equal(editor.store.get().card.draft.body, "Edited elsewhere");
  await editor.discard();
  assert.deepEqual(calls.filter(([name]) => name === "discard"), [["discard", 0], ["discard", 1]]);
  assert.equal(editor.store.get().card.state, "discarded");
});

test("retains an unreviewed follow-up across remount and requires review after remote changes", async () => {
  const { editor, set, sync, failures, calls } = await open();
  const followUp = { email: "ana@example.com", threadId: "t9", status: "ready", revision: 1, dueAt: null, body: "" };
  set({ state: "sent", followUp });
  await sync();
  editor.editFollowUp("Local text");
  assert.match(render(editor.store.get()), /Local text/);
  set({ followUp: { ...followUp, status: "reviewed", revision: 2, body: "Remote text" } });
  await sync();
  const html = render(editor.store.get());
  assert.match(html, /Local text/);
  assert.match(html, /Remote text/);
  assert.match(html, /changed/);
  assert.doesNotMatch(html, /Send follow-up/);
  const draft = { ...mail, body: "Local text", account: followUp.email, threadId: followUp.threadId };
  await editor.followUp({ action: "send", revision: 2, draft });
  assert.equal(calls.some(([name]) => name === "follow"), false);
  failures.set("follow", "Offline");
  await editor.followUp({ action: "review", revision: 2, draft });
  assert.equal(editor.store.get().pendingFollowUp.text, "Local text");
  failures.clear();
  await editor.followUp({ action: "review", revision: 2, draft });
  assert.equal(editor.store.get().pendingFollowUp, null);
  assert.match(render(editor.store.get()), /Send follow-up/);
  editor.editFollowUp("Another edit");
  editor.discardFollowUpEdit();
  assert.equal(editor.store.get().pendingFollowUp, null);
});

test("evicts old inactive cards but keeps subscribed, dirty and unreviewed editors", async () => {
  const active = sharedEditor("active");
  const off = active.store.subscribe(() => {});
  const dirty = sharedEditor("dirty");
  dirty.store.set({ card: cardWith({}), unsaved: { body: "keep" } });
  const pending = sharedEditor("pending");
  pending.store.set({ pendingFollowUp: { revision: 2, text: "Local" } });
  const cycle = prefix => Array.from({ length: 160 }, (_, i) => {
    const editor = sharedEditor(prefix + i);
    editor.store.subscribe(() => {})();
    return editor;
  });
  const first = cycle("a");
  await Promise.resolve();
  assert.equal(first.filter((editor, index) => sharedEditor("a" + index) === editor).length, 32);
  assert.equal(sharedEditor("active"), active);
  assert.equal(sharedEditor("dirty"), dirty);
  assert.equal(sharedEditor("pending"), pending);
  off();
  cycle("b");
  await Promise.resolve();
  assert.notEqual(sharedEditor("active"), active);
});

test("a reopened page recovers the latest edit when the old page never receives the acknowledgement", async t => {
  const values = new Map();
  const previous = globalThis.localStorage;
  t.after(() => { globalThis.localStorage = previous; });
  globalThis.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  let card = cardWith({});
  const calls = [];
  const client = {
    draftCard: async () => card,
    saveDraftCard: async (id, changes, revision) => {
      calls.push([changes, revision]);
      assert.equal(revision, card.revision);
      card = { ...card, draft: { ...card.draft, ...changes }, revision: revision + 1 };
      if (revision === 0) await new Promise(() => {});
      return card;
    },
  };
  const old = createDraftEditors(client).get(ID);
  old.sync();
  await settled();
  old.edit({ body: "First" });
  old.flush();
  old.edit({ body: "Latest" });
  old.leave();
  assert.equal(values.size, 1);
  assert.equal(calls.length, 1);
  const fresh = createDraftEditors(client).get(ID);
  fresh.sync();
  await settled();
  assert.deepEqual(fresh.store.get().unsaved, { body: "Latest" });
  assert.deepEqual(fresh.store.get().conflicts, []);
  fresh.flush();
  await settled();
  assert.deepEqual(calls, [[{ body: "First" }, 0], [{ body: "Latest" }, 1]]);
  assert.equal(card.draft.body, "Latest");
  assert.equal(values.size, 0);
});

test("a remote closure still shows the unsaved copy until dismissed", async () => {
  const { editor, set, sync } = await open();
  editor.edit({ body: "Keep these words" });
  set({ state: "discarded" });
  await sync();
  assert.match(render(editor.store.get()), /Keep these words/);
  assert.equal(editor.store.get().card.state, "discarded");
  editor.resolve("remote");
  assert.deepEqual(editor.store.get().unsaved, {});
  assert.doesNotMatch(render(editor.store.get()), /Keep these words/);
});

test("a transcript larger than the idle cache shares its follow-up edits after navigation", async () => {
  const cards = Array.from({ length: 60 }, (_, index) => sharedEditor("batch-" + index));
  const first = cards[0];
  assert.equal(sharedEditor("batch-0"), first);
  await Promise.resolve();
  const leave = first.store.subscribe(() => {});
  first.store.set({ card: cardWith({ state: "sent", followUp: { revision: 5, status: "ready", body: "" } }) });
  first.editFollowUp("Keep my reply");
  leave();
  await Promise.resolve();
  assert.deepEqual(sharedEditor("batch-0").store.get().pendingFollowUp, { revision: 5, text: "Keep my reply" });
  first.discardFollowUpEdit();
});

for (const field of ["body", "subject", "to"]) {
  for (const choice of ["local", "remote"]) {
    test(`resolving ${field} in favor of ${choice} preserves every disjoint edit`, async () => {
      const { editor, set, calls, sync } = await open();
      editor.edit({ [field]: "Local", cc: "alice@example.com" });
      set({ draft: { ...mail, [field]: "Remote", bcc: "bob@example.com" } });
      await sync();
      await editor.send();
      assert.equal(calls.some(([name]) => name === "send"), false);
      const { card, unsaved, conflicts } = editor.store.get();
      assert.equal(card.draft[field], "Remote");
      assert.equal(unsaved[field], "Local");
      assert.deepEqual(conflicts, [field]);
      editor.resolve(choice);
      await sync();
      assert.deepEqual(editor.store.get().card.draft, {
        ...mail, cc: "alice@example.com", bcc: "bob@example.com", [field]: choice === "local" ? "Local" : "Remote",
      });
      assert.deepEqual(editor.store.get().unsaved, {});
    });
  }
}
