import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { exportConversation, exportWorkspace } = await load("/src/core/export.ts");
const { MAX_IMPORT_BYTES, parseCopies, previewImport, readImport } = await load("/src/core/import.ts");
const { conversationHtml, exportHtml } = await load("/src/components/conversation-html.ts");
const { sample } = await load("/src/core/sample.ts");

const now = new Date("2026-12-01T09:00:00.000Z");
const ready = (...items) => ({ phase: "ready", items: items.map((item, i) => ({ id: `m${i}`, ...item })) });
const said = (md, from = "bot") => ({ kind: "text", from, md });
const worldOf = (conversations) => ({
  bots: Object.keys(conversations).map((id) => ({ id, name: id.toUpperCase() })),
  conversations,
});
const read = (content) => readImport(new Blob([typeof content === "string" ? content : JSON.stringify(content)]));
const imported = async (content) => {
  const result = await read(content);
  assert.equal(result.ok, true, result.reason);
  return result.conversations;
};
const refusal = async (content) => {
  const result = await read(content);
  assert.equal(result.ok, false);
  return result.reason;
};
const conversation = (patch = {}) => ({
  format: "orbit-conversation", version: 1, exportedAt: now.toISOString(), bot: { id: "pip", name: "Pip" },
  items: ready(said("Hello")).items, ...patch,
});
const states = (conversations, world, copies = []) => previewImport(conversations, world, copies).map(({ state }) => state);

const PAYLOAD = `</style></title></pre><script>alert(1)</script><img src=x onerror="alert(1)"> "'&`;
const everyKind = (text) => ready(
  { kind: "time", label: text },
  { kind: "note", label: text },
  { kind: "event", icon: "bot", lead: text, detail: text },
  { ...said(`${text}\n\n# ${text}\n\n| ${text} |\n| --- |\n| ${text} |\n\n- ${text}\n- [x] ${text}\n\n> ${text}\n\n\`${text}\` [${text}](https://a.test/${text})\n\n[a](javascript:alert(1))`), reaction: text, replyTo: text },
  said(`\`\`\`${text}\n${text}\n\`\`\``, "user"),
  { kind: "question", title: text, subtitle: text, options: [text], state: "answered", answer: [0], otherText: text },
  { kind: "tool", title: text, app: "page", state: "done", took: text, steps: [{ label: text, detail: text }, { label: `${text}\n${text}`, detail: text }] },
  { kind: "approval", app: text, icon: "terminal", title: text, rule: text, state: "allowed", body: text, detail: text },
  { kind: "draft", app: text, icon: "mail", title: text, body: text, action: text, state: "sent", lead: text, leadValue: text },
  { kind: "files", from: "bot", items: [{ name: text, type: text, size: text }] },
  { kind: "images", from: "user", items: [{ name: text, scene: "coast" }] },
);
const tagsIn = (html) => [...html.matchAll(/<(\/?[a-z][a-z0-9]*)((?:"[^"]*"|[^">])*)>/gi)];

test("nothing in a conversation can run or add an element in the HTML export", () => {
  const world = { bots: [{ id: "pip", name: PAYLOAD }], conversations: { pip: everyKind(PAYLOAD) } };
  const { text } = exportHtml(world, "pip", now);
  const body = text.slice(text.indexOf("<body>"));
  const allowed = new Set("body header h1 p main article h3 h4 blockquote ul li pre code div table thead tbody tr th td figure figcaption span a".split(" "));
  const found = new Set(tagsIn(body).map(([, name]) => name.replace("/", "")));
  assert.deepEqual([...found].filter((name) => !allowed.has(name) && name !== "html"), []);
  for (const [, , attributes] of tagsIn(body)) assert.doesNotMatch(attributes.replace(/"[^"]*"/g, '""'), /\bon\w+=|style=|src=/);
  for (const [, url] of body.matchAll(/href="([^"]*)"/g)) assert.match(url, /^https:\/\/a\.test\//);
  assert.equal(text.match(/<script/gi), null);
  assert.equal(text.match(/<\/style>/gi).length, 1);
  assert.equal(text.match(/<\/title>/gi).length, 1);
  assert.match(text, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test("the HTML export is one readable file that loads nothing", () => {
  const world = { bots: [{ id: "pip", name: "Pip Ö" }], conversations: { pip: ready(said("Hello **there**\n\n```js\nrun()\n```"), said("Hi", "user")) } };
  const file = exportHtml(world, "pip", now);
  assert.equal(file.name, "orbit-pip-ö.html");
  assert.match(file.text, /^<!doctype html>/);
  assert.match(file.text, /default-src 'none'; style-src 'unsafe-inline'/);
  assert.match(file.text, /<style>[^<]*\.transcript-entry/);
  assert.doesNotMatch(file.text, /<link|<button|url\(|@import/);
  assert.match(file.text, /<h3>Pip Ö<\/h3><p>Hello <strong>there<\/strong><\/p>/);
  assert.match(file.text, /<h3>You<\/h3><p>Hi<\/p>/);
});

test("the app window cannot open an HTML export as a page of its own", () => {
  const { type } = exportHtml(worldOf({ pip: ready(said("Hello")) }), "pip", now);
  assert.equal(type, "application/octet-stream");
});

test("every item of the sample is in the HTML export", () => {
  const { conversations } = sample();
  for (const items of Object.values(conversations)) {
    const html = conversationHtml(items, "Bot", () => "Another Bot");
    assert.equal(html.match(/<article|class="transcript-aside"/g)?.length ?? 0, items.length);
  }
});

test("a workspace backup holds every Bot's conversation, also a hidden Bot's", async () => {
  const world = worldOf({ pip: ready(said("One")), quill: ready() });
  world.bots[1].hidden = true;
  const file = exportWorkspace(world, now);
  assert.equal(file.name, "orbit-backup-2026-12-01.json");
  assert.equal(file.type, "application/json");
  assert.deepEqual(JSON.parse(file.text), {
    format: "orbit-workspace", version: 1, exportedAt: "2026-12-01T09:00:00.000Z",
    conversations: [
      { bot: { id: "pip", name: "PIP" }, items: world.conversations.pip.items },
      { bot: { id: "quill", name: "QUILL" }, items: [] },
    ],
  });
});

test("a conversation that has not loaded is left out of a backup, not saved as empty", () => {
  const offline = { phase: "ready", items: [{ id: "offline", kind: "note", label: "agentd was not found." }] };
  const world = worldOf({ pip: ready(said("One")), quill: { phase: "loading" }, tern: offline });
  assert.deepEqual(JSON.parse(exportWorkspace(world, now).text).conversations.map(({ bot }) => bot.id), ["pip"]);
  assert.equal(exportWorkspace(worldOf({ quill: { phase: "loading" }, tern: offline }), now), null);
  assert.equal(exportHtml(world, "tern", now), null);
});

test("both JSON exports of the sample can be read back unchanged", async () => {
  const { bots, conversations } = sample();
  const world = { bots, conversations: Object.fromEntries(bots.map(({ id }) => [id, { phase: "ready", items: conversations[id] ?? [] }])) };
  const expected = bots.map(({ id, name }) => ({ bot: { id, name }, exportedAt: now.toISOString(), items: world.conversations[id].items }));
  assert.deepEqual(await imported(exportWorkspace(world, now).text), JSON.parse(JSON.stringify(expected)));
  assert.deepEqual(await imported(exportConversation(world, bots[0].id, "json", now).text), JSON.parse(JSON.stringify([expected[0]])));
});

test("a file in another format is refused", async () => {
  for (const content of [{}, [], "null", '"orbit-conversation"', { version: 1, items: [] }, conversation({ format: "orbit" })]) {
    assert.match(await refusal(content), /not an Orbit conversation or backup/);
  }
});

test("a file with another version is refused and says which", async () => {
  assert.equal(await refusal(conversation({ version: 2 })), "This file has version 2. This Orbit reads only version 1.");
  assert.match(await refusal(conversation({ version: "1" })), /an unknown version/);
  assert.match(await refusal({ format: "orbit-workspace", conversations: [] }), /an unknown version/);
});

test("a corrupt file is refused and says where", async () => {
  assert.match(await refusal(JSON.stringify(conversation()).slice(0, -9)), /damaged or cut off/);
  assert.match(await refusal(""), /damaged or cut off/);
  const [message] = conversation().items;
  for (const [patch, where] of [
    [{ exportedAt: "soon" }, "file.exportedAt"],
    [{ bot: { id: "pip" } }, "file.bot.name"],
    [{ items: {} }, "file.items"],
    [{ items: [{ ...message, md: 4 }] }, "file.items[0].md"],
    [{ items: [message, { ...message, kind: "script" }] }, "file.items[1].kind"],
  ]) assert.ok((await refusal(conversation(patch))).startsWith(`This file is damaged: ${where} is not`), where);
  const backup = { format: "orbit-workspace", version: 1, exportedAt: now.toISOString() };
  assert.match(await refusal(backup), /file\.conversations is not a list/);
  assert.equal(await refusal({ ...backup, conversations: [] }), "This backup has no conversations.");
  const notText = await readImport(new Blob([Uint8Array.of(0xff, 0xfe, 0x00)]));
  assert.deepEqual(notText, { ok: false, reason: "This file could not be read as text." });
});

test("a file over the size limit is refused before it is read", async () => {
  const file = (size) => ({ size, arrayBuffer: async () => assert.fail("the file was read") });
  assert.deepEqual(await readImport(file(MAX_IMPORT_BYTES + 1)), { ok: false, reason: "This file is larger than 50 MB." });
  const { buffer } = new TextEncoder().encode(JSON.stringify(conversation()));
  assert.equal((await readImport({ size: MAX_IMPORT_BYTES, arrayBuffer: async () => buffer })).ok, true);
});

test("the preview counts messages and finds duplicates", async () => {
  const [one, two, three] = ready(said("One"), said("Two", "user"), said("Three")).items;
  const world = worldOf({ pip: { phase: "ready", items: [{ id: "t", kind: "time", label: "9:00 AM" }, one, two] }, quill: ready() });
  const entry = (id, ...items) => ({ bot: { id, name: id }, exportedAt: now.toISOString(), items });
  const [{ messages }] = previewImport([entry("pip", { id: "t", kind: "time", label: "9:00 AM" }, one, two)], world, []);
  assert.equal(messages, 2);
  assert.deepEqual(states([entry("pip", one, two)], world), ["current"], "the same conversation");
  assert.deepEqual(states([entry("pip", one)], world), ["current"], "an older backup of it");
  assert.deepEqual(states([entry("pip", { md: "One", from: "bot", kind: "text", id: "m0", reaction: "👍" })], world), ["current"], "a reaction");
  assert.deepEqual(states([entry("pip", one, two, three)], world), ["new"], "one message more");
  assert.deepEqual(states([entry("pip", { ...one, md: "Changed" })], world), ["new"], "another text under the same id");
  assert.deepEqual(states([entry("quill", one)], world), ["new"], "the same messages in another Bot");
  assert.deepEqual(states([entry("pip", three)], world, [entry("pip", three)]), ["imported"]);
  assert.deepEqual(states([entry("gone", one), entry("gone", one)], world), ["new", "repeated"]);
  assert.deepEqual(states([entry("quill")], world), ["empty"]);
});

test("copies that were saved are read back, and a damaged list is refused", () => {
  const copy = { bot: { id: "pip", name: "Pip" }, items: ready(said("One")).items, id: "a", exportedAt: now.toISOString(), importedAt: now.toISOString() };
  assert.deepEqual(parseCopies([copy]), [copy]);
  assert.throws(() => parseCopies([{ ...copy, items: "none" }]), /items is not a list/);
});

test("a preview changes no conversation and no copy", () => {
  const freeze = (value) => {
    if (value && typeof value === "object") Object.values(Object.freeze(value)).forEach(freeze);
    return value;
  };
  const world = freeze(worldOf({ pip: ready(said("One")) }));
  const file = freeze([{ bot: { id: "pip", name: "PIP" }, exportedAt: now.toISOString(), items: ready(said("Two")).items }]);
  assert.deepEqual(states(file, world, file), ["imported"]);
  assert.deepEqual(states(file, world), ["new"]);
});
