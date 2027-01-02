import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/?freeze");
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.requestAnimationFrame = () => 0;
const { search } = await load("/src/components/dialogs/palette.tsx");

const routine = (id, title, on = true) => ({ id, title, when: "Daily at 07:30", on });
const bot = (id, name, routines = [], more = {}) => ({ id, name, preview: "", routines, ...more });
const skill = (slug, name, description) => ({ slug, name, description });
const says = (id, md) => ({ id, kind: "text", from: "bot", md });
const find = (query, { bots = [], skills = [], conversations = {}, library = {} }) => search(query, { bots, skills, conversations, library });
const rows = (results) => results.map(({ group, label, note }) => [group, label, note]);
const labels = (results, group) => results.filter((result) => result.group === group).map(({ label }) => label);

const picks = [
  skill("meeting-notes", "Meeting notes", "Use for a transcript."),
  skill("status", "Weekly report", "Use for the Friday summary."),
];

test("a skill is found by a part of its name or its slug, in any letter case", () => {
  assert.deepEqual(rows(find("EETING N", { skills: picks })), [["Skills", "Meeting notes", "Use for a transcript."]]);
  assert.deepEqual(rows(find("  meeting-n ", { skills: picks })), [["Skills", "Meeting notes", "Use for a transcript."]]);
  assert.deepEqual(rows(find("status", { skills: picks })), [["Skills", "Weekly report", "Use for the Friday summary."]]);
});

test("a skill that only its description matches comes after everything else", () => {
  const skills = [skill("key-audit", "Key audit", "Use for a vault."), skill("vault", "Vault rules", "Use for keys.")];
  const found = find("vault", { skills });
  assert.deepEqual(found.map(({ group, label }) => [group, label]), [["Skills", "Vault rules"], ["Settings", "Vault"], ["Skills · by description", "Key audit"]]);
});

test("connectors and Google lead to Apps, and Settings has no page for them", () => {
  for (const query of ["connectors", "google"]) assert.deepEqual(rows(find(query, {})), [["Commands", "Apps", undefined]]);
});

test("a routine shows its Bot and whether it is paused, across Bots and hidden ones", () => {
  const bots = [
    bot("pip", "Pip", [routine("r1", "Morning brief"), routine("r2", "Friday brief", false)]),
    bot("quill", "Quill", [routine("r3", "News digest"), routine("r4", "Brief for Monday")], { hidden: true }),
  ];
  assert.deepEqual(rows(find("brief", { bots })), [
    ["Routines", "Morning brief", "Pip"],
    ["Routines", "Friday brief", "Pip · Paused"],
    ["Routines", "Brief for Monday", "Quill"],
  ]);
});

test("the groups that were there keep their order, and names come before messages", () => {
  const found = find("settings", {
    bots: [bot("s", "Settings Bot", [routine("r1", "Check settings")])],
    skills: [skill("tidy", "Tidy settings", "Use to tidy."), skill("other", "Other", "Use for settings.")],
    conversations: { s: { phase: "ready", items: [says("m1", "Your settings are saved")] } },
    library: { s: [{ name: "settings.json" }] },
  });
  const groups = found.map(({ group }) => group).filter((group, i, all) => group !== all[i - 1]);
  assert.deepEqual(groups, ["Bots", "Skills", "Routines", "Messages", "Library", "Settings", "Skills · by description"]);
});

test("long lists stop at five rows in each group", () => {
  const nine = Array.from({ length: 9 }, (_, i) => i);
  const found = find("tide", {
    bots: [bot("pip", "Pip", nine.map((i) => routine(`r${i}`, `Tide ${i}`)))],
    skills: [...nine.map((i) => skill(`tide-${i}`, `Tide ${i}`, "Use.")), ...nine.map((i) => skill(`sea-${i}`, `Sea ${i}`, "Use for a tide."))],
  });
  const first = ["Tide 0", "Tide 1", "Tide 2", "Tide 3", "Tide 4"];
  assert.deepEqual(labels(found, "Skills"), first);
  assert.deepEqual(labels(found, "Skills · by description"), []);
  assert.deepEqual(labels(found, "Routines"), first);
});

test("the names and the descriptions of skills share the five rows", () => {
  const skills = Array.from({ length: 9 }, (_, i) => (i % 2 ? skill(`s${i}`, `Tide ${i}`, "Use.") : skill(`s${i}`, `Sea ${i}`, "Use for a tide.")));
  const found = find("tide", { skills });
  assert.deepEqual(labels(found, "Skills"), ["Tide 1", "Tide 3", "Tide 5", "Tide 7"]);
  assert.deepEqual(labels(found, "Skills · by description"), ["Sea 0"]);
});

test("an empty query shows no skills and no routines", () => {
  const found = find("  ", { bots: [bot("pip", "Pip", [routine("r1", "Morning brief")])], skills: picks });
  assert.deepEqual([...new Set(found.map(({ group }) => group))], ["Bots", "Commands"]);
});

test("nothing is found when no name matches", () => {
  assert.deepEqual(find("zzzz", { bots: [bot("pip", "Pip", [routine("r1", "Morning brief")])], skills: picks }), []);
});

const hits = (...list) => ({ hits: list, total: list.length });
const messagesIn = (results) => results.filter(({ group }) => group === "Messages").map(({ key, label, parts, note }) => ({ key, label, parts, note }));

test("messages that agentd found come in its order, without Markdown, and name an archived Bot", () => {
  const bots = [bot("pip", "Pip"), bot("quill", "Quill", [], { hidden: true })];
  const found = hits({ botId: "quill", seq: 9, snippet: ["The **high\n", "tide", "** is at `six`"] }, { botId: "pip", seq: 4, snippet: ["", "Tide", " tables"] });
  assert.deepEqual(messagesIn(search("tide", { bots, skills: [], conversations: {}, library: {}, found })), [
    { key: "message quill t9", label: "The high tide is at six", parts: ["The high ", "tide", " is at six"], note: "Quill · Archived" },
    { key: "message pip t4", label: "Tide tables", parts: ["", "Tide", " tables"], note: "Pip" },
  ]);
});

test("the loaded conversations are searched when agentd gives no answer or finds nothing", () => {
  const world = { bots: [bot("pip", "Pip")], skills: [], library: {}, conversations: { pip: { phase: "ready", items: [says("t4", "Low tides")] } } };
  const expected = [{ key: "message pip t4", label: "Low tides", parts: ["Low t", "ide", "s"], note: "Pip" }];
  assert.deepEqual(messagesIn(search("ide", world)), expected);
  assert.deepEqual(messagesIn(search("ide", { ...world, found: hits() })), expected);
});

test("message search keeps literal underscores in loaded conversations and agentd snippets", () => {
  const world = { bots: [bot("pip", "Pip")], skills: [], library: {}, conversations: { pip: { phase: "ready", items: [says("t4", "Review `tide_report.zip`")] } } };
  const found = hits({ botId: "pip", seq: 4, snippet: ["Review `", "tide_report.zip", "`"] });
  const expected = [{ key: "message pip t4", label: "Review tide_report.zip", parts: ["Review ", "tide_report.zip", ""], note: "Pip" }];
  assert.deepEqual(messagesIn(search("tide_report.zip", world)), expected);
  assert.deepEqual(messagesIn(search("tide_report.zip", { ...world, found })), expected);
  assert.deepEqual(messagesIn(search("tidereport.zip", world)), []);
});

test("local search and agentd snippets keep operators inside code", () => {
  const sql = "SELECT * FROM jobs WHERE count > 2";
  const md = "```sql\n" + sql + "\n```";
  const world = { bots: [bot("pip", "Pip")], skills: [], library: {}, conversations: { pip: { phase: "ready", items: [says("t4", md)] } } };
  assert.deepEqual(messagesIn(search(sql, world)).map(({ parts }) => parts), [["", sql, ""]]);
  const found = hits({ botId: "pip", seq: 4, snippet: ["```sql\nSELECT * FROM jobs WHERE ", "count", " > 2\n```"] });
  assert.deepEqual(messagesIn(search("count", { ...world, found })).map(({ parts }) => parts), [["SELECT * FROM jobs WHERE ", "count", " > 2"]]);
  const language = hits({ botId: "pip", seq: 4, snippet: ["```", "sql", "\n" + sql + "\n```"] });
  assert.equal(messagesIn(search("sql", { ...world, found: language }))[0].parts[1], "sql");
});

test("a message found by agentd has the id of that message in its conversation", async () => {
  const { addEvents, emptyChat } = await load("/src/native/events.ts");
  const { items } = addEvents(emptyChat, [
    { seq: 4, at: "2026-07-01T09:00:00.000Z", kind: "turn_started", turnId: "turn-1", text: "When is high tide?" },
    { seq: 6, at: "2026-07-01T09:00:01.000Z", kind: "assistant_message", content: [{ type: "text", text: "High tide is at six" }] },
  ]);
  const found = hits({ botId: "pip", seq: 4, snippet: ["", "tide", ""] }, { botId: "pip", seq: 6, snippet: ["", "tide", ""] });
  const results = search("tide", { bots: [bot("pip", "Pip")], skills: [], conversations: {}, library: {}, found });
  assert.deepEqual(messagesIn(results).map(({ key }) => key), items.filter(({ kind }) => kind === "text").map(({ id }) => `message pip ${id}`));
});

test("matched characters and their surrounding punctuation survive local and daemon search", () => {
  const source = "Check customer_id | C# > *";
  const world = { bots: [bot("pip", "Pip")], skills: [], library: {}, conversations: { pip: { phase: "ready", items: [says("t4", source)] } } };
  const snippet = ["Check ", "customer_id", " | ", "C", "# > *"];
  const found = hits({ botId: "pip", seq: 4, snippet });
  assert.deepEqual(messagesIn(search("customer_id C#", { ...world, found }))[0].parts, snippet);
  for (const query of ["customer_id", "C#"]) {
    const [row] = messagesIn(search(query, world));
    assert.equal(row.label, source);
    assert.equal(row.parts[1], query);
  }
});

test("a queued search result jumps once to the pending bubble, and stale waits end", async t => {
  const { core, view } = await load("/src/ui/session.ts");
  const { addEvents, emptyChat } = await load("/src/native/events.ts");
  const at = "2026-07-01T09:00:00Z";
  const pending = addEvents(emptyChat, [{ kind: "chat_pending", seq: 4, turnId: "a", text: "Follow up", at }]);
  const started = addEvents(pending, [{ kind: "turn_started", seq: 8, turnId: "a", text: "Follow up", at }]);
  const [bubble] = started.items.filter(item => item.kind === "text");
  assert.equal(bubble.id, "t4");
  const { Messages } = await load("/src/components/chat/Messages.tsx");
  const html = renderToStaticMarkup(createElement(Messages, { botId: "pip", items: started.items }));
  assert.equal(started.searchTargets.get("t8"), bubble.id);
  assert.match(html, /data-key="t4"/);
  const bots = [bot("pip", "Pip")];
  const world = { bots, skills: [], conversations: { pip: { phase: "ready", items: started.items, searchTargets: started.searchTargets } }, library: {} };
  const found = hits({ botId: "pip", seq: 8, snippet: ["", "Follow", " up"] });
  const result = search("Follow", { ...world, found }).find(row => row.group === "Messages");
  const listeners = new Set();
  t.mock.method(core, "snapshot", () => world);
  t.mock.method(core, "subscribe", listener => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const message = { dataset: {}, getBoundingClientRect: () => ({ top: 400, height: 40 }) };
  let rendered = false;
  const scroller = {
    clientHeight: 800, scrollBy: t.mock.fn(),
    querySelector: selector => rendered && selector === `[data-key="${bubble.id}"]` ? message : null,
  };
  globalThis.document = { getElementById: () => scroller };
  globalThis.CSS = { escape: id => id };
  globalThis.cancelAnimationFrame = clearTimeout;
  t.mock.method(globalThis, "requestAnimationFrame", fn => setTimeout(fn, 16));
  const notify = () => listeners.forEach(listener => listener());
  result.run();
  t.mock.timers.tick(16);
  assert.equal(listeners.size, 1);
  rendered = true;
  notify();
  notify();
  t.mock.timers.tick(16);
  assert.equal(scroller.scrollBy.mock.callCount(), 1);
  assert.equal(message.dataset.jumped, "");
  assert.equal(listeners.size, 0);
  t.mock.timers.tick(2000);
  assert.equal(message.dataset.jumped, undefined);
  rendered = false;
  result.run();
  notify();
  view.set({ selected: "other" });
  assert.equal(listeners.size, 0);
  rendered = true;
  t.mock.timers.tick(16);
  assert.equal(scroller.scrollBy.mock.callCount(), 1);
  rendered = false;
  result.run();
  assert.equal(listeners.size, 1);
  t.mock.timers.tick(10_000);
  assert.equal(listeners.size, 0);
});

test("IME arrows and Enter leave selection, execution and default behavior to the input method", async t => {
  const { paletteKeyDown } = await load("/src/components/dialogs/palette.tsx");
  const choose = t.mock.fn();
  const run = t.mock.fn();
  const close = t.mock.fn();
  const preventDefault = t.mock.fn();
  globalThis.document = { querySelectorAll: () => [{ close }], getElementById: () => null };
  const press = (key, isComposing) => paletteKeyDown({ key, nativeEvent: { isComposing }, preventDefault }, [{ key: "one", run }, { key: "two", run }], 0, choose);
  for (const key of ["ArrowDown", "ArrowUp", "Enter"]) press(key, true);
  for (const action of [choose, run, close, preventDefault]) assert.equal(action.mock.callCount(), 0);
  press("ArrowDown", false);
  assert.deepEqual(choose.mock.calls[0].arguments, ["two"]);
  press("Enter", false);
  assert.equal(close.mock.callCount(), 1);
  assert.equal(run.mock.callCount(), 1);
  assert.equal(preventDefault.mock.callCount(), 2);
});

test("local and indexed highlights agree for literal code across Markdown boundaries", () => {
  for (const literal of ["tide_report.zip", "x * y", "x ** 2", "C#"]) {
    for (const [left, right] of [["Use `", "` now"], ["```js\n", "\n```"]]) {
      const items = [says("t4", left + literal + right)];
      const world = { bots: [bot("pip", "Pip")], skills: [], library: {}, conversations: { pip: { phase: "ready", items } } };
      const found = hits({ botId: "pip", seq: 4, snippet: [left, literal, right] });
      const local = messagesIn(search(literal, world));
      assert.equal(local[0]?.parts[1], literal);
      assert.deepEqual(messagesIn(search(literal, { ...world, found })), local);
    }
  }
});

test("queued turns keep their displayed search target across event batch boundaries", async () => {
  const { addEvents, emptyChat } = await load("/src/native/events.ts");
  const at = "2026-07-01T09:00:00Z";
  const turns = ["a", "b", "c"].map((turnId, i) => ({ turnId, at, text: "Follow up", seq: i + 1 }));
  const events = [
    ...turns.map(turn => ({ ...turn, kind: "chat_pending" })),
    ...turns.map(turn => ({ ...turn, seq: turn.seq + 10, kind: "turn_started" })),
  ];
  for (let split = 0; split <= events.length; split++) {
    const chat = addEvents(addEvents(emptyChat, events.slice(0, split)), events.slice(split));
    const rows = chat.items.filter(item => item.kind === "text");
    assert.equal(rows.length, turns.length);
    for (const { seq } of turns) {
      assert.equal(chat.searchTargets?.get(`t${seq + 10}`), `t${seq}`, `split ${split}, turn ${seq}`);
    }
  }
});

test("a single setting is found with its path, after commands, and a page is listed once", async () => {
  const { settingsPages } = await load("/src/components/dialogs/settings.tsx");
  const { placesIn } = await load("/src/components/dialogs/settings-search.ts");
  const places = placesIn(settingsPages, { desktop: false, vaultLocked: false });
  const settings = (query) => search(query, { bots: [], skills: [], conversations: {}, library: {}, places }).map(({ group, trail, label, note }) => [group, trail, label, note]);
  assert.deepEqual(settings("space between"), [["Settings", "General › Appearance", "Density", "Space between messages and list rows"]]);
  assert.deepEqual(settings("use dark").map(([group, , label]) => [group, label]), [["Commands", "Use dark theme"]]);
  assert.equal(settings("voice").filter(([, , label]) => label === "Voice").length, 1);
  assert.ok(settings("a").filter(([group, trail]) => group === "Settings" && trail !== "Settings").length <= 5);
});
