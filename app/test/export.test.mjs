import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { exportConversation } = await load("/src/core/export.ts");
const { sample } = await load("/src/core/sample.ts");

const now = new Date("2026-12-01T09:00:00.000Z");
const bots = [{ id: "pip", name: "Pip" }, { id: "quill", name: "Quill" }];
const worldOf = (conversation, name = "Pip") => ({
  bots: bots.map((bot) => (bot.id === "pip" ? { ...bot, name } : bot)),
  conversations: { pip: conversation },
});
const ready = (...items) => ({ phase: "ready", items: items.map((item, i) => ({ id: `m${i}`, ...item })) });
const bodyOf = (...items) => {
  const { text } = exportConversation(worldOf(ready(...items)), "pip", "md", now);
  assert.ok(text.startsWith("# Pip\n\n") && text.endsWith("\n"));
  return text.slice("# Pip\n\n".length, -1);
};
const renderPair = (md) => bodyOf({ kind: "text", from: "bot", md }, { kind: "text", from: "user", md: "Next" });
const nameFor = (name, format = "md") => exportConversation(worldOf(ready(), name), "pip", format, now).name;

const question = { kind: "question", title: "Where to?", options: ["Coast", "Hills"] };
const tool = { kind: "tool", title: "Read it", app: "page" };
const approval = { kind: "approval", app: "Repo", icon: "terminal", title: "Allow a push?", rule: "Pushes" };
const draft = { kind: "draft", app: "Mail", icon: "mail", title: "To Rosa", body: "Hi Rosa,\n\nLater today.", action: "Send" };

test("every message says who wrote it and keeps its Markdown", () => {
  const md = "### Short\n\n| a | b |\n| --- | --- |\n| *1* | `2` |";
  assert.equal(bodyOf({ kind: "text", from: "bot", md }), `**Pip:**\n\n${md}`);
  assert.equal(bodyOf({ kind: "text", from: "user", md: "a_b **c**" }), "**You:**\n\na_b **c**");
  assert.equal(bodyOf({ kind: "text", from: "bot", md: "Done", author: "quill" }), "**Quill:**\n\nDone");
  assert.equal(bodyOf({ kind: "text", from: "bot", md: "Done", author: "gone" }), "**Deleted Bot:**\n\nDone");
});

test("a message cannot hide the ones after it", () => {
  const next = "\n\n**You:**\n\nNext";
  for (const [md, closing] of [
    ["```js\nconst a = 1;", "```"],
    ["```js\n    ```", "```"],
    ["~~~\n\t~~~", "~~~"],
    ["~~~~\n```\n~~~", "~~~~"],
    ["```\na\n```\n\n````\n```", "````"],
    ["1. Run\n   ```sh\n   ls", "   ```"],
    ["- ```\n  example\n\n```js\nx", "```"],
    ["1. ~~~\n   example\n\n  ~~~js\nx", "  ~~~"],
    ["<!-- a\n```", "-->"],
    ["<pre>\nexample", "</pre>"],
    ["<TEXTAREA rows=\"2\">notes", "</textarea>"],
    ["<style>\nh1 {}", "</style>"],
    ["<script type=\"application/json\">{}", "</script>"],
  ]) assert.equal(renderPair(md), `**Pip:**\n\n${md}\n${closing}${next}`);
  assert.equal(renderPair("Intro\r```js\rtext"), "**Pip:**\n\nIntro\n```js\ntext\n```" + next);
  for (const md of ["```\n    ```\n```", "    ```js", "<pre>\n```\n</pre>", "<pre>ok</pre>",
    "````md\n```\n````", "- ```\n  ls\n  ```", "- ```\n  ls", "<!-- a -->", "<!-- a\nb -->", "Use ``` to open", "```a``` b"])
    assert.equal(renderPair(md), `**Pip:**\n\n${md}${next}`);
});

test("plain text is never read as Markdown", () => {
  const listed = (name) => bodyOf({ kind: "files", from: "bot", items: [{ name, type: "T" }] }).split("\n").at(-1);
  for (const [name, shown] of [
    ["# a.md", "\\# a.md"], ["> a", "\\> a"], ["- a", "\\- a"], ["+ a", "\\+ a"], ["1. a", "1\\. a"], ["~~~", "\\~\\~\\~"],
    ["&lt;", "\\&lt;"], ["<!--", "\\<!--"], ["R&D 1.5.pdf", "R&D 1.5.pdf"], ["1.5.pdf", "1.5.pdf"],
  ]) assert.equal(listed(name), `- ${shown} (T)`);
});

test("a very large approval detail is exported", () => {
  const detail = "` ".repeat(200_000);
  assert.ok(bodyOf({ ...approval, state: "open", detail }).includes(`\`\`\`\n${detail}\n\`\`\``));
});

test("a message carries what it replies to and its reaction", () => {
  assert.equal(
    bodyOf({ kind: "text", from: "user", md: "Yes", replyTo: "Move it?", reaction: "👍" }),
    "**You:**\n\n> Move it?\n\nYes\n\n*Reaction: 👍*",
  );
});

test("separators and events stand between the messages", () => {
  const at = new Date(2026, 11, 1, 9, 5).getTime();
  assert.equal(bodyOf({ kind: "time", label: "Today 9:12 AM" }), "---\n\n*Today 9:12 AM*");
  assert.equal(bodyOf({ kind: "time", label: "9:05 AM", at }), "---\n\n*Dec 1, 2026, 9:05 AM*");
  assert.equal(bodyOf({ kind: "note", label: "Stopped" }), "*Stopped*");
  assert.equal(bodyOf({ kind: "event", icon: "clock", lead: "Created routine", detail: "Digest" }), "*Created routine: Digest*");
  assert.equal(bodyOf({ kind: "event", icon: "clock", lead: "Woke up" }), "*Woke up*");
});

test("a question lists its options, the choice and any other text", () => {
  assert.equal(
    bodyOf({ ...question, subtitle: "Pick one", state: "answered", answer: [1], otherText: "By train" }),
    "**Pip asked:** Where to?\n\nPick one\n\n- [ ] Coast\n- [x] Hills\n- [x] Something else: By train\n\nAnswered",
  );
  assert.match(bodyOf({ ...question, state: "open" }), /- \[ \] Hills\n\nNot answered yet$/);
  assert.match(bodyOf({ ...question, state: "skipped" }), /\n\nSkipped$/);
});

test("a tool run lists its steps, with long output in a code block", () => {
  assert.equal(
    bodyOf({ ...tool, state: "done", took: "48s", steps: [{ label: "Opened", detail: "14 pages", done: true }, { label: "Closed" }] }),
    "**Pip used a tool:** Read it (48s)\n\n- [x] Opened: 14 pages\n- [ ] Closed",
  );
  assert.equal(
    bodyOf({ ...tool, state: "done", steps: [{ label: "one\n\n```\ntwo", done: true }] }),
    "**Pip used a tool:** Read it (done)\n\n- [x] Output\n\n  ````\n  one\n\n  ```\n  two\n  ````",
  );
  assert.match(bodyOf({ ...tool, state: "running", steps: [{ label: "Running", active: true }] }), /\(running\)\n\n- \[ \] Running$/);
});

test("an approval ends with its outcome", () => {
  assert.equal(
    bodyOf({ ...approval, state: "allowed", body: "Push the branch", detail: '{\n  "a": 1\n}' }),
    '**Pip asked for approval:** Allow a push? (Repo)\n\nPush the branch\n\n```\n{\n  "a": 1\n}\n```\n\nAllowed · Pushes',
  );
  for (const [state, outcome] of Object.entries({
    denied: "Denied · Pushes", stopped: "Stopped · Pushes", open: "Waiting for an answer", processing: "Being processed",
  })) assert.ok(bodyOf({ ...approval, state }).endsWith(`\n\n${outcome}`), state);
});

test("a draft keeps its line breaks and says whether it was sent", () => {
  assert.equal(
    bodyOf({ ...draft, lead: "Subject", leadValue: "Notes", state: "sent" }),
    "**Pip wrote a draft:** To Rosa (Mail)\n\nSubject: Notes\n\n```\nHi Rosa,\n\nLater today.\n```\n\nSent",
  );
  for (const [state, outcome] of Object.entries({ open: "Not sent", editing: "Not sent", discarded: "Discarded" }))
    assert.ok(bodyOf({ ...draft, state }).endsWith(`\n\n${outcome}`), state);
});

test("files and images are listed by name under their sender", () => {
  assert.equal(
    bodyOf({ kind: "files", from: "bot", items: [{ name: "a_*b*.pdf", type: "PDF", size: "1 MB" }, { name: "c.csv", type: "CSV" }] }),
    "**Pip shared files:**\n\n- a\\_\\*b\\*.pdf (PDF, 1 MB)\n- c.csv (CSV)",
  );
  assert.equal(
    bodyOf({ kind: "images", from: "user", items: [{ name: "Coast", scene: "coast" }, { name: "Dawn", scene: "dawn", pending: true }] }),
    "**You shared images:**\n\n- Coast\n- Dawn (not ready yet)",
  );
});

test("the JSON file holds the items as the app holds them", () => {
  const { bots: all, conversations } = sample();
  for (const [id, items] of Object.entries(conversations)) {
    const { name, type, text } = exportConversation({ bots: all, conversations: { [id]: { phase: "ready", items } } }, id, "json", now);
    const bot = all.find((one) => one.id === id);
    assert.deepEqual(JSON.parse(text), {
      format: "skydocked-conversation", version: 1, exportedAt: "2026-12-01T09:00:00.000Z", bot: { id, name: bot.name }, items,
    });
    assert.equal(type, "application/json");
    assert.match(name, /^skydocked-[a-z-]+\.json$/);
  }
});

test("a file name is safe on every system", () => {
  assert.equal(nameFor("Launch crew"), "skydocked-launch-crew.md");
  assert.equal(nameFor("Pip", "json"), "skydocked-pip.json");
  assert.equal(nameFor('..\\a/b:c*d?"e<f>g|h\n.'), "skydocked-a-b-c-d-e-f-g-h.md");
  assert.equal(nameFor("Zoë 日本"), "skydocked-zoë-日本.md");
  assert.equal(nameFor("🎉 / ..."), "skydocked-conversation.md");
  assert.equal(nameFor("❤️"), "skydocked-conversation.md");
  assert.equal(nameFor("❤️ Pip"), "skydocked-pip.md");
  assert.equal(nameFor(""), "skydocked-conversation.md");
  assert.ok(Buffer.byteLength(nameFor("𠀀".repeat(300), "json")) <= 255);
});

test("a conversation that is still loading is not exported", () => {
  for (const format of ["md", "json"]) {
    assert.equal(exportConversation(worldOf({ phase: "loading" }), "pip", format), null);
    assert.equal(exportConversation(worldOf(undefined), "pip", format), null);
  }
});

function checkClosing(body, close) {
  const complete = body + "\n" + close;
  const expected = "**Pip:**\n\n" + complete + "\n\n**You:**\n\nNext";
  assert.equal(renderPair(body), expected);
  assert.equal(renderPair(complete), expected);
}

test("raw HTML blocks close exactly once before the next message", () => {
  for (const tag of ["pre", "textarea", "style", "script"]) {
    for (const attr of ["", ' class="example"']) checkClosing(`<${tag.toUpperCase()}${attr}>\nx`, `</${tag}>`);
  }
});

for (const char of ["`", "~"]) {
  for (let size = 3; size <= 6; size++) {
    const fence = char.repeat(size);
    test(`indented literals cannot close ${fence}`, () => {
      for (const indent of ["    ", "\t"]) checkClosing(fence + "js\n" + indent + fence, fence);
    });
    test(`leaving a list starts a new top-level ${fence} block`, () => {
      for (const list of ["- ", "1. "]) checkClosing(list + fence + "\n   example\n\n" + fence + "js\nx", fence);
    });
    test(`carriage returns preserve ${fence} boundaries`, () => {
      const body = "Intro\n" + fence + "js\nx";
      assert.equal(renderPair(body.replaceAll("\n", "\r")), renderPair(body + "\n" + fence));
    });
  }
}
