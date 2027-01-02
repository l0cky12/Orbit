import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { suite } from "./checks.mjs";
import { standInSpeech } from "./speech.mjs";

const root = join(fileURLToPath(import.meta.url), "../../..");
const page = pathToFileURL(process.env.SKYDOCKED_PAGE || join(root, "prototype/index.html")).href;
const { check, run } = suite(page);

check("the window opens in its final layout", async (t) => {
  await t.open(page);
  const first = await t.evaluate(`document.getElementById("details").getBoundingClientRect().x`);
  await t.wait(400);
  const later = await t.evaluate(`document.getElementById("details").getBoundingClientRect().x`);
  if (first !== later) throw new Error(`The details pane moved from ${first} to ${later} after opening`);
});

check("composer menu opens from the plus button and Escape closes it", async (t) => {
  await t.act("composer-menu");
  await t.see(".menu", "Attach files");
  await t.key("Escape");
  await t.gone(".menu");
});
check("right-click on a Bot opens its menu", async (t) => {
  await t.click('#sidebar [data-bot="fern"]', "right");
  await t.see(".menu", "Archive");
  await t.key("Escape");
  await t.gone(".menu");
});
check("a Bot can be pinned, archived and unarchived from its menu", async (t) => {
  await t.click('#sidebar [data-bot="juno"]', "right");
  await t.pick("Pin");
  await t.until(`Skydocked.bot("juno").pinned === true`);
  await t.click('#sidebar [data-bot="juno"]', "right");
  await t.pick("Archive");
  await t.gone('#pinned [data-bot="juno"], #roster [data-bot="juno"]');
  await t.until(`Skydocked.bot("juno").pinned === false`);
  await t.see("#archived summary", "Archived (1)");
  await t.click("#archived summary");
  await t.click('#archived [data-bot="juno"]', "right");
  await t.pick("Unarchive");
  await t.until(`document.querySelector('#roster [data-bot="juno"]')`);
  await t.gone("#archived");
});
check("the Bot shortcuts reach an archived Bot only while the archive is open", async (t) => {
  await t.click('#sidebar [data-bot="juno"]', "right");
  await t.pick("Archive");
  await t.see("#archived summary", "Archived (1)");
  const last = await t.evaluate(`[...document.querySelectorAll("#roster [data-bot]")].at(-1).dataset.bot`);
  const isOpen = (id) => `document.querySelector('#sidebar [data-bot="${id}"]')?.getAttribute("aria-current") === "true"`;
  await t.click(`#sidebar [data-bot="${last}"]`);
  await t.key("ArrowDown", { alt: true });
  await t.until(isOpen(await t.evaluate(`document.querySelector("#sidebar [data-bot]").dataset.bot`)));
  await t.click("#archived summary");
  await t.see("#archived", "Juno");
  await t.click(`#sidebar [data-bot="${last}"]`);
  await t.key("ArrowDown", { alt: true });
  await t.until(isOpen("juno"));
});
check("pinning an archived Bot takes it out of the archive", async (t) => {
  await t.click('#sidebar [data-bot="fern"]', "right");
  await t.pick("Archive");
  await t.click("#archived summary");
  await t.click('#archived [data-bot="fern"]', "right");
  await t.pick("Pin");
  await t.until(`document.querySelector('#pinned [data-bot="fern"]')`);
  await t.gone("#archived");
});
check("right-click on a message opens reply, copy and read aloud", async (t) => {
  await t.click('.msg[data-kind="text"]', "right");
  await t.see(".menu", "Read aloud");
  await t.pick("Reply");
  await t.until(`Boolean(Skydocked.state.replyTo)`);
  await t.key("Escape");
  await t.until(`Skydocked.state.replyTo === null`);
});
const said = (from) => `Skydocked.messages().filter((m) => m.kind === "text" && m.from === "${from}")`;
const IDLE = `Skydocked.messages().at(-1).from === "bot" && !Skydocked.statusOf(Skydocked.state.selected)`;
const menuItem = (label) => `[...document.querySelectorAll('.menu [role="menuitem"]')].find((el) => el.innerText.trim() === "${label}")`;
async function askAndWait(t, text) {
  await t.send(text);
  await t.until(`${said("user")}.at(-1)?.md === ${JSON.stringify(text)}`);
  await t.until(IDLE, 6000);
}
async function menuOf(t, id) {
  await t.click(`.msg[data-id="${id}"] .bubble`, "right");
  await t.see(".menu", "Copy as Markdown");
}
const sentAgain = (id, text) => `${said("user")}.at(-1).id !== "${id}" && ${said("user")}.at(-1).md === ${JSON.stringify(text)}`;
const lastId = (t, from) => t.evaluate(`${said(from)}.at(-1).id`);
check("Copy as Markdown copies the source of a message, and Copy its plain text", async (t) => {
  await t.evaluate(`globalThis.copied = []; navigator.clipboard.writeText = async (text) => { copied.push(text); }`);
  await askAndWait(t, "Plan **two** `stops`");
  for (const [label, toast] of [["Copy as Markdown", "Copied as Markdown"], ["Copy", "Copied message"]]) {
    await menuOf(t, await lastId(t, "user"));
    await t.mark(menuItem(label));
    await t.see(".toast", toast);
  }
  await t.until(`copied.join() === "Plan **two** \`stops\`,Plan two stops"`);
});
check("Copy keeps operators in inline and fenced code", async (t) => {
  await t.evaluate(`navigator.clipboard.writeText = async (text) => { globalThis.copied = text; }`);
  await askAndWait(t, "**Example**: `C#` and `x | y`\n```sql\nSELECT * FROM jobs WHERE count > 2\n```");
  await menuOf(t, await lastId(t, "user"));
  await t.mark(menuItem("Copy"));
  await t.see(".toast", "Copied message");
  const copied = await t.evaluate("copied");
  if (copied !== "Example: C# and x | y\nSELECT * FROM jobs WHERE count > 2") throw new Error(`Copied ${JSON.stringify(copied)}`);
});
check("Send again adds the same message at the end and keeps the draft and the pending reply", async (t) => {
  await askAndWait(t, "Plan **two** stops");
  await t.click("#composer-input");
  await t.type("Not sent yet");
  await t.evaluate(`Skydocked.set({ replyTo: Skydocked.messages().at(-1).id })`);
  await t.evaluate(`globalThis.before = { replyTo: Skydocked.state.replyTo, items: Skydocked.messages() }`);
  const id = await lastId(t, "user");
  await menuOf(t, id);
  await t.pick("Send again");
  await t.until(sentAgain(id, "Plan **two** stops"));
  await t.until(`before.items.every((item, i) => JSON.stringify(item) === JSON.stringify(Skydocked.messages()[i]))`);
  await t.until(`document.getElementById("composer-input").value === "Not sent yet" && Skydocked.state.replyTo === before.replyTo`);
});
check("Ask again sends the last question as a new message, and only the last reply offers it", async (t) => {
  await askAndWait(t, "Which train?");
  const earlier = await lastId(t, "bot");
  await askAndWait(t, "Which hotel?");
  const question = await lastId(t, "user");
  await menuOf(t, earlier);
  await t.until(`!${menuItem("Ask again")} && !${menuItem("Send again")}`);
  await t.key("Escape");
  await t.gone(".menu");
  await menuOf(t, await lastId(t, "bot"));
  await t.pick("Ask again");
  await t.until(sentAgain(question, "Which hotel?"));
  await t.until(IDLE, 6000);
});
check("Send again waits for the turn to end", async (t) => {
  await t.send("Hello there");
  await t.see(".status", "Thinking");
  await menuOf(t, await lastId(t, "user"));
  await t.until(`${menuItem("Send again")}.disabled`);
});
check("Send again waits for an approval", async (t) => {
  await t.send("Order the supplies");
  await t.until(`Skydocked.messages().at(-1).kind === "approval" && !Skydocked.statusOf(Skydocked.state.selected)`, 6000);
  await menuOf(t, await lastId(t, "user"));
  await t.until(`${menuItem("Send again")}.disabled`);
});
check("an open menu does not ask an old question again after a newer reply", async (t) => {
  await askAndWait(t, "Which train?");
  await menuOf(t, await lastId(t, "bot"));
  await t.until(`!${menuItem("Ask again")}.disabled`);
  await t.evaluate(`Skydocked.data.conversations = { ...Skydocked.data.conversations, [Skydocked.state.selected]: [
    ...Skydocked.messages(),
    { id: "newer-question", kind: "text", from: "user", md: "Which hotel?" },
    { id: "newer-reply", kind: "text", from: "bot", md: "Near the harbour." },
  ] }`);
  await t.pick("Ask again");
  await t.gone(".menu");
  await t.until(`Skydocked.messages().at(-1).id === "newer-reply"`);
});
check("the keyboard reaches Send again in the message menu", async (t) => {
  await askAndWait(t, "Hello there");
  const id = await lastId(t, "user");
  await menuOf(t, id);
  await t.key("s");
  await t.until(`document.activeElement === ${menuItem("Send again")}`);
  await t.key("ArrowUp");
  await t.until(`document.activeElement === ${menuItem("Copy as Markdown")}`);
  await t.key("ArrowDown");
  await t.key("Enter");
  await t.until(sentAgain(id, "Hello there"));
});
check("a reaction is added to a message", async (t) => {
  await t.click('.msg[data-kind="text"]', "right");
  const id = await t.evaluate(`document.querySelector('.msg[data-kind="text"]').dataset.id`);
  await t.click(".menu-reactions [data-emoji]");
  await t.until(`Boolean(Skydocked.messages().find((m) => m.id === ${JSON.stringify(id)}).reaction)`);
});
for (const [action, title] of [["share", "Share"], ["manage", "Skills and references"], ["open-apps", "Apps"], ["create-bot", "Create"], ["open-computer", ""]]) {
  check(`${action} opens a dialog that Escape closes`, async (t) => {
    if (action === "open-computer") await t.reveal('[data-action="open-computer"]');
    if (action === "create-bot") await t.key("n", { ctrl: true });
    else if (action === "open-apps") await t.open_apps();
    else await t.act(action);
    await t.see("dialog[open]", title);
    await t.key("Escape");
    await t.gone("dialog[open]");
  });
}
for (const action of ["account-menu", "voice-menu"]) {
  check(`${action} opens and closes`, async (t) => {
    if (action === "voice-menu") await t.reveal('[data-action="voice-menu"]');
    await t.act(action);
    await t.see(".menu", "");
    await t.key("Escape");
    await t.gone(".menu");
  });
}

check("a new Bot needs a name, then appears selected with an opening question", async (t) => {
  await t.key("n", { ctrl: true });
  await t.until(`document.querySelector('dialog[open] [type="submit"]').disabled`);
  await t.click('dialog[open] input[name="name"]');
  await t.type("Beacon");
  await t.until(`!document.querySelector('dialog[open] [type="submit"]').disabled`);
  await t.click('dialog[open] [type="submit"]');
  await t.gone("dialog[open]");
  await t.until(`Skydocked.current().name === "Beacon"`);
  await t.see("#sidebar", "Beacon");
  await t.until(`Skydocked.messages().some((m) => m.kind === "question")`, 8000);
});

check("the palette filters, moves with arrows and opens a Bot", async (t) => {
  await t.key("k", { ctrl: true });
  await t.see("dialog[open]", "Pip");
  await t.type("tally");
  await t.until(`document.querySelectorAll('.palette-row').length < 6`);
  await t.key("Enter");
  await t.until(`Skydocked.state.selected === "tally"`);
});
check("moving the palette selection does not reread messages", async (t) => {
  await t.evaluate(`{
    window.reads = 0;
    Skydocked.data.conversations = { juno: [1, 2].map((i) => ({
      kind: "text", id: "m" + i, from: "bot",
      get md() { window.reads++; return "quayside " + i; }
    })) };
  }`);
  await t.key("k", { ctrl: true });
  await t.type("quayside");
  await t.see(".palette-row[aria-selected=true]", "quayside 1");
  const reads = await t.evaluate("window.reads");
  await t.key("ArrowDown");
  await t.see(".palette-row[aria-selected=true]", "quayside 2");
  if (!reads || (await t.evaluate("window.reads")) !== reads) throw new Error("Expected message reads only during search");
}, { query: "demo&freeze" });

check("the palette opens a settings page", async (t) => {
  await t.key("k", { ctrl: true });
  await t.type("permissions");
  await t.key("Enter");
  await t.until(`document.querySelector('.settings-nav [aria-current="page"]')?.textContent.trim() === "Permissions"`);
});
check("the palette still finds the settings that moved into Account and Boxes", async (t) => {
  for (const [typed, page, shown] of [["skydocked cloud", "Account", ".cloud-sign-in"], ["byo", "Boxes", '[data-cloud="fly"]']]) {
    await t.key("k", { ctrl: true });
    await t.type(typed);
    await t.key("Enter");
    await t.until(`document.querySelector('.settings-nav [aria-current="page"]')?.textContent.trim() === "${page}" && document.querySelector('${shown}')`);
    await t.key("Escape");
    await t.until(`!document.querySelector(".dialog-settings")`);
  }
}, { query: "demo&freeze" });
check("settings changes the theme and the accent", async (t) => {
  await t.key(",", { ctrl: true });
  await t.see("dialog[open]", "Theme");
  const before = await t.evaluate(`getComputedStyle(document.querySelector(".msg.from-user .bubble")).backgroundColor`);
  await t.select("Theme", "Light");
  await t.until(`document.documentElement.dataset.theme === "light"`);
  await t.click('dialog[open] [data-pick="accent"] [aria-label="Purple"]');
  await t.until(`getComputedStyle(document.querySelector(".msg.from-user .bubble")).backgroundColor !== ${JSON.stringify(before)}`);
});
check("a select opened while its dialog is still appearing stays beside its button", async (t) => {
  const gap = await t.evaluate(`(async () => {
    Skydocked.openSettings();
    const button = document.querySelector('dialog[open] [data-pick="theme"]');
    button.click();
    const running = document.querySelector("dialog[open]").getAnimations();
    await Promise.all(running.map((a) => a.finished));
    await Promise.all(document.querySelector(".menu").getAnimations().map((a) => a.finished));
    const menu = document.querySelector(".menu").getBoundingClientRect(), box = button.getBoundingClientRect();
    return [Math.round(menu.top - box.bottom), Math.round(menu.right - box.right)];
  })()`);
  if (gap[0] !== 4 || gap[1] !== 0) throw new Error(`menu is ${gap} from its button, expected 4,0`);
});
check("the theme choice survives a reload", async (t) => {
  await t.evaluate(`Skydocked.set({ theme: "light" })`);
  await t.open(page);
  await t.until(`document.documentElement.dataset.theme === "light"`);
});

const KEYS = [
  ["/", { ctrl: true }, `document.querySelector(".dialog-keys")?.open`],
  ["n", { ctrl: true }, `document.querySelector(".dialog-create")?.open`],
  ["f", { ctrl: true, shift: true }, `document.querySelector(".dialog-palette")?.open`],
  ["f", { ctrl: true }, `document.activeElement.id === "find-input"`],
  ["i", { ctrl: true }, `document.activeElement.id === "composer-input"`],
  ["2", { ctrl: true }, `Skydocked.state.selected === document.querySelectorAll("#sidebar [data-bot]")[1].dataset.bot`],
  ["ArrowDown", { alt: true }, `Skydocked.state.selected !== "pip"`],
];
for (const [key, held, result] of KEYS) {
  check(`${Object.keys(held).join("+")}+${key} works`, async (t) => {
    await t.key(key, held);
    await t.until(result);
  });
}
check("every listed shortcut runs without an error", async (t) => {
  const combos = await t.evaluate(`Skydocked.shortcuts.flatMap((s) => s.rows).flatMap((r) => r.binds).filter(([, id]) => id).map(([c]) => c)`);
  if (combos.length < 8) throw new Error(`Only ${combos.length} shortcuts are listed`);
  for (const combo of combos) {
    const held = combo.split(" ");
    const key = held.pop();
    if (combo === "Ctrl Enter") {
      await t.click("#composer-input");
      await t.type("Test the draft shortcut");
      await t.evaluate('document.getElementById("identity").focus()');
    }
    const before = await t.evaluate(FACE);
    if (held.includes("Cmd")) await t.call("Input.dispatchKeyEvent", { type: "rawKeyDown", key: key.toLowerCase(), modifiers: 4 });
    else await t.key({ "↑": "ArrowUp", "↓": "ArrowDown", "←": "ArrowLeft", "→": "ArrowRight", Enter: "Enter", Tab: "Tab" }[key] || key.toLowerCase(), { ctrl: held.includes("Ctrl"), alt: held.includes("Alt"), shift: held.includes("Shift") });
    if (key === "Tab") await t.call("Input.dispatchKeyEvent", { type: "keyUp", key: "Control" });
    await t.wait(60);
    if ((await t.evaluate(FACE)) === before) throw new Error(`${combo} changed nothing`);
    await t.evaluate(`document.querySelectorAll("dialog[open]").forEach((d) => d.remove()); Skydocked.closeMenus()`);
  }
});

check("Enter sends, Shift Enter does not, and the Bot thinks then answers", async (t) => {
  await t.click("#composer-input");
  await t.type("Hello there");
  await t.key("Enter", { shift: true });
  const count = await t.evaluate(`Skydocked.messages().length`);
  await t.key("Enter");
  await t.until(`Skydocked.messages().length > ${count}`);
  await t.until(`document.getElementById("composer-input").value === ""`);
  await t.see(".status", "Thinking");
  await t.until(`Skydocked.messages().at(-1).from === "bot"`, 6000);
  await t.gone(".status:not([hidden])");
  await t.until(`(() => { const s = document.getElementById("chat-scroll"); return s.scrollHeight - s.scrollTop - s.clientHeight < 4; })()`);
});
check("stop ends a running task", async (t) => {
  await t.send("run the tests");
  await t.until(`Skydocked.messages().at(-1).kind === "tool"`, 6000);
  await t.act("stop");
  await t.see(".msg-note", "Stopped");
  await t.gone(".status:not([hidden])");
});
check("a task runs its steps and ends in a code block that copies", async (t) => {
  await t.send("fix the bug");
  await t.until(`document.querySelector("#status")?.innerText.includes("Working")`, 6000);
  await t.gone("#messages .tool");
  await t.until(`document.querySelector(".msg:last-of-type pre, .msg pre") !== null && !Skydocked.statusOf("pip")`, 12000);
  await t.click('[data-action="copy-code"]');
});
check("images arrive after their placeholders", async (t) => {
  await t.send("draw a poster");
  await t.until(`document.querySelectorAll(".image-tile.is-pending").length === 2`, 6000);
  await t.until(`document.querySelectorAll(".image-tile.is-pending").length === 0`, 6000);
});
check("answering the open question continues the conversation", async (t) => {
  await t.select_bot("tally");
  await t.until(`Skydocked.messages().some((m) => m.kind === "question" && m.state === "open")`);
  await t.click('[data-action="toggle-option"]');
  if (await t.evaluate(`Boolean(document.querySelector('[data-action="submit-question"]:not([disabled])'))`)) await t.act("submit-question");
  await t.until(`!Skydocked.messages().some((m) => m.kind === "question" && m.state === "open")`);
  await t.until(`Skydocked.messages().at(-1).kind === "text" && Skydocked.messages().at(-1).from === "bot"`, 6000);
});
check("typing a message instead marks the question skipped", async (t) => {
  await t.select_bot("tally");
  await t.send("Something different");
  await t.until(`Skydocked.messages().some((m) => m.state === "skipped")`);
});
for (const [action, state] of [["approval-allow", "allowed"], ["approval-deny", "denied"]]) {
  check(`${action} settles the approval card`, async (t) => {
    await t.select_bot("sprocket");
    await t.act(action);
    await t.until(`Skydocked.messages().some((m) => m.kind === "approval" && m.state === "${state}")`, 5000);
  });
}
check("a draft can be edited and sent", async (t) => {
  await t.send("write an email");
  await t.until(`Skydocked.messages().at(-1).kind === "draft"`, 6000);
  await t.act("draft-edit");
  await t.until(`Skydocked.messages().at(-1).state === "editing"`);
  await t.click('[data-input="draft"]');
  await t.type("Edited. ");
  await t.act("draft-send");
  await t.until(`(() => { const d = Skydocked.messages().find((m) => m.kind === "draft"); return d.state === "sent" && d.body.includes("Edited."); })()`, 5000);
});
check("dictation puts words in the composer", async (t) => {
  await t.act("dictate");
  await t.until(`Boolean(Skydocked.state.recording)`);
  await t.wait(1500);
  await t.act("dictate-done");
  await t.until(`!Skydocked.state.recording && document.getElementById("composer-input").value.length > 3`, 5000);
});
check("voice chat starts, mutes and ends", async (t) => {
  await t.act("voice-chat");
  await t.until(`Boolean(Skydocked.state.voiceChat)`);
  await t.act("voice-mute");
  await t.until(`Skydocked.state.voiceMuted === true`);
  await t.act("voice-end");
  await t.until(`!Skydocked.state.voiceChat`);
});
check("read aloud moves through the words, pauses and stops", async (t) => {
  await t.evaluate(`${standInSpeech}; voiceOf.ms = 60_000`);
  await t.click('.msg[data-kind="text"]', "right");
  await t.pick("Read aloud");
  await t.see("#status", "Reading aloud");
  await t.until(`CSS.highlights.has("reading")`);
  await t.act("read-pause");
  await t.until("voiceOf.paused && Skydocked.state.reading?.paused");
  await t.act("read-stop");
  await t.until(`!Skydocked.state.reading && !CSS.highlights.has("reading")`);
});
check("find counts matches, steps through them and closes", async (t) => {
  await t.key("f", { ctrl: true });
  await t.type("the");
  await t.until(`/^1\\/\\d+$/.test(document.getElementById("find-count").textContent)`);
  await t.key("Enter");
  await t.until(`document.getElementById("find-count").textContent.startsWith("2/")`);
  await t.act("find-prev");
  await t.until(`document.getElementById("find-count").textContent.startsWith("1/")`);
  await t.key("Escape");
  await t.until(`document.getElementById("find").hidden`);
});

check("the details pane closes and opens from the header", async (t) => {
  await t.act("toggle-details");
  await t.until(`!Skydocked.detailsOpen() && document.getElementById("details").getBoundingClientRect().left >= innerWidth - 1`, 3000);
  await t.act("toggle-details");
  await t.until(`Skydocked.detailsOpen()`);
});
check("the Browser tab says that it needs the desktop app", async (t) => {
  await t.select_bot("quill");
  await t.click('[data-tab="browser"]');
  await t.see("#details", "The browser needs the desktop app");
});
/* Rows built ahead behind "Show all" are in the page but not shown. */
const shownRows = `document.querySelectorAll("[data-index]:not([data-waiting]) .library-row")`;
check("the library filters by type, searches and clears", async (t) => {
  await t.select_bot("quill");
  await t.click('[data-tab="library"]');
  const all = await t.evaluate(`${shownRows}.length`);
  await t.click('[data-action="set-filter"]:not([aria-pressed="true"])');
  await t.until(`${shownRows}.length < ${all}`);
  await t.click(`[data-action="set-filter"]`);
  await t.click('[data-input="library"]');
  await t.type("zzz");
  await t.see(".library-none", "No matching results");
  await t.act("library-clear");
  await t.until(`${shownRows}.length === ${all}`);
  await t.act("sort-menu");
  await t.see(".menu", "Sort");
});
if (process.env.SKYDOCKED_PAGE) check("library rows keep duplicate filenames and their folders readable", async (t) => {
  const folders = ["press-page", "blog-main", "blog-search", "blog-aws", "blog-buck", "press-list", "releases-feed"];
  const files = folders.map((folder, i) => {
    const name = i === 6 ? "quarterly-press-release-and-financial-report.html" : "page.html";
    return { name, path: `downloads/nvidia-${folder}/${name}`, group: "Yesterday", type: "HTML", size: "124 KB", filter: "files" };
  });
  await t.evaluate(`Skydocked.data.library = { pip: ${JSON.stringify(files)} };
    Skydocked.set({ selected: "pip", tab: "library", prefs: { ...Skydocked.state.prefs, detailsWidth: 280, density: "compact" } })`);
  await t.see(".library-row", "page.html");
  for (const count of [6, files.length]) {
    if (count > 6) await t.act("library-more");
    const rows = await t.evaluate(`[...${shownRows}].map(row => {
      const bounds = row.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(row.querySelector(".library-open"));
      const fits = [...text.getClientRects()].every(r => r.top >= bounds.top && r.bottom <= bounds.bottom);
      const folder = row.querySelector(".library-folder");
      if (!folder) return { fits };
      text.selectNodeContents(folder);
      const endVisible = text.getBoundingClientRect().right <= folder.getBoundingClientRect().right + 1;
      return { fits, folder: endVisible && folder.innerText };
    })`);
    if (rows.length !== count) throw new Error(`Expected ${count} files, saw ${rows.length}`);
    for (const [i, row] of rows.entries()) {
      if (!row.fits) throw new Error(`Text overflows the row for ${files[i].path}`);
      if (!row.folder || !row.folder.endsWith(folders[i])) throw new Error(`Hidden folder for ${files[i].path}`);
    }
  }
  await t.evaluate('document.querySelectorAll(".library-more")[5].focus()');
  await t.key("Tab");
  const revealed = await t.evaluate(`(() => {
    const file = document.querySelector(".library-open:focus-visible");
    return file && [...file.querySelectorAll("b, small")].every(line => line.scrollWidth <= line.clientWidth);
  })()`);
  if (!revealed) throw new Error("Keyboard focus did not reveal the long filename and folder");
});
if (process.env.SKYDOCKED_PAGE) check("large library groups scroll to the last file and keep keyboard focus", async (t) => {
  await t.evaluate(`Skydocked.data.library = { pip: Array.from({ length: 1000 }, (_, i) => ({
    name: "report.pdf", path: "case-" + i + "/report.pdf", group: "Today", type: "PDF", size: "124 KB", filter: "files"
  })) };
  Skydocked.set({ selected: "pip", tab: "library", prefs: { ...Skydocked.state.prefs, detailsWidth: 280 } })`);
  await t.see(".library-count", "6 of 1000");
  await t.click('[data-filter="files"]');
  await t.evaluate('document.querySelector(".show-more").focus()');
  await t.key("Enter");
  await t.see(".library-count", "1000");
  const focused = (i) => t.until(`document.activeElement.dataset.name === "case-${i}/report.pdf"`);
  await focused(6);
  await t.click("#library-search");
  await t.key("ArrowDown");
  await focused(0);
  await t.key("End");
  await focused(999);
  await t.key("ArrowUp");
  await focused(998);
  const pane = "document.getElementById('details-scroll')";
  const middle = `document.elementFromPoint(${pane}.getBoundingClientRect().left + 110, 500)?.closest(".library-open")`;
  await t.evaluate(`${pane}.scrollTop = ${pane}.scrollHeight / 2`);
  await t.until(`${middle}?.dataset.name.startsWith("case-50")`);
  await focused(998);
  if (await t.evaluate('document.querySelectorAll(".library-row").length > 150 || document.querySelector(\'[data-name="case-250/report.pdf"]\') !== null')) throw new Error("Offscreen rows remained mounted");
  await t.until('document.querySelector(".library-search").getBoundingClientRect().top > 0');
  await t.click("#library-search");
  await t.type("case-875/");
  await t.see(".library-row", "case-875");
  await t.act("library-clear");
  await t.until('document.querySelector("[data-filter=files]").ariaPressed === "true"');
  await t.key("ArrowDown");
  await focused(0);
  await t.key("Enter");
  await t.see(".dialog-file", "report.pdf");
});
if (process.env.SKYDOCKED_PAGE) check("the Library toolbar leaves the focused file visible across expanded groups", async (t) => {
  await t.evaluate(`Skydocked.data.library = { pip: Array.from({ length: 600 }, (_, i) => ({
    name: "report.pdf", path: "group-" + i + "/report.pdf", group: i < 300 ? "Today" : "Yesterday", type: "PDF", size: "144 KB", filter: "files"
  })) };
  Skydocked.set({ selected: "pip", tab: "library", prefs: { ...Skydocked.state.prefs, detailsWidth: 280, density: "compact" } })`);
  await t.see(".library-count", "6 of 300");
  await t.act("library-more");
  await t.evaluate('document.querySelector(".show-more").focus()');
  for (const [key, index] of [["Enter", 306], ["End", 599], ["Home", 300], ["ArrowUp", 299], ["ArrowDown", 300]]) {
    await t.key(key);
    await t.until(`document.activeElement.dataset.name === "group-${index}/report.pdf"`);
    await t.until(`document.activeElement.getBoundingClientRect().top >= document.querySelector(".library-tools").getBoundingClientRect().bottom - 1
      && document.activeElement.getBoundingClientRect().bottom <= innerHeight + 1`);
  }
});
check("the Bot name is editable in the details pane", async (t) => {
  await t.click('[data-input="name"]');
  await t.evaluate(`getSelection().selectAllChildren(document.querySelector('[data-input="name"]'))`);
  await t.type("Pippin");
  await t.key("Enter");
  await t.until(`Skydocked.current().name === "Pippin" && document.getElementById("sidebar").textContent.includes("Pippin")`);
});

const fits = `(() => { const wide = [...document.querySelectorAll("#app *")].filter((el) => { const r = el.getBoundingClientRect(); return r.width && r.right > innerWidth + 1 && el.closest("#chat"); }); return document.documentElement.scrollWidth <= innerWidth && wide.length === 0; })()`;
check("below 1100 the details pane becomes a drawer", async (t) => {
  await t.until(`!Skydocked.detailsOpen()`);
  await t.until(fits);
  await t.act("toggle-details");
  await t.until(`Skydocked.state.drawer === "details"`);
  await t.key("Escape");
  await t.until(`Skydocked.state.drawer === null`);
}, { width: 1000 });
check("below 900 the sidebar becomes a rail", async (t) => {
  await t.until(`document.getElementById("sidebar").getBoundingClientRect().width < 100`);
  await t.until(fits);
}, { width: 860 });
check("below 620 the sidebar is a drawer that closes after a choice", async (t) => {
  await t.until(fits);
  await t.act("open-drawer");
  await t.until(`Skydocked.state.drawer === "sidebar"`);
  await t.wait(400);
  await t.click('#sidebar [data-bot="tally"]');
  await t.until(`Skydocked.state.selected === "tally" && Skydocked.state.drawer === null`);
}, { width: 420, height: 800 });
check("resizing across every width keeps the chat inside the window", async (t) => {
  for (const width of [1920, 1536, 1280, 1101, 1099, 901, 899, 621, 619, 360, 1400]) {
    await t.resize(width, 800, 1);
    await t.wait(380);
    if (!(await t.evaluate(fits))) throw new Error(`The chat is wider than the window at ${width}`);
  }
});

const FACE = `document.body.innerHTML.length + "|" + JSON.stringify([Skydocked.state, Skydocked.data.bots]) + "|" + document.querySelectorAll("dialog[open], .menu, .toast").length + document.activeElement.id + document.activeElement.className`;
for (const bot of ["pip", "marlow", "quill", "tally", "sprocket", "juno", "fern", "launch-crew"]) {
  for (const tab of ["activity", "library", ...(process.env.SKYDOCKED_PAGE ? ["routines", "skills"] : [])]) {
    check(`every button works for ${bot}, ${tab}`, async (t) => {
      await t.call("Page.addScriptToEvaluateOnNewDocument", { source: "localStorage.clear()" });
      const ready = `Skydocked.set({ selected: ${JSON.stringify(bot)}, tab: "${tab}" })`;
      await t.evaluate(ready);
      const names = await t.evaluate(`[...new Set([...document.querySelectorAll("#app [data-action]:not(:disabled)")].filter((el) => el.checkVisibility()).map((el) => el.dataset.action))]`);
      for (const name of names) {
        await t.open(t.url);
        await t.evaluate(ready);
        await t.settle();
        const before = await t.evaluate(FACE);
        await t.evaluate(`[...document.querySelectorAll('#app [data-action="${name}"]:not(:disabled)')].filter((el) => el.checkVisibility()).at(-1).click()`);
        await t.wait(30);
        if ((await t.evaluate(FACE)) === before && !["select-bot", "set-filter", "set-tab"].includes(name)) throw new Error(`${name} changed nothing`);
      }
    });
  }
}

await run(process.argv.slice(2));
