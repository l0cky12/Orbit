import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { suite } from "./checks.mjs";

const html = await readFile(new URL("../../app/dist/index.html", import.meta.url));
const server = createServer((_, response) => response.setHeader("Content-Type", "text/html").end(html));
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { check, run } = suite(`http://127.0.0.1:${server.address().port}/`);

function shellFixture() {
  const at = "2026-11-01T09:00:00.000Z";
  const draftId = "draft-card-1";
  let draft = { id: draftId, draft: { service: "slack", target: "#private", body: "Private draft text", threadTs: "" }, state: "pending", revision: 1, error: null, unconfirmed: false, sentAt: null };
  const summary = { bot: { id: "fixture", name: "Fixture Bot" }, openedAt: at, revision: 2 };
  const decisions = [
    { ...summary, kind: "approval", reason: "Write a file", source: { sessionId: "old-approval", callId: "approve-1" } },
    { ...summary, kind: "question", reason: "Answer a question", source: { sessionId: "old-question", callId: "ask-1" } },
    { ...summary, kind: "draft", reason: "Review a message draft", source: { sessionId: "old-draft", callId: "draft-1", draftId } },
  ];
  const open = new Set(decisions.map(({ kind }) => kind));
  const question = { id: "choice", prompt: "Original question?", options: [{ id: "one", label: "One" }] };
  const streams = {
    "old-approval": [
      { kind: "turn_started", text: "Write a fixture" },
      { kind: "tool_call", callId: "approve-1", tool: "write_file", input: { path: "original.txt" }, access: "needs_approval" },
      { kind: "waiting_approval", callId: "approve-1", reason: "Write original.txt" },
    ],
    "old-question": [
      { kind: "turn_started", text: "Ask about the fixture" },
      { kind: "tool_call", callId: "ask-1", tool: "ask_question", input: { questions: [question] }, access: "safe" },
      { kind: "tool_result", callId: "ask-1", status: "ok", output: "" },
      { kind: "turn_ended", status: "completed" },
    ],
  };
  const actions = [];
  const cursors = [];
  const fixture = {
    offline: false, actions, cursors, closeQuestion: () => open.delete("question"),
    uncertainMail() {
      draft = {
        ...draft, state: "failed", unconfirmed: true, revision: draft.revision + 1,
        draft: { service: "gmail", account: "fixture@example.test", to: "other@example.test", cc: "", bcc: "", subject: "Friday", threadId: "", body: "See you Friday" },
      };
    },
  };
  const answers = {
    home_status: () => ({ kind: "local" }),
    desktop_status: () => ({ agentd: { state: "connected", url: "http://127.0.0.1" }, shortcut: { state: "off" }, trayShown: true, openAtLogin: false }),
    load_documents: () => ({ onboarding_completed: JSON.stringify({ version: 1, value: true }) }),
    decision_inbox() {
      if (fixture.offline) throw { kind: "offline", message: "Fixture disconnected" };
      return { decisions: decisions.filter(({ kind }) => open.has(kind)) };
    },
    decision_events({ sessionId, after }) {
      const kind = sessionId === "old-approval" ? "approval" : "question";
      const settled = kind === "approval"
        ? { kind: "approval_decided", callId: "approve-1", decision: "deny" }
        : { kind: "turn_started", text: "Skipped", card: { callId: "ask-1", state: "dismissed" } };
      const history = streams[sessionId];
      const items = open.has(kind) ? history : [...history, settled];
      cursors.push([sessionId, after]);
      return { events: items.map((item, index) => ({ seq: index + 1, at, turnId: "turn-1", ...item })).filter(({ seq }) => seq > after).slice(0, 2) };
    },
    decide_run(args) {
      actions.push(args);
      open.delete("approval");
    },
    settle_question_card(args) {
      actions.push(args);
      open.delete("question");
    },
    draft_card({ id }) {
      if (id === draftId) return draft;
    },
    send_draft_card(args) {
      actions.push(args);
      throw new Error("Checking delivery must not send a message.");
    },
    discard_draft_card(args) {
      actions.push(args);
      open.delete("draft");
      draft = { ...draft, state: "discarded", revision: 2 };
      return draft;
    },
  };
  let serial = 0;
  Object.assign(globalThis, {
    fixture,
    isTauri: true,
    __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback: () => ++serial,
      unregisterCallback() {},
      invoke: async (command, args) => answers[command]?.(args) ?? null,
    },
  });
}

async function openInbox(t) {
  await t.call("Page.addScriptToEvaluateOnNewDocument", { source: `(${shellFixture})()` });
  await t.open(t.url);
  await t.act("decision-inbox");
  await t.see(".decision-inbox li", "Fixture Bot");
}

const countIs = (t, count) => t.until(`document.querySelectorAll(".decision-inbox li").length === ${count}`);
const openCard = (t, label) => t.mark(`[...document.querySelectorAll(".decision-inbox li button")].find((button) => button.innerText.includes(${JSON.stringify(label)}))`);
const back = (t) => t.click(".decision-inbox > button");

check("the inbox opens the original cards and removes each resolved reference", async (t) => {
  await openInbox(t);
  await countIs(t, 3);
  assert.equal(await t.evaluate(`/original\.txt|Original question|Private draft/.test(document.querySelector(".decision-inbox").innerText)`), false);
  await openCard(t, "Write a file");
  await t.see(".decision-inbox .approval", "Write original.txt");
  await t.act("approval-deny");
  await t.see(".decision-inbox", "Denied");
  await back(t);
  await countIs(t, 2);
  await openCard(t, "Answer a question");
  await t.see(".decision-inbox .question-card", "Original question?");
  await t.act("skip-question");
  await t.see(".decision-inbox .question-card", "Skipped");
  await back(t);
  await countIs(t, 1);
  await openCard(t, "Review a message draft");
  await t.until(`document.querySelector(".decision-inbox textarea")?.value === "Private draft text"`);
  await t.act("draft-send-discard");
  await t.see(".decision-inbox .draft-send", "Discarded");
  await back(t);
  await t.see(".decision-inbox", "No pending decisions");
  await countIs(t, 0);
  assert.deepEqual(await t.evaluate("fixture.actions"), [
    { sessionId: "old-approval", callId: "approve-1", allow: false },
    { id: "old-question", isRun: true, callId: "ask-1", settlement: { state: "dismissed" } },
    { id: "draft-card-1" },
  ]);
  assert.ok((await t.evaluate("fixture.cursors")).some(([id, after]) => id === "old-approval" && after === 2));
}, { query: "theme=dark" });

check("checking Gmail delivery never sends and a new draft revision needs another check", async (t) => {
  await openInbox(t);
  await t.evaluate("fixture.uncertainMail()");
  await openCard(t, "Review a message draft");
  await t.see(".decision-inbox .draft-send", "Check Sent");
  await t.gone('[data-action="draft-send-send"]');
  await t.click('.decision-inbox .draft-send input[type="checkbox"]');
  await t.see(".decision-inbox .draft-send", "Send anyway");
  await t.evaluate("fixture.uncertainMail()");
  await t.until(`!document.querySelector('.decision-inbox [data-action="draft-send-send"]')`, 7_000);
  assert.deepEqual(await t.evaluate("fixture.actions"), []);
}, { query: "theme=light" });

check("the inbox marks its cached list stale and picks up a decision from another device", async (t) => {
  await openInbox(t);
  await t.evaluate("fixture.offline = true");
  await t.until(`document.querySelector(".decision-inbox")?.innerText.includes("Decision list may be out of date")`, 7_000);
  await countIs(t, 3);
  await t.evaluate("fixture.closeQuestion(); fixture.offline = false");
  await t.until(`document.querySelectorAll(".decision-inbox li").length === 2`, 7_000);
  assert.equal(await t.evaluate(`document.querySelector(".decision-inbox").innerText.includes("Answer a question")`), false);
}, { query: "theme=dark" });

try {
  await run(process.argv.slice(2));
} finally {
  server.close();
}
