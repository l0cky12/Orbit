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
  const summary = { bot: { id: "chief-of-staff", name: "Fixture Bot" }, openedAt: at, revision: 2 };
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
    offline: false, counts: 0, lists: 0, actions, cursors, closeQuestion: () => open.delete("question"),
    moveApproval(id) {
      decisions[0].bot = { id, name: "Archive test" };
    },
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
    decision_inbox({ countsOnly } = {}) {
      if (fixture.offline) throw { kind: "offline", message: "Fixture disconnected" };
      if (countsOnly) {
        fixture.counts++;
        const counts = decisions.filter(({ kind }) => open.has(kind)).map(({ bot }) => ({ botId: bot.id, count: 1 }));
        return { counts: [...counts, { botId: "another-workspace", count: 7 }] };
      }
      fixture.lists++;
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
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
    __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback: () => ++serial,
      unregisterCallback() {},
      invoke: async (command, args) => answers[command]?.(args) ?? null,
    },
  });
}

async function openDesktop(t) {
  await t.call("Page.addScriptToEvaluateOnNewDocument", { source: `(${shellFixture})()` });
  await t.open(t.url);
}

async function openInbox(t) {
  await openDesktop(t);
  await t.act("decision-inbox");
  await t.see(".decision-inbox li", "Fixture Bot");
}

const countIs = (t, count) => t.until(`document.querySelectorAll(".decision-inbox li").length === ${count}`);
const openCard = (t, label) => t.mark(`[...document.querySelectorAll(".decision-inbox li button")].find((button) => button.innerText.includes(${JSON.stringify(label)}))`);
const back = (t) => t.click(".decision-inbox > button");
const checkCardFits = async (t) => {
  const fits = await t.evaluate(`(() => {
    const inbox = document.querySelector(".decision-inbox");
    const { left, right } = inbox.getBoundingClientRect();
    return inbox.scrollWidth <= inbox.clientWidth && [...inbox.querySelectorAll(".card-actions button")].every((button) => {
      const rect = button.getBoundingClientRect();
      return rect.left >= left && rect.right <= right;
    });
  })()`);
  assert.ok(fits, "All decision actions must be reachable without scrolling horizontally");
};

check("returning to the desktop refreshes a count without loading cards or private details", async (t) => {
  await openDesktop(t);
  await t.see(".decision-reminder", "3 pending decisions");
  assert.equal(await t.evaluate('document.querySelector(".decision-reminder").innerText.trim()'), "3 pending decisions");
  assert.deepEqual(await t.evaluate("[fixture.lists, fixture.cursors, fixture.actions]"), [0, [], []]);
  await t.evaluate('fixture.closeQuestion(); window.dispatchEvent(new Event("focus"))');
  await t.see(".decision-reminder", "2 pending decisions");
  await t.act("review-decisions");
  await countIs(t, 2);
  assert.deepEqual(await t.evaluate("fixture.actions"), []);
}, { query: "theme=light" });

check("snoozing leaves the original inbox available and stops background lookups", async (t) => {
  await openDesktop(t);
  await t.see(".decision-reminder", "3 pending decisions");
  await t.click('[aria-label="Snooze decisions for one hour"]');
  await t.gone(".decision-reminder");
  const before = await t.evaluate("fixture.counts");
  await t.evaluate('window.dispatchEvent(new Event("focus"))');
  await t.act("decision-inbox");
  await countIs(t, 3);
  assert.equal(await t.evaluate("fixture.counts"), before);
  await t.see(".decision-inbox > button", "Show reminders again");
  await t.click(".decision-inbox > button");
  await t.key("Escape");
  await t.see(".decision-reminder", "3 pending decisions");
}, { query: "theme=dark" });

check("a question settled elsewhere is rechecked before opening its source", async (t) => {
  await openInbox(t);
  await t.evaluate("fixture.closeQuestion()");
  await openCard(t, "Answer a question");
  await countIs(t, 2);
  assert.deepEqual(await t.evaluate("[fixture.cursors, fixture.actions]"), [[], []]);
}, { query: "theme=dark" });

check("an archived Bot stays quiet but its approval still opens in the manual inbox", async (t) => {
  await openDesktop(t);
  await t.act("create-bot");
  await t.click('dialog[open] input[name="name"]');
  await t.type("Archive test");
  await t.click('dialog[open] [type="submit"]');
  await t.gone("dialog[open]");
  const current = '#sidebar [data-bot][aria-current="true"]';
  await t.see(current, "Archive test");
  await t.evaluate(`fixture.moveApproval(document.querySelector('${current}').dataset.bot)`);
  await t.click(current, "right");
  await t.pick("Archive");
  await t.see("#archived summary", "Archived (1)");
  await t.evaluate('window.dispatchEvent(new Event("focus"))');
  await t.see(".decision-reminder", "2 pending decisions");
  await t.act("review-decisions");
  await countIs(t, 2);
  await t.key("Escape");
  await t.act("decision-inbox");
  await countIs(t, 3);
  await openCard(t, "Write a file");
  await t.see(".decision-inbox .approval", "Write original.txt");
  assert.deepEqual(await t.evaluate("fixture.actions"), []);
}, { query: "theme=light" });

check("the inbox opens the original cards and removes each resolved reference", async (t) => {
  await openInbox(t);
  await countIs(t, 3);
  assert.equal(await t.evaluate(`/original\.txt|Original question|Private draft/.test(document.querySelector(".decision-inbox").innerText)`), false);
  await openCard(t, "Write a file");
  await t.see(".decision-inbox .approval", "Write original.txt");
  await checkCardFits(t);
  await t.act("approval-deny");
  await t.see(".decision-inbox", "Denied");
  await back(t);
  await countIs(t, 2);
  await openCard(t, "Answer a question");
  await t.see(".decision-inbox .question-card", "Original question?");
  await checkCardFits(t);
  await t.act("skip-question");
  await t.see(".decision-inbox .question-card", "Skipped");
  await back(t);
  await countIs(t, 1);
  await openCard(t, "Review a message draft");
  await t.until(`document.querySelector(".decision-inbox textarea")?.value === "Private draft text"`);
  await checkCardFits(t);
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
  await checkCardFits(t);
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
