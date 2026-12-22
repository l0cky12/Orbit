import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launch } from "./browser.mjs";

const root = join(fileURLToPath(import.meta.url), "../../..");
const page = pathToFileURL(process.env.ORBIT_PAGE || join(root, "prototype/index.html")).href;
const cases = [];
const check = (name, run, { width = 1536, height = 912, query = "theme=dark" } = {}) => cases.push({ name, run, width, height, query });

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
  await t.see(".menu", "Mark as unread");
  await t.pick("Mark as unread");
  await t.until(`Orbit.bot("fern").unread === true`);
});
check("a Bot can be pinned and hidden from its menu", async (t) => {
  await t.click('#sidebar [data-bot="juno"]', "right");
  await t.pick("Pin");
  await t.until(`Orbit.bot("juno").pinned === true`);
  await t.click('#sidebar [data-bot="fern"]', "right");
  await t.pick("Hide from sidebar");
  await t.gone('#sidebar [data-bot="fern"]');
});
check("right-click on a message opens reply, copy and read aloud", async (t) => {
  await t.click('.msg[data-kind="text"]', "right");
  await t.see(".menu", "Read aloud");
  await t.pick("Reply");
  await t.until(`Boolean(Orbit.state.replyTo)`);
  await t.key("Escape");
  await t.until(`Orbit.state.replyTo === null`);
});
check("a reaction is added to a message", async (t) => {
  await t.click('.msg[data-kind="text"]', "right");
  const id = await t.evaluate(`document.querySelector('.msg[data-kind="text"]').dataset.id`);
  await t.click(".menu-reactions [data-emoji]");
  await t.until(`Boolean(Orbit.messages().find((m) => m.id === ${JSON.stringify(id)}).reaction)`);
});
for (const [action, title] of [["share", "Share"], ["manage", "Manage"], ["open-apps", "Connect apps"], ["create-bot", "Create"], ["open-computer", ""]]) {
  check(`${action} opens a dialog that Escape closes`, async (t) => {
    await t.act(action);
    await t.see("dialog[open]", title);
    await t.key("Escape");
    await t.gone("dialog[open]");
  });
}
for (const action of ["account-menu", "voice-menu", "language-menu"]) {
  check(`${action} opens and closes`, async (t) => {
    await t.act(action);
    await t.see(".menu", "");
    await t.key("Escape");
    await t.gone(".menu");
  });
}

check("a new Bot needs a name, then appears selected with an opening question", async (t) => {
  await t.act("create-bot");
  await t.until(`document.querySelector('dialog[open] [type="submit"]').disabled`);
  await t.click('dialog[open] input[name="name"]');
  await t.type("Beacon");
  await t.until(`!document.querySelector('dialog[open] [type="submit"]').disabled`);
  await t.click('dialog[open] [type="submit"]');
  await t.gone("dialog[open]");
  await t.until(`Orbit.current().name === "Beacon"`);
  await t.see("#sidebar", "Beacon");
  await t.until(`Orbit.messages().some((m) => m.kind === "question")`, 8000);
});

check("the palette filters, moves with arrows and opens a Bot", async (t) => {
  await t.key("k", { ctrl: true });
  await t.see("dialog[open]", "Pip");
  await t.type("tally");
  await t.until(`document.querySelectorAll('.palette-row').length < 6`);
  await t.key("Enter");
  await t.until(`Orbit.state.selected === "tally"`);
});
check("the palette opens a settings page", async (t) => {
  await t.key("k", { ctrl: true });
  await t.type("permissions");
  await t.key("Enter");
  await t.until(`document.querySelector('.settings-nav [aria-current="page"]')?.textContent.trim() === "Permissions"`);
});
check("settings changes the theme and the accent", async (t) => {
  await t.key(",", { ctrl: true });
  await t.see("dialog[open]", "Theme");
  const before = await t.evaluate(`getComputedStyle(document.querySelector(".msg.from-user .bubble")).backgroundColor`);
  await t.select("Theme", "Light");
  await t.until(`document.documentElement.dataset.theme === "light"`);
  await t.select("Accent", "Purple");
  await t.until(`getComputedStyle(document.querySelector(".msg.from-user .bubble")).backgroundColor !== ${JSON.stringify(before)}`);
});
check("a select opened while its dialog is still appearing stays beside its button", async (t) => {
  const gap = await t.evaluate(`(async () => {
    Orbit.openSettings();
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
  await t.evaluate(`Orbit.set({ theme: "light" })`);
  await t.open(page);
  await t.until(`document.documentElement.dataset.theme === "light"`);
});

const KEYS = [
  ["/", { ctrl: true }, `document.querySelector(".dialog-keys")?.open`],
  ["n", { ctrl: true }, `document.querySelector(".dialog-create")?.open`],
  ["f", { ctrl: true, shift: true }, `document.querySelector(".dialog-palette")?.open`],
  ["f", { ctrl: true }, `document.activeElement.id === "find-input"`],
  ["i", { ctrl: true }, `document.activeElement.id === "composer-input"`],
  ["2", { ctrl: true }, `Orbit.state.selected === document.querySelectorAll("#sidebar [data-bot]")[1].dataset.bot`],
  ["ArrowDown", { alt: true }, `Orbit.state.selected !== "pip"`],
];
for (const [key, held, result] of KEYS) {
  check(`${Object.keys(held).join("+")}+${key} works`, async (t) => {
    await t.key(key, held);
    await t.until(result);
  });
}
check("every listed shortcut runs without an error", async (t) => {
  const combos = await t.evaluate(`Orbit.shortcuts.flatMap((s) => s.rows).flatMap((r) => r.binds).filter(([, id]) => id).map(([c]) => c)`);
  if (combos.length < 8) throw new Error(`Only ${combos.length} shortcuts are listed`);
  for (const combo of combos) {
    const held = combo.split(" ");
    const key = held.pop();
    const before = await t.evaluate(FACE);
    await t.key({ "↑": "ArrowUp", "↓": "ArrowDown", "←": "ArrowLeft", "→": "ArrowRight" }[key] || key.toLowerCase(), { ctrl: held.includes("Ctrl"), alt: held.includes("Alt"), shift: held.includes("Shift") });
    await t.wait(60);
    if ((await t.evaluate(FACE)) === before) throw new Error(`${combo} changed nothing`);
    await t.evaluate(`document.querySelectorAll("dialog[open]").forEach((d) => d.remove()); Orbit.closeMenus()`);
  }
});

check("Enter sends, Shift Enter does not, and the Bot thinks then answers", async (t) => {
  await t.click("#composer-input");
  await t.type("Hello there");
  await t.key("Enter", { shift: true });
  const count = await t.evaluate(`Orbit.messages().length`);
  await t.key("Enter");
  await t.until(`Orbit.messages().length > ${count}`);
  await t.until(`document.getElementById("composer-input").value === ""`);
  await t.see(".status", "Thinking");
  await t.until(`Orbit.messages().at(-1).from === "bot"`, 6000);
  await t.gone(".status:not([hidden])");
  await t.until(`(() => { const s = document.getElementById("chat-scroll"); return s.scrollHeight - s.scrollTop - s.clientHeight < 4; })()`);
});
check("stop ends a running task", async (t) => {
  await t.send("run the tests");
  await t.until(`Orbit.messages().at(-1).kind === "tool"`, 6000);
  await t.act("stop");
  await t.until(`Orbit.messages().at(-1).took === "Stopped"`);
  await t.gone(".status:not([hidden])");
});
check("a task runs its steps and ends in a code block that copies", async (t) => {
  await t.send("fix the bug");
  await t.until(`Boolean(document.querySelector('[data-kind="tool"][data-state="running"], .tool[data-state="running"]'))`, 6000);
  await t.until(`document.querySelector(".msg:last-of-type pre, .msg pre") !== null && !Orbit.statusOf("pip")`, 12000);
  await t.click('[data-action="copy-code"]');
});
check("images arrive after their placeholders", async (t) => {
  await t.send("draw a poster");
  await t.until(`document.querySelectorAll(".image-tile.is-pending").length === 2`, 6000);
  await t.until(`document.querySelectorAll(".image-tile.is-pending").length === 0`, 6000);
});
check("answering the open question continues the conversation", async (t) => {
  await t.select_bot("tally");
  await t.until(`Orbit.messages().some((m) => m.kind === "question" && m.state === "open")`);
  await t.click('[data-action="toggle-option"]');
  if (await t.evaluate(`Boolean(document.querySelector('[data-action="submit-question"]:not([disabled])'))`)) await t.act("submit-question");
  await t.until(`!Orbit.messages().some((m) => m.kind === "question" && m.state === "open")`);
  await t.until(`Orbit.messages().at(-1).kind === "text" && Orbit.messages().at(-1).from === "bot"`, 6000);
});
check("typing a message instead marks the question skipped", async (t) => {
  await t.select_bot("tally");
  await t.send("Something different");
  await t.until(`Orbit.messages().some((m) => m.state === "skipped")`);
});
for (const [action, state] of [["approval-allow", "allowed"], ["approval-deny", "denied"]]) {
  check(`${action} settles the approval card`, async (t) => {
    await t.select_bot("sprocket");
    await t.act(action);
    await t.until(`Orbit.messages().some((m) => m.kind === "approval" && m.state === "${state}")`, 5000);
  });
}
check("a draft can be edited and sent", async (t) => {
  await t.send("write an email");
  await t.until(`Orbit.messages().at(-1).kind === "draft"`, 6000);
  await t.act("draft-edit");
  await t.until(`Orbit.messages().at(-1).state === "editing"`);
  await t.click('[data-input="draft"]');
  await t.type("Edited. ");
  await t.act("draft-send");
  await t.until(`(() => { const d = Orbit.messages().find((m) => m.kind === "draft"); return d.state === "sent" && d.body.includes("Edited."); })()`, 5000);
});
check("dictation puts words in the composer", async (t) => {
  await t.act("dictate");
  await t.until(`Boolean(Orbit.state.recording)`);
  await t.wait(1500);
  await t.act("dictate-done");
  await t.until(`!Orbit.state.recording && document.getElementById("composer-input").value.length > 3`, 5000);
});
check("voice chat starts, mutes and ends", async (t) => {
  await t.act("voice-chat");
  await t.until(`Boolean(Orbit.state.voiceChat)`);
  await t.act("voice-mute");
  await t.until(`Orbit.state.voiceMuted === true`);
  await t.act("voice-end");
  await t.until(`!Orbit.state.voiceChat`);
});
check("read aloud moves through the words, pauses and stops", async (t) => {
  await t.click('.msg[data-kind="text"]', "right");
  await t.pick("Read aloud");
  await t.until(`Boolean(Orbit.state.reading) && CSS.highlights.has("reading")`);
  await t.act("read-pause");
  await t.act("read-stop");
  await t.until(`!Orbit.state.reading`);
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
  await t.until(`!Orbit.detailsOpen() && document.getElementById("details").getBoundingClientRect().left >= innerWidth - 1`, 3000);
  await t.act("toggle-details");
  await t.until(`Orbit.detailsOpen()`);
});
check("the library filters by type, searches and clears", async (t) => {
  await t.select_bot("quill");
  await t.click('[data-tab="library"]');
  const all = await t.evaluate(`document.querySelectorAll(".library-row").length`);
  await t.click('[data-action="set-filter"]:not([aria-pressed="true"])');
  await t.until(`document.querySelectorAll(".library-row").length < ${all}`);
  await t.click(`[data-action="set-filter"]`);
  await t.click('[data-input="library"]');
  await t.type("zzz");
  await t.see(".library-none", "No matching results");
  await t.act("library-clear");
  await t.until(`document.querySelectorAll(".library-row").length === ${all}`);
  await t.act("sort-menu");
  await t.see(".menu", "Sort");
});
check("the Bot name is editable in the details pane", async (t) => {
  await t.click('[data-input="name"]');
  await t.evaluate(`getSelection().selectAllChildren(document.querySelector('[data-input="name"]'))`);
  await t.type("Pippin");
  await t.key("Enter");
  await t.until(`Orbit.current().name === "Pippin" && document.getElementById("sidebar").textContent.includes("Pippin")`);
});

const fits = `(() => { const wide = [...document.querySelectorAll("#app *")].filter((el) => { const r = el.getBoundingClientRect(); return r.width && r.right > innerWidth + 1 && el.closest("#chat"); }); return document.documentElement.scrollWidth <= innerWidth && wide.length === 0; })()`;
check("below 1100 the details pane becomes a drawer", async (t) => {
  await t.until(`!Orbit.detailsOpen()`);
  await t.until(fits);
  await t.act("toggle-details");
  await t.until(`Orbit.state.drawer === "details"`);
  await t.key("Escape");
  await t.until(`Orbit.state.drawer === null`);
}, { width: 1000 });
check("below 900 the sidebar becomes a rail", async (t) => {
  await t.until(`document.getElementById("sidebar").getBoundingClientRect().width < 100`);
  await t.until(fits);
}, { width: 860 });
check("below 620 the sidebar is a drawer that closes after a choice", async (t) => {
  await t.until(fits);
  await t.act("open-drawer");
  await t.until(`Orbit.state.drawer === "sidebar"`);
  await t.wait(400);
  await t.click('#sidebar [data-bot="tally"]');
  await t.until(`Orbit.state.selected === "tally" && Orbit.state.drawer === null`);
}, { width: 420, height: 800 });
check("resizing across every width keeps the chat inside the window", async (t) => {
  for (const width of [1920, 1536, 1280, 1101, 1099, 901, 899, 621, 619, 360, 1400]) {
    await t.resize(width, 800, 1);
    await t.wait(380);
    if (!(await t.evaluate(fits))) throw new Error(`The chat is wider than the window at ${width}`);
  }
});

const FACE = `document.body.innerHTML.length + "|" + JSON.stringify([Orbit.state, Orbit.data.bots]) + "|" + document.querySelectorAll("dialog[open], .menu, .toast").length + document.activeElement.id + document.activeElement.className`;
for (const bot of ["pip", "marlow", "quill", "tally", "sprocket", "juno", "fern", "launch-crew"]) {
  for (const tab of ["activity", "library"]) {
    check(`every button works for ${bot}, ${tab}`, async (t) => {
      const ready = `Orbit.set({ selected: ${JSON.stringify(bot)}, tab: "${tab}" })`;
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

function helpers(tab, url) {
  const until = async (expression, ms = 2500) => {
    const end = Date.now() + ms;
    while (!(await tab.evaluate(`Boolean(${expression})`))) {
      if (Date.now() > end) throw new Error(`Never true: ${expression.slice(0, 200)}`);
      await tab.wait(25);
    }
  };
  const t = Object.assign(Object.create(tab), {
    url, until,
    async mark(find) {
      if (!(await tab.evaluate(`(() => { document.querySelectorAll("[data-probe]").forEach((el) => delete el.dataset.probe); const el = ${find}; if (el) el.dataset.probe = ""; return Boolean(el); })()`))) throw new Error(`Nothing to click: ${find}`);
      await tab.click("[data-probe]");
    },
    act: (name) => t.mark(`[...document.querySelectorAll('[data-action="${name}"]:not(:disabled)')].find((el) => el.checkVisibility())`),
    see: (selector, text) => until(`[...document.querySelectorAll(${JSON.stringify(selector)})].some((el) => el.checkVisibility() && el.innerText.includes(${JSON.stringify(text)}))`),
    gone: (selector) => until(`![...document.querySelectorAll(${JSON.stringify(selector)})].some((el) => el.checkVisibility() && !el.matches(".is-closing"))`),
    async pick(label) {
      await until(`[...document.querySelectorAll(".menu [role^=menuitem]")].some((el) => el.innerText.trim().startsWith(${JSON.stringify(label)}))`);
      await t.mark(`[...document.querySelectorAll(".menu [role^=menuitem]")].find((el) => el.innerText.trim().startsWith(${JSON.stringify(label)}))`);
    },
    async select(label, value) {
      await t.mark(`[...document.querySelectorAll(".setting-row")].find((el) => el.innerText.trim().startsWith(${JSON.stringify(label)}))?.querySelector("button, .select")`);
      await t.pick(value);
    },
    async select_bot(id) {
      await tab.click(`#sidebar [data-bot="${id}"]`);
      await until(`Orbit.state.selected === "${id}"`);
    },
    async send(text) {
      await tab.click("#composer-input");
      await tab.type(text);
      await tab.key("Enter");
    },
  });
  return t;
}

const wanted = process.argv.slice(2);
const queue = cases.filter(({ name }) => !wanted.length || wanted.some((w) => name.includes(w)));
if (!queue.length) throw new Error(`No check matches: ${wanted.join(", ")}`);
const total = queue.length;
const failures = [];
async function worker() {
  const browser = await launch();
  for (let next = queue.shift(); next; next = queue.shift()) {
    const tab = await browser.page(next);
    const url = `${page}?${next.query}`;
    try {
      await tab.open(url);
      await tab.evaluate("localStorage.clear()");
      await tab.open(url);
      await next.run(helpers(tab, url));
      if (tab.errors.length) throw new Error(`Page error: ${tab.errors.join("; ")}`);
    } catch (error) {
      failures.push(`${next.name}\n    ${error.message.slice(0, 400)}`);
    }
    await tab.close();
  }
  await browser.close();
}
await Promise.all(Array.from({ length: 8 }, worker));
for (const failure of failures) console.log(`FAIL ${failure}`);
console.log(`${total - failures.length} of ${total} checks passed`);
if (failures.length) process.exitCode = 1;
