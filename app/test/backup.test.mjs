import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { exportConversation, exportWorkspace } = await load("/src/core/export.ts");
const { MAX_IMPORT_CONVERSATIONS, MB } = await load("/src/core/transfer.ts");
const { parseCopies, previewImport, readImport } = await load("/src/core/import.ts");
const { conversationHtml, exportHtml } = await load("/src/components/conversation-html.ts");
const { markdown } = await load("/src/components/markdown.ts");
const { sample } = await load("/src/core/sample.ts");

const now = new Date("2026-12-01T09:00:00.000Z");
const ready = (...items) => ({ phase: "ready", items: items.map((item, i) => ({ id: `m${i}`, ...item })) });
const said = (md, from = "bot") => ({ kind: "text", from, md });
const worldOf = (conversations) => ({
  bots: Object.keys(conversations).map((id) => ({ id, name: id.toUpperCase() })),
  conversations,
});
const read = (content) => readImport(new Blob([typeof content === "string" ? content : JSON.stringify(content)]), 50);
const OFFLINE = { phase: "ready", items: [{ id: "offline", kind: "note", label: "agentd was not found." }] };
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
  format: "skydocked-conversation", version: 1, exportedAt: now.toISOString(), bot: { id: "pip", name: "Pip" },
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
  assert.match(file.name, /^skydocked-pip-ö-2026-1[12]-\d\d-\d{6}\.html$/);
  assert.match(file.text, /^<!doctype html>/);
  assert.match(file.text, /default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"/);
  assert.match(file.text, /<style>[^<]*\.transcript-entry/);
  assert.doesNotMatch(file.text, /<link|<button|url\(|@import/);
  assert.match(file.text, /<h3>Pip Ö<\/h3><p>Hello <strong>there<\/strong><\/p>/);
  assert.match(file.text, /<h3>You<\/h3><p>Hi<\/p>/);
});

test("Markdown and HTML date separators use the local time zone of each export", (t) => {
  const original = process.env.TZ;
  t.after(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });

  // At 05:30 UTC, Chicago is before midnight in standard time and after it in daylight time.
  const world = worldOf({
    pip: ready(
      { kind: "time", at: Date.parse("2024-03-10T05:30Z"), label: "First" },
      { kind: "time", at: NaN, label: "Unknown" },
      { kind: "time", label: "Undated" },
      { kind: "time", at: Date.parse("2024-03-11T05:30Z"), label: "Last" },
    ),
  });
  for (const [zone, day] of [["UTC", 10], ["America/Chicago", 9]]) {
    process.env.TZ = zone;
    const labels = [`Mar ${day}, 2024, First`, "Invalid Date, Unknown", "Undated", "Mar 11, 2024, Last"];
    const md = exportConversation(world, "pip", "md", now).text;
    const html = exportHtml(world, "pip", now).text;
    assert.deepEqual([...md.matchAll(/^\*(.+)\*$/gm)].map((match) => match[1]), labels);
    assert.deepEqual([...html.matchAll(/<p class="transcript-aside">(.+?)<\/p>/g)].map((match) => match[1]), labels);
  }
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
  assert.match(file.name, /^skydocked-backup-2026-1[12]-\d\d-\d{6}\.json$/);
  assert.equal(file.type, "application/json");
  assert.deepEqual(JSON.parse(file.text), {
    format: "skydocked-workspace", version: 1, exportedAt: "2026-12-01T09:00:00.000Z",
    conversations: [
      { bot: { id: "pip", name: "PIP" }, items: world.conversations.pip.items },
      { bot: { id: "quill", name: "QUILL" }, items: [] },
    ],
  });
});

test("two exports a second apart do not share a file name", () => {
  const world = worldOf({ pip: ready(said("One")) });
  const later = new Date(now.getTime() + 1000);
  assert.notEqual(exportWorkspace(world, now).name, exportWorkspace(world, later).name);
  assert.notEqual(exportHtml(world, "pip", now).name, exportHtml(world, "pip", later).name);
});

test("there is no backup until every conversation has loaded", () => {
  for (const missing of [{ phase: "loading" }, OFFLINE, undefined]) {
    assert.equal(exportWorkspace(worldOf({ pip: ready(said("One")), quill: missing }), now), null);
  }
  assert.equal(exportWorkspace(worldOf({}), now), null);
});

test("the note that agentd is missing is not exported as a conversation", () => {
  const world = worldOf({ pip: OFFLINE });
  assert.equal(exportHtml(world, "pip", now), null);
  assert.equal(exportConversation(world, "pip", "md", now), null);
  assert.equal(exportConversation(world, "pip", "json", now), null);
});

test("both JSON exports of the sample can be read back unchanged", async () => {
  const { bots, conversations } = sample();
  const world = { bots, conversations: Object.fromEntries(bots.map(({ id }) => [id, { phase: "ready", items: conversations[id] ?? [] }])) };
  const expected = bots.map(({ id, name }) => ({ bot: { id, name }, exportedAt: now.toISOString(), items: world.conversations[id].items }));
  assert.deepEqual(await imported(exportWorkspace(world, now).text), JSON.parse(JSON.stringify(expected)));
  assert.deepEqual(await imported(exportConversation(world, bots[0].id, "json", now).text), JSON.parse(JSON.stringify([expected[0]])));
});

test("exports that Orbit made can be read back", async () => {
  const [{ bot, items }] = await imported(conversation());
  const entry = { bot, items, exportedAt: now.toISOString() };
  assert.deepEqual(await imported(conversation({ format: "orbit-conversation" })), [entry]);
  assert.deepEqual(await imported({ format: "orbit-workspace", version: 1, exportedAt: now.toISOString(), conversations: [{ bot, items }] }), [entry]);
});

test("a file in another format is refused", async () => {
  for (const content of [{}, [], "null", '"skydocked-conversation"', { version: 1, items: [] }, conversation({ format: "skydocked" })]) {
    assert.match(await refusal(content), /not a Skydocked conversation or backup/);
  }
});

test("a file with another version is refused and says which", async () => {
  assert.equal(await refusal(conversation({ version: 2 })), "This file has version 2. This Skydocked reads only version 1.");
  assert.match(await refusal(conversation({ version: "1" })), /an unknown version/);
  assert.match(await refusal({ format: "skydocked-workspace", conversations: [] }), /an unknown version/);
});

test("a corrupt file is refused and says where", async () => {
  assert.match(await refusal(JSON.stringify(conversation()).slice(0, -9)), /damaged or cut off/);
  assert.match(await refusal(""), /damaged or cut off/);
  const [message] = conversation().items;
  for (const [patch, where] of [
    [{ exportedAt: "soon" }, "file.exportedAt"],
    [{ exportedAt: "2026-02-30T09:00:00.000Z" }, "file.exportedAt"],
    [{ exportedAt: "2026" }, "file.exportedAt"],
    [{ items: [{ id: "q", kind: "question", title: "Which?", options: ["A"], state: "answered", answer: [1] }] }, "file.items[0].answer"],
    [{ bot: { id: "pip" } }, "file.bot.name"],
    [{ items: {} }, "file.items"],
    [{ items: [{ ...message, md: 4 }] }, "file.items[0].md"],
    [{ items: [message, { ...message, kind: "script" }] }, "file.items[1].kind"],
  ]) assert.ok((await refusal(conversation(patch))).startsWith(`This file is damaged: ${where} is not`), where);
  const backup = { format: "skydocked-workspace", version: 1, exportedAt: now.toISOString() };
  assert.match(await refusal(backup), /file\.conversations is not a list/);
  assert.equal(await refusal({ ...backup, conversations: [] }), "This backup has no conversations.");
  const entry = { bot: { id: "pip", name: "Pip" }, items: [] };
  const many = Array.from({ length: MAX_IMPORT_CONVERSATIONS + 1 }, () => entry);
  assert.equal(await refusal({ ...backup, conversations: many }), "This backup has more than 1000 conversations.");
  assert.equal((await imported({ ...backup, conversations: many.slice(1) })).length, 1000);
  const notText = await readImport(new Blob([Uint8Array.of(0xff, 0xfe, 0x00)]), 50);
  assert.deepEqual(notText, { ok: false, reason: "This file could not be read as text." });
});

test("a file over the size limit is refused before it is read", async () => {
  const file = (size) => ({ size, arrayBuffer: async () => assert.fail("the file was read") });
  assert.deepEqual(await readImport(file(50 * MB + 1), 50), { ok: false, reason: "This file is larger than 50 MB." });
  assert.deepEqual(await readImport(file(2 * MB + 1), 2), { ok: false, reason: "This file is larger than 2 MB." });
  const { buffer } = new TextEncoder().encode(JSON.stringify(conversation()));
  assert.equal((await readImport({ size: 50 * MB, arrayBuffer: async () => buffer }, 50)).ok, true);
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

test("only a conversation that is held whole and in order is a duplicate", () => {
  const [one, two, note, time, laterTime] = ready(
    said("One"), said("Two"), { kind: "note", label: "Saved" }, { kind: "time", label: "9:00 AM" }, { kind: "time", label: "9:00 PM" },
  ).items;
  const world = worldOf({ pip: { phase: "ready", items: [time, one, two] } });
  const entry = (...items) => [{ bot: { id: "pip", name: "PIP" }, exportedAt: now.toISOString(), items }];
  assert.deepEqual(states(entry(time, two), world), ["current"], "a part of it");
  assert.deepEqual(states(entry(two, one), world), ["new"], "another order");
  assert.deepEqual(states(entry(one, one), world), ["new"], "a message twice");
  assert.deepEqual(states(entry(laterTime, one, two), world), ["new"], "another time");
  assert.deepEqual(states(entry(one, note), world), ["new"], "a note that is not held");
  assert.deepEqual(states(entry(note), world), ["new"], "only a note");
});

test("a conversation as long as the held one is a duplicate only if every item matches", () => {
  const [one, two, three] = ready(said("One"), said("Two"), said("Three")).items;
  const world = worldOf({ pip: ready(said("One"), said("Two"), said("Three")), quill: ready() });
  const entry = (id, ...items) => ({ bot: { id, name: id.toUpperCase() }, exportedAt: now.toISOString(), items });
  assert.deepEqual(states([entry("pip", one, two, three)], world), ["current"], "the same items");
  assert.deepEqual(states([entry("pip", one, two, two)], world), ["new"], "another last item");
  assert.deepEqual(states([entry("pip", one, three, three)], world), ["new"], "another middle item");
  assert.deepEqual(states([entry("pip", one, three)], world), ["current"], "a shorter part with a gap");
  assert.deepEqual(states([entry("pip", one, two)], world), ["current"], "a shorter part before the last item");
  assert.deepEqual(states([entry("quill", one)], world), ["new"], "an empty held conversation");
  assert.deepEqual(states([entry("quill")], worldOf({ quill: { phase: "loading" } })), ["empty"], "empty before unloaded");
  assert.deepEqual(
    states([entry("gone", one, two), entry("gone", one, two), entry("gone", two), entry("gone", two, one)], world),
    ["new", "repeated", "repeated", "new"], "a conversation earlier in the file",
  );
});

test("a backup from another time zone is the same conversation", () => {
  const at = now.getTime();
  const held = (label, when = at) => ready({ kind: "time", label, at: when }, said("One"));
  const world = worldOf({ pip: held("9:00 AM") });
  const entry = ({ items }) => [{ bot: { id: "pip", name: "PIP" }, exportedAt: now.toISOString(), items }];
  assert.deepEqual(states(entry(held("6:00 PM")), world), ["current"]);
  assert.deepEqual(states(entry(held("9:00 AM", at + 1)), world), ["new"]);
});

test("a conversation is not called new while the current one has not loaded", () => {
  const entry = { bot: { id: "pip", name: "PIP" }, exportedAt: now.toISOString(), items: ready(said("One")).items };
  for (const missing of [{ phase: "loading" }, OFFLINE, undefined]) {
    assert.deepEqual(states([entry], worldOf({ pip: missing })), ["unloaded"]);
    assert.deepEqual(states([entry], worldOf({ pip: missing }), [entry]), ["imported"]);
  }
});

test("a long message made to be slow is shown at once", () => {
  for (const md of ["[".repeat(80_000), "[a](https://".repeat(7_000), `\`\`\`\n"${'\\"'.repeat(40_000)}\n\`\`\``]) {
    const start = performance.now();
    markdown(md);
    assert.ok(performance.now() - start < 1500, md.slice(0, 12));
  }
});

test("a question with very many options is shown at once", () => {
  const options = Array.from({ length: 100_000 }, () => "A");
  const { items } = ready({ kind: "question", title: "Which?", options, state: "answered", answer: options.map(() => 0) });
  const start = performance.now();
  const html = conversationHtml(items, "Pip", () => "Another Bot");
  assert.ok(performance.now() - start < 1500);
  assert.equal(html.match(/aria-label="Done"/g).length, 1);
});

test("a file with very many similar conversations of one Bot is compared again fast", () => {
  const entries = Array.from({ length: MAX_IMPORT_CONVERSATIONS }, (_, i) => ({
    bot: { id: "pip", name: "PIP" }, exportedAt: now.toISOString(),
    items: [...Array.from({ length: 500 }, () => ({ id: "m", ...said("Same") })), { id: "last", ...said(`End ${i}`) }],
  }));
  states(entries, worldOf({}));
  const start = performance.now();
  assert.deepEqual(new Set(states(entries, worldOf({}))), new Set(["new"]));
  assert.ok(performance.now() - start < 1500);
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

test("workspace backups split at the conversation limit and every part imports in order", async () => {
  const world = (count) => worldOf(Object.fromEntries(Array.from({ length: count }, (_, i) => [`bot-${i}`, ready(said(`話 ${i}`))])));
  const whole = exportWorkspace(world(1000), now);
  assert.equal(whole.warning, undefined);
  assert.equal((await imported(whole.text)).length, 1000);
  const source = world(1001);
  const file = exportWorkspace(source, now);
  assert.match(file.warning, /1000 conversations/);
  assert.equal(file.parts.length, 2);
  assert.notEqual(file.parts[0].name, file.parts[1].name);
  const restored = [];
  for (const part of file.parts) {
    assert.equal(part.warning, undefined);
    const read = await readImport(new Blob([part.text]), 2);
    assert.equal(read.ok, true);
    assert.ok(previewImport(read.conversations, worldOf({}), restored).every(({ state }) => state === "new"));
    restored.push(...read.conversations);
  }
  assert.deepEqual(restored.map(({ bot }) => bot), source.bots);
});

test("byte limits include UTF-8 text and copy metadata, and never drop an oversized item", async () => {
  const world = (md) => worldOf({ pip: ready(said(md), said("last")) });
  const size = (file) => new Blob([file.text]).size;
  const room = 2 * MB - size(exportWorkspace(world(""), now));
  const message = "界".repeat(Math.floor(room / 3)) + "x".repeat(room % 3);
  const exact = exportWorkspace(world(message), now);
  assert.equal(size(exact), 2 * MB);
  assert.equal(exact.warning, undefined);
  assert.equal((await readImport(new Blob([exact.text]), 2)).ok, true);

  const over = exportWorkspace(world(message + "x"), now);
  assert.equal(size(over), 2 * MB + 1);
  assert.match(over.warning, /2 MiB/);
  const restored = [];
  for (const part of over.parts) {
    assert.equal(part.warning, undefined);
    const read = await readImport(new Blob([part.text]), 2);
    assert.equal(read.ok, true);
    restored.push(...read.conversations[0].items);
  }
  assert.deepEqual(restored, world(message + "x").conversations.pip.items);
  const archive = exportConversation(world("界".repeat(MB)), "pip", "json", now, 2);
  assert.match(archive.warning, /shared 2 MiB/);
  assert.match(archive.parts[0].warning, /2 MiB/);
  assert.equal(archive.parts[1].warning, undefined);
  assert.equal((await imported(archive.parts[1].text))[0].items[0].md, "last");
  assert.equal(exportConversation(world("界".repeat(MB)), "pip", "json", now, 50).warning, undefined);
});

test("splitting one conversation also budgets the extra copy metadata", () => {
  const world = (md) => worldOf({ pip: ready(said(md), said("second")) });
  const room = 2 * MB - new Blob([exportWorkspace(world(""), now).text]).size;
  const file = exportWorkspace(world("x".repeat(room + 50)), now);
  assert.equal(file.parts.length, 2);
  assert.ok(file.parts.every((part) => !part.warning));
  assert.match(file.warning, /shared 2 MiB limit/);
});

test("splitting a workspace preserves the exact message sequence for every UTF-8 width", async () => {
  for (const char of ["x", "é", "界", "𠀀"]) {
    const chunk = char.repeat(Math.ceil(750_000 / Buffer.byteLength(char)));
    const chat = ready(...[1, 2, 3].map(i => said(i + chunk)));
    const file = exportWorkspace(worldOf({ pip: chat }), now);
    const restored = [];
    for (const part of file.parts ?? [file]) {
      const blob = new Blob([part.text]);
      assert.ok(blob.size <= 2 * MB, `${char}: ${blob.size} bytes`);
      const result = await readImport(blob, 2);
      assert.equal(result.ok, true, result.reason);
      restored.push(...result.conversations.flatMap(conversation => conversation.items));
    }
    assert.deepEqual(restored, chat.items);
  }
});
