import { mkdtemp, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { suite } from "./checks.mjs";
import { standInSpeech } from "./speech.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const html = await readFile(process.env.SKYDOCKED_PAGE || join(root, "app/dist/index.html"));
/* Chromium sometimes shows a page from file:// no saved data after a reload. Over HTTP it does not. */
const server = createServer((_, response) => response.setHeader("Content-Type", "text/html").end(html));
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const page = `http://127.0.0.1:${server.address().port}/`;
const { check, run } = suite(page);

const SAVED_THEME = { query: "demo" };
const installed = `${page}?theme=dark`;
const OPEN_DIALOG = "dialog[open]:not(.is-closing)";
const UPDATE = "Updates arrive with the packaged app";
const UNSAVED = "Changes are not being saved in this window";

const reload = async (t) => {
  await t.open(t.url);
  await t.until(`document.querySelector("#sidebar [data-bot]")`);
};
const js = JSON.stringify;
const equal = (actual, expected, what) => {
  if (js(actual) !== js(expected)) throw new Error(`${what}: ${js(actual)} is not ${js(expected)}`);
};

const transcript = (t) => t.evaluate(`[...document.querySelectorAll(".msg")].map((el) => el.innerText)`);
const composer = (t) => t.evaluate(`document.getElementById("composer-input").value`);
const has = (t, selector) => t.evaluate(`Boolean(document.querySelector(${js(selector)}))`);
const seesToast = (t, text) => t.see(".toast", text);

async function botMenu(t, id, ...labels) {
  await t.click(`#sidebar [data-bot="${id}"]`, "right");
  for (const label of labels) await t.pick(label);
}
async function fill(t, name, text) {
  const field = `${OPEN_DIALOG} [name="${name}"]`;
  await t.until(`document.querySelector(${js(field)})`);
  await t.evaluate(`document.querySelector(${js(field)}).select()`);
  await t.type(text);
}
async function submit(t) {
  await t.click(`${OPEN_DIALOG} [type="submit"]`);
  await t.gone("dialog[open]");
}
async function cancel(t) {
  await t.click(`${OPEN_DIALOG} [data-action="close-dialog"]`);
  await t.gone("dialog[open]");
}
async function rename(t, name) {
  await t.click('[data-input="name"]');
  await t.evaluate(`getSelection().selectAllChildren(document.querySelector('[data-input="name"]'))`);
  if (name) await t.type(name);
  else {
    await t.key("Backspace");
    await t.until(`document.querySelector('[data-input="name"]').innerText.trim() === ""`);
  }
  await t.evaluate(`document.activeElement.blur()`);
}
async function plant(t, entries) {
  await t.open(`${page}?freeze`);
  await t.evaluate(`Object.entries(${js(entries)}).forEach(([key, value]) => localStorage.setItem(key, value))`);
}
const stored = (t, key) => t.evaluate(`localStorage.getItem(${js(key)})`);
const beforeLoad = (t, source) => t.call("Page.addScriptToEvaluateOnNewDocument", { source });

check("a new Bot keeps its look, its question and its place after a reload", async (t) => {
  await t.key("n", { ctrl: true });
  await fill(t, "name", "Beacon");
  await t.click(`${OPEN_DIALOG} [data-shape="gem"]`);
  await t.click(`${OPEN_DIALOG} [data-color="pink"]`);
  await submit(t);
  await t.until(`document.querySelector('.msg[data-kind="question"]')`, 8000);
  const before = await transcript(t);
  const order = `[...document.querySelectorAll("#sidebar [data-bot]")].map((el) => el.dataset.bot)`;
  const places = await t.evaluate(order);
  await reload(t);
  equal(await transcript(t), before, "conversation");
  equal(await t.evaluate(order), places, "order of the Bots");
  await t.see('#sidebar [aria-current="true"]', "Beacon");
  await t.until(`document.querySelector('#sidebar [aria-current="true"] .avatar').dataset.shape === "gem"`);
  await t.until(`document.querySelector('#sidebar [aria-current="true"] .avatar').style.getPropertyValue("--tone").includes("pink")`);
});
check("a sent message and its reply survive a reload", async (t) => {
  await t.send("Hello there");
  await t.until(`Skydocked.messages().at(-1).from === "bot"`, 6000);
  const before = await transcript(t);
  await reload(t);
  equal(await transcript(t), before, "conversation");
});
check("a reload in the middle of a task ends it and the Bot still answers", async (t) => {
  await t.send("run the tests");
  await t.until(`document.querySelector("#status")?.innerText.includes("Working")`, 6000);
  await reload(t);
  await t.gone(".status:not([hidden])");
  await t.gone("#messages .tool");
  await t.reveal('[data-action="toggle-activity"]');
  await t.act("toggle-activity");
  await t.see('.log-entry[data-entry="tool"]', "Stopped");
  await t.send("Hello there");
  await t.see(".status", "Thinking");
  await t.until(`Skydocked.messages().at(-1).from === "bot"`, 6000);
});
check("a reload while pictures load leaves no empty picture", async (t) => {
  await t.send("draw a poster");
  await t.until(`document.querySelectorAll(".image-tile.is-pending").length === 2`, 6000);
  await reload(t);
  await t.until(`document.querySelectorAll(".msg").length > 0`);
  equal(await t.evaluate(`document.querySelectorAll(".image-tile.is-pending").length`), 0, "pictures that never load");
});
check("a reload while an approval runs asks again", async (t) => {
  await t.select_bot("sprocket");
  await t.act("approval-allow");
  await reload(t);
  await t.act("approval-deny");
  await t.until(`Skydocked.messages().some((m) => m.kind === "approval" && m.state === "denied")`);
});
check("every Bot keeps its own unsent message", async (t) => {
  await t.select_bot("pip");
  await t.click("#composer-input");
  await t.type("For Pip");
  await t.select_bot("quill");
  equal(await composer(t), "", "message to Quill");
  await t.click("#composer-input");
  await t.type("For Quill");
  await reload(t);
  equal(await composer(t), "For Quill", "message to Quill");
  await t.select_bot("pip");
  equal(await composer(t), "For Pip", "message to Pip");
});
check("canceling a reply saves the target change and retries a failed draft save", async (t) => {
  await t.evaluate(`{
    window.skydockedWrites = 0;
    window.refuseSkydockedWrite = false;
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "skydocked") {
        window.skydockedWrites++;
        if (window.refuseSkydockedWrite) throw new DOMException("full", "QuotaExceededError");
      }
      setItem.call(this, key, value);
    };
  }`);
  const reply = async () => {
    await t.click('.msg[data-kind="text"]', "right");
    await t.pick("Reply");
  };
  await t.key("f", { ctrl: true });
  await t.until('document.querySelector("#find-input")');
  await t.key("Escape");
  await t.gone("#find-input");
  equal(await t.evaluate("skydockedWrites"), 0, "writes with an unchanged draft");

  await reply();
  const before = await stored(t, "skydocked");
  const { selected, replyTargets } = JSON.parse(before).value.view;
  equal(replyTargets[selected], await t.evaluate(`document.querySelector('.msg[data-kind="text"]').dataset.id`), "saved reply target");
  equal(await t.evaluate("skydockedWrites"), 1, "writes after choosing a reply");
  await t.evaluate("skydockedWrites = 0; refuseSkydockedWrite = true");
  await t.click("#composer-input");
  await t.type("Keep this draft");
  await seesToast(t, UNSAVED);
  equal(await t.evaluate("skydockedWrites"), 1, "failed writes");
  equal(await stored(t, "skydocked"), before, "saved data after the failed write");

  await t.evaluate("refuseSkydockedWrite = false");
  await t.act("reply-cancel");
  equal(await t.evaluate("skydockedWrites"), 2, "writes after the retry");
  await reload(t);
  equal(await composer(t), "Keep this draft", "draft after reload");
  equal(JSON.parse(await stored(t, "skydocked")).value.view.replyTargets?.[selected], undefined, "cancelled reply after reload");
});
check("typing saves changes to a Bot that the inspector already handed out", async (t) => {
  await t.click('.msg[data-kind="text"]', "right");
  await t.click(".menu-reactions [data-emoji]");
  await t.click("#composer-input");
  await t.type("Draft");
  await t.evaluate(`window.botForInspection = Skydocked.current();`);
  await t.type("!");
  await t.evaluate(`botForInspection.name = "Inspecting Bot";`);
  await t.type("!");
  await reload(t);
  await t.see(".hero-name", "Inspecting Bot");
  equal(await composer(t), "Draft!!", "draft after reload");
});
for (const [field, record] of [
  ["bots", "bots[0]"],
  ["library", "library.test[0]"],
]) {
  check(`typing saves an in-place edit to ${field} supplied to the inspector`, async (t) => {
    await t.click('.msg[data-kind="text"]', "right");
    await t.click(".menu-reactions [data-emoji]");
    await t.evaluate(`
      window.supplied = JSON.parse(localStorage.getItem("skydocked")).value.world;
      supplied.library = { test: [{ name: "Before", type: "Text", group: "Today", filter: "files" }] };
      Skydocked.data.${field} = supplied.${field};
    `);
    await t.click("#composer-input");
    await t.type("Draft");
    await t.evaluate(`supplied.${record}.name = "Edited"`);
    await t.type("!");
    equal(await t.evaluate(`JSON.parse(localStorage.getItem("skydocked")).value.world.${record}.name`), "Edited", "saved name");
    await reload(t);
    equal(await composer(t), "Draft!", "draft after reload");
  });
}
check("a reaction survives a reload, and so does taking it back", async (t) => {
  await t.select_bot("juno");
  await t.click('.msg[data-kind="text"]', "right");
  await t.click(".menu-reactions [data-emoji]");
  await t.until(`document.querySelector(".reaction")`);
  await reload(t);
  await t.until(`document.querySelector(".reaction")`);
  await t.click(".reaction");
  await t.until(`!document.querySelector(".reaction")`);
  await reload(t);
  equal(await has(t, ".reaction"), false, "reaction");
});
check("pinned, archived and unread Bots survive a reload", async (t) => {
  await botMenu(t, "juno", "Pin");
  await botMenu(t, "fern", "Archive");
  await t.select_bot("tally");
  await t.key("U", { ctrl: true, shift: true });
  await reload(t);
  await t.until(`document.querySelector('#pinned [data-bot="juno"]')`);
  equal(await has(t, '#roster [data-bot="fern"]'), false, "the archived Bot in the main list");
  await t.until(`Skydocked.bot("tally").unread`);
  await t.click("#archived summary");
  await botMenu(t, "fern", "Unarchive");
  await t.until(`document.querySelector('#roster [data-bot="fern"]')`);
  await reload(t);
  equal([await has(t, '#roster [data-bot="fern"]'), await has(t, "#archived")], [true, false], "the Bot in the main list and an Archived list");
});
check("a Bot becomes the default Bot from its menu", async (t) => {
  await botMenu(t, "juno", "Make default bot");
  await reload(t);
  await t.until(`document.querySelector('#pinned [data-bot="juno"] .badge-primary')`);
  equal(await primaryBot(t), ["juno"], "the default Bot");
  await botMenu(t, "pip", "Make default bot");
  await reload(t);
  await t.until(`document.querySelector('#pinned [data-bot="pip"] .badge-primary')`);
});
check("a new section and its Bots survive a reload", async (t) => {
  await botMenu(t, "juno", "Move to new section");
  await fill(t, "name", "Travel");
  await submit(t);
  await botMenu(t, "fern", "Move to section", "Travel");
  const roster = `[...document.querySelectorAll("#roster > *")].map((el) => el.dataset.bot ?? el.innerText).slice(0, 4)`;
  equal(await t.evaluate(roster), ["Travel", "juno", "fern", "Ungrouped"], "start of the list");
  await reload(t);
  equal(await t.evaluate(roster), ["Travel", "juno", "fern", "Ungrouped"], "start of the list");
  await botMenu(t, "juno", "Move to section", "Ungrouped");
  await botMenu(t, "fern", "Move to section", "Ungrouped");
  await reload(t);
  equal(await t.evaluate(roster).then((list) => list.slice(0, 3)), ["Travel", "Drag Bots or rooms here", "Ungrouped"], "a section without Bots");
  await t.click('[data-section="Travel"]', "right");
  await t.pick("Delete");
  await submit(t);
  await t.gone(".roster-section");
});
const repeats = (t, choice) => t.click(`${OPEN_DIALOG} [name="repeat"][value="${choice}"]`);
const editRoutine = async (t, title) => {
  await t.reveal(".routine-text");
  await t.mark(`[...document.querySelectorAll(".routine-text")].find((el) => el.innerText.includes(${js(title)}))`);
};
check("routines that are added, edited and switched off survive a reload", async (t) => {
  await t.select_bot("quill");
  await t.reveal('[data-action="add-routine"]');
  await t.act("add-routine");
  await fill(t, "title", "Reading list");
  await repeats(t, "advanced");
  await fill(t, "when", "Sundays at 10:00 AM");
  await submit(t);
  await editRoutine(t, "Battery news digest");
  await fill(t, "title", "Battery digest");
  await submit(t);
  await t.click('.routine [role="switch"]');
  const routines = `[...document.querySelectorAll(".routine")].map((el) => [el.innerText.trim(), el.querySelector("[role=switch]").ariaChecked])`;
  const expected = [["Battery digest\nPaused", "false"], ["Reading list\nSundays at 10:00 AM", "true"]];
  equal(await t.evaluate(routines), expected, "routines");
  await reload(t);
  await t.reveal(".routine-text");
  equal(await t.evaluate(routines), expected, "routines");
});
check("the schedule builder shows the next runs, and a routine opens on its own schedule", async (t) => {
  const set = (name, value) => t.evaluate(`(() => {
    const field = document.querySelector(${js(`${OPEN_DIALOG} [name="${name}"]`)});
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, ${js(value)});
    field.dispatchEvent(new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  })()`);
  const shows = async (summary, runs = 5) => {
    await t.see(`${OPEN_DIALOG} [role="status"]`, summary);
    equal(await t.evaluate(`document.querySelectorAll(${js(`${OPEN_DIALOG} .schedule-preview li`)}).length`), runs, `runs of "${summary}"`);
    equal(await t.evaluate(`document.querySelector(${js(`${OPEN_DIALOG} [type="submit"]`)}).disabled`), !runs, `Save is off for "${summary}"`);
  };
  const writes = (text) => t.until(`document.querySelector(${js(`${OPEN_DIALOG} [name="when"]`)})?.value === ${js(text)}`);
  const day = (value) => t.click(`${OPEN_DIALOG} [name="day"][value="${value}"]`);
  await t.select_bot("quill");
  await t.reveal('[data-action="add-routine"]');
  await t.act("add-routine");
  await fill(t, "title", "Water the plants");
  await shows("Runs on weekdays at 9:00 AM");
  await repeats(t, "daily");
  await set("time", "18:15");
  await shows("Runs every day at 6:15 PM");
  await repeats(t, "interval");
  await fill(t, "count", "0");
  await shows("Choose a whole number of hours, 1 or more.", 0);
  await fill(t, "count", "30");
  await set("unit", "minute");
  await shows("Runs every 30 minutes");
  await repeats(t, "days");
  await day(1);
  await shows("Choose at least one day.", 0);
  await day(2);
  await day(4);
  await shows("Runs on Tuesdays and Thursdays at 6:15 PM");
  await submit(t);
  await t.see(".routine", "Tuesdays and Thursdays at 6:15 PM");
  await editRoutine(t, "Water the plants");
  await shows("Runs on Tuesdays and Thursdays at 6:15 PM");
  equal(await t.evaluate(`[...document.querySelectorAll(${js(`${OPEN_DIALOG} :checked`)})].map((el) => el.value)`), ["schedule", "days", "2", "4"], "the choices of the saved routine");
  await repeats(t, "advanced");
  await writes("Tuesdays and Thursdays at 6:15 PM");
  await fill(t, "when", "whenever");
  await shows("Skydocked can't read this.", 0);
  await fill(t, "when", "   ");
  await shows("Write when it should run.", 0);
  await fill(t, "when", "0 9 1 * *");
  await shows("Runs on the cron schedule 0 9 1 * *");
  await submit(t);
  await reload(t);
  await t.select_bot("quill");
  await editRoutine(t, "Water the plants");
  await writes("0 9 1 * *");
  await repeats(t, "interval");
  await shows("Runs every 2 hours");
  await submit(t);
  await editRoutine(t, "Water the plants");
  await t.see(`${OPEN_DIALOG} .schedule-preview`, "The planned times stay as they are.");
  equal(await has(t, `${OPEN_DIALOG} .schedule-preview li`), false, "times of an interval that is already counting");
  await repeats(t, "advanced");
  await fill(t, "when", "Every 120 minutes");
  equal(await has(t, `${OPEN_DIALOG} .schedule-preview li`), false, "times of the same interval in other words");
  await fill(t, "when", "Every 3 hours");
  await shows("Runs every 3 hours");
  const first = `document.querySelector(${js(`${OPEN_DIALOG} .schedule-preview time`)}).dateTime`;
  const planned = await t.evaluate(first);
  await t.evaluate("{ const now = Date.now; Date.now = () => now() + 3_600_000; }");
  await t.until(`Date.parse(${first}) - Date.parse(${js(planned)}) >= 3_600_000`);
  await cancel(t);
});
const outcomes = (t) => t.evaluate(`[...document.querySelectorAll(".run")].map((el) => el.dataset.outcome)`);
const untilOutcome = (t, outcome) => t.until(`document.querySelector(".run")?.dataset.outcome === "${outcome}"`, 6000);
async function openRoutine(t) {
  await t.select_bot("pip");
  await t.reveal('[data-action="open-routines"]');
  await t.act("open-routines");
}
check("a reload in the middle of a routine run stops it", async (t) => {
  await openRoutine(t);
  await t.act("run-routine");
  await t.until(`document.querySelector(".run .tool")`, 6000);
  await reload(t);
  await openRoutine(t);
  await untilOutcome(t, "stopped");
  await t.see('.run .msg[data-kind="tool"]', "Stopped");
  equal(await has(t, '[data-action="stop-run"]'), false, "Stop on a run that is over");
});
check("a routine run that waits for approval still waits after a reload, and can be allowed", async (t) => {
  await openRoutine(t);
  await t.act("run-routine");
  await untilOutcome(t, "waiting_approval");
  await reload(t);
  await openRoutine(t);
  await untilOutcome(t, "waiting_approval");
  await t.act("approval-allow");
  await untilOutcome(t, "completed");
  await reload(t);
  await openRoutine(t);
  equal(await outcomes(t), ["completed"], "runs");
});
check("deleting a routine during a run removes the run and what it saved", async (t) => {
  await openRoutine(t);
  await t.act("run-routine");
  await untilOutcome(t, "waiting_approval");
  await t.act("delete-routine");
  await t.click(`${OPEN_DIALOG} [type="submit"]`);
  await t.until(`Skydocked.current().routines.length === 1`);
  await reload(t);
  const { bots, runs, conversations } = JSON.parse(await stored(t, "skydocked")).value.world;
  equal(runs.filter(({ routineId }) => !bots.some(({ routines }) => routines.some(({ id }) => id === routineId))), [], "runs");
  equal(Object.keys(conversations).sort(), [...bots, ...runs].map(({ id }) => id).sort(), "conversations");
});
check("Stop in the chat ends the turn first and the routine run after it, and the log shows both", async (t) => {
  await openRoutine(t);
  await t.act("run-routine");
  await untilOutcome(t, "waiting_approval");
  await t.select_bot("pip");
  await t.send("run the tests");
  await t.reveal('[data-action="toggle-activity"]');
  await t.act("toggle-activity");
  await t.see(".log-entry", "Running");
  const click = (detail) => `document.querySelector('[data-action="stop"]').dispatchEvent(new MouseEvent("click", { bubbles: true, detail: ${detail} }))`;
  await t.evaluate(click(1));
  await t.until(`document.querySelector('[data-action="stop"]')?.ariaLabel !== "Stop"`);
  await t.evaluate(click(2));
  await t.see("#status", "is waiting for your approval");
  const press = (repeat) => `document.querySelector('[data-action="stop"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, repeat: ${repeat} }))`;
  equal([await t.evaluate(press(false)), await t.evaluate(press(true))], [true, false], "a key press and its repeat reach Stop");
  await t.act("stop");
  await t.gone('[data-action="stop"]');
  const top = await t.evaluate(`[...document.querySelectorAll(".log-card .log-entry")].slice(0, 4).map((el) => el.querySelector("small").innerText)`);
  equal(top, ["Stopped", "Stopped", "2s", "Stopped"], "the newest entries in the log");
});
check("Stop in the chat still ends the turn while a message is read aloud", async (t) => {
  await t.select_bot("pip");
  await t.evaluate(standInSpeech);
  await t.evaluate("voiceOf.ms = 60_000; voiceOf.voices = []; setTimeout(() => { voiceOf.voices = [{ name: 'Late voice', lang: 'en-US', localService: true }]; speechSynthesis.dispatchEvent(new Event('voiceschanged')); }, 100)");
  await t.send("run the tests");
  await t.click('.msg[data-kind="text"]', "right");
  await t.pick("Read aloud");
  await t.see("#status", "Reading aloud");
  const size = `(({ scrollWidth, clientWidth }) => scrollWidth <= clientWidth)(document.getElementById("status"))`;
  equal(await t.evaluate(size), true, "the status line fits");
  await t.act("stop");
  await t.gone('[data-action="stop"]');
  await t.see("#status", "Reading aloud");
  await t.act("read-stop");
}, { width: 800 });
check("an entry of the log in the drawer moves focus to its message", async (t) => {
  await t.select_bot("sprocket");
  await t.act("toggle-details");
  await t.reveal('[data-action="toggle-activity"]');
  await t.act("toggle-activity");
  await t.see(".log-entry", "Waiting for your approval");
  await t.evaluate(`document.querySelector('.log-entry[data-entry="approval"]').focus()`);
  await t.key("Enter");
  await t.until(`document.getElementById("details").inert`);
  equal(await t.evaluate(`document.activeElement.dataset.kind`), "approval", "what has focus");
}, { width: 800 });
check("Stop in the chat withdraws a request that waits, and the log opens the run that was clicked", async (t) => {
  await t.select_bot("sprocket");
  await t.see("#status", "Waiting for your approval");
  await t.act("stop");
  await t.reveal('[data-action="toggle-activity"]');
  await t.act("toggle-activity");
  await t.see(".log-entry", "Stopped");
  await t.gone('[data-action="stop"]');
  await t.select_bot("pip");
  await openRoutine(t);
  for (let run = 0; run < 2; run++) {
    await t.act("run-routine");
    await untilOutcome(t, "waiting_approval");
    await t.act("stop-run");
    await untilOutcome(t, "stopped");
  }
  await t.key("Escape");
  await dialogsGone(t);
  await t.reveal('[data-action="toggle-activity"]');
  await t.act("toggle-activity");
  await t.evaluate(`document.querySelectorAll('.log-entry[data-entry="run"]')[1].click()`);
  await t.see(".dialog-routines", "History");
  const open = await t.evaluate(`[...document.querySelectorAll('[data-action="toggle-run"]')].map((el) => el.ariaExpanded)`);
  equal(open, ["false", "true"], "the runs that are open");
});
check("data saved before routines had runs still opens", async (t) => {
  await rename(t, "Marla");
  const saved = JSON.parse(await stored(t, "skydocked"));
  delete saved.value.world.runs;
  await plant(t, { skydocked: js(saved) });
  await reload(t);
  await t.see(".hero-name", "Marla");
  equal(await has(t, ".toast"), false, "notice about unreadable data");
});
check("a blank section or routine name changes nothing", async (t) => {
  await botMenu(t, "juno", "Move to new section");
  await fill(t, "name", "   ");
  await submit(t);
  equal(await has(t, ".roster-section"), false, "new section");
  await t.select_bot("quill");
  const routines = `[...document.querySelectorAll(".routine")].map((el) => el.innerText.trim())`;
  await t.reveal(".routine-text");
  const before = await t.evaluate(routines);
  const tryBlank = async () => {
    await fill(t, "title", "   ");
    await t.click(`${OPEN_DIALOG} [type="submit"]`);
    await t.see(`${OPEN_DIALOG} [role=alert]`, "Enter a routine title.");
    await cancel(t);
  };
  await t.reveal('[data-action="add-routine"]');
  await t.act("add-routine");
  await tryBlank();
  equal(await t.evaluate(routines), before, "routines after a blank new one");
  await t.click(".routine-text");
  await tryBlank();
  equal(await t.evaluate(routines), before, "routines after a blank edit");
});
check("an item removed from the Library stays removed", async (t) => {
  await t.select_bot("quill");
  await t.click('[data-tab="library"]');
  await t.click('.library-more[data-name="Battery glossary"]');
  await t.pick("Remove");
  await t.until(`document.querySelectorAll(".library-row").length === 5`);
  await reload(t);
  await t.until(`document.querySelectorAll(".library-row").length === 5`);
  equal(await has(t, '[data-name="Battery glossary"]'), false, "removed item");
});
check("an answered question stays answered", async (t) => {
  await t.select_bot("tally");
  await t.click('[data-action="toggle-option"]');
  await t.act("submit-question");
  const answers = `[...document.querySelectorAll('.msg[data-kind="question"] .option[data-chosen="true"]')].map((el) => el.innerText)`;
  const before = await t.evaluate(answers);
  await reload(t);
  equal(await has(t, '[data-action="toggle-option"]'), false, "open question");
  equal(await t.evaluate(answers), before, "answers");
});
check("a half-answered question keeps its choices and its own words", async (t) => {
  await t.select_bot("tally");
  await t.click('[data-action="toggle-option"]');
  await t.click('[data-input="other"]');
  await t.type("The gym");
  await reload(t);
  equal(await t.evaluate(`document.querySelectorAll('[data-action="toggle-option"][aria-checked="true"]').length`), 1, "choices");
  equal(await t.evaluate(`document.querySelector('[data-input="other"]').value`), "The gym", "own words");
});
check("an edited mail draft keeps its text", async (t) => {
  await t.select_bot("pip");
  await t.act("draft-edit");
  await t.click('[data-input="draft"]');
  await t.type("Edited. ");
  await reload(t);
  await t.until(`document.querySelector('[data-input="draft"]').value.includes("Edited. ")`);
  await t.act("draft-discard");
  await reload(t);
  equal(await has(t, '[data-action="draft-send"]'), false, "open draft");
});
check("a decided approval stays decided", async (t) => {
  await t.select_bot("sprocket");
  await t.act("approval-deny");
  await t.until(`Skydocked.messages().at(-1).from === "bot" && !Skydocked.statusOf("sprocket")`, 6000);
  const before = await transcript(t);
  await reload(t);
  equal(await transcript(t), before, "conversation");
});
const BUBBLE = `getComputedStyle(document.querySelector(".msg.from-user .bubble")).backgroundColor`;
const TEAL = "rgb(11, 132, 120)";
const swatch = (accent) => `${OPEN_DIALOG} [data-pick="accent"] [aria-label="${accent}"]`;
const spacing = (t) => t.evaluate(`({
  density: document.documentElement.dataset.density,
  turnGap: getComputedStyle(document.querySelector('[data-gap="turn"]')).marginTop,
  row: document.querySelector("#sidebar .row").getBoundingClientRect().height,
})`);
async function chooseCompactTeal(t) {
  await t.select("Density", "Compact");
  await t.click(swatch("Teal"));
  await t.key("Escape");
  await t.gone("dialog[open]");
}
check("theme, accent, panes and the chosen tab survive a reload", async (t) => {
  await t.key("b", { ctrl: true });
  await t.click('[data-tab="library"]');
  await t.key(",", { ctrl: true });
  await t.see(OPEN_DIALOG, "Theme");
  await t.select("Theme", "Light");
  await t.click(swatch("Purple"));
  await t.key("Escape");
  const color = await t.evaluate(BUBBLE);
  await reload(t);
  equal(await t.evaluate(`document.documentElement.dataset.theme`), "light", "theme");
  equal(await t.evaluate(BUBBLE), color, "accent");
  await t.until(`document.getElementById("app").matches(".is-compact.has-details")`);
  await t.until(`document.querySelector("#tab-library").ariaSelected === "true"`);
  await t.act("toggle-details");
  await reload(t);
  await t.until(`!document.getElementById("app").matches(".has-details")`);
}, SAVED_THEME);
check("Cozy is the first density, and Compact tightens messages and rows at once and after a reload", async (t) => {
  equal(await spacing(t), { density: "cozy", turnGap: "16px", row: 42 }, "the first look");
  await t.key(",", { ctrl: true });
  await chooseCompactTeal(t);
  const compact = { density: "compact", turnGap: "10px", row: 38 };
  equal([await spacing(t), await t.evaluate(BUBBLE)], [compact, TEAL], "after choosing Compact and Teal");
  await reload(t);
  equal([await spacing(t), await t.evaluate(BUBBLE)], [compact, TEAL], "after a reload");
});
check("arrow keys move through the accent swatches", async (t) => {
  await t.key(",", { ctrl: true });
  await t.click(swatch("Pink"));
  await t.key("ArrowRight");
  await t.until(`document.activeElement.matches(${js(`${swatch("Bot color")}[aria-checked="true"]`)})`);
  await t.key("ArrowLeft");
  equal(await t.evaluate(`Skydocked.state.prefs.accent`), "Pink", "the accent");
});
check("Computer Use starts the full desktop from a draft and keeps setup in settings", async (t) => {
  await openDesktop(t, function computerUse() {
    const { invoke } = globalThis.__TAURI_INTERNALS__;
    globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === "box_placement") return { defaultBox: null, assignments: [], privateBoxes: [] };
      if (command === "chat_follow_ups") return { sessionId: "desktop-test", messages: [], paused: false };
      if (command === "stop_computer_use") return globalThis.endReview("Computer Use stopped.");
      if (command !== "start_computer_use") return invoke(command, args);
      globalThis.review = args;
      return new Promise((resolve) => (globalThis.endReview = resolve));
    };
  });
  await t.act("skip-interview");
  await t.gone(INTERVIEW);
  await openPicker(t);
  await press(t, '[data-shelf="anthropic"]');
  await press(t, model("claude-cli:sonnet"));
  await t.act("composer-menu");
  await t.see(".composer-menu", "claude-cli / sonnet");
  await t.see(".composer-menu", "screenshots of all monitors and open app titles");
  await t.pick("Start Computer Use");
  await t.see(".setup-mode", "Computer Use · Full desktop");
  equal(await t.evaluate("!!globalThis.review"), false, "no empty session");
  await t.click("#composer-input");
  await t.type("Open the editor");
  await t.key("Enter");
  await t.see(".chat-follow-ups", "Press Esc to stop.");
  await t.evaluate(`review.chat.steps.onmessage("Typing in Inbox - Firefox")`);
  await t.see(".chat-follow-ups", "Typing in Inbox - Firefox");
  await t.key("Escape");
  await t.see(".msg", "Computer Use stopped.");
  equal(await t.evaluate("review.chat.sessionId"), "desktop-test", "bound to the local chat");
  equal(await t.evaluate("review.directDesktop"), true, "hands-free desktop");
  equal(await t.evaluate("review.draft"), "Open the editor", "unsent task");
  equal(await t.evaluate("review.selection.provider"), "claude-cli", "selected provider");
  equal(await t.evaluate("review.color"), "#8a42ff", "the first color");
  equal(await t.evaluate("sent"), [], "messages");
  equal(await composer(t), "Open the editor", "unsent draft");
  await t.key(",", { ctrl: true });
  await t.see("dialog", "Open Computer Use");
  await t.click(`${OPEN_DIALOG} [data-pick="computerUseColor"] [aria-label="Green"]`);
  await t.evaluate(`[...document.querySelectorAll("dialog button")].find(b => b.textContent === "Open Computer Use").click()`);
  await t.until("review.directDesktop === false");
  equal(await t.evaluate("review.color"), "#22b455", "the chosen color");
});
check("Computer Use refuses a draft with attachments", async (t) => {
  await openDesktop(t, keepSaved);
  await t.act("skip-interview");
  await t.gone(INTERVIEW);
  await attachInDesktop(t);
  await t.click("#composer-input");
  await t.type("Read the file");
  await t.act("composer-menu");
  await t.pick("Start Computer Use");
  await seesToast(t, "Remove attachments before starting Computer Use.");
  equal(await composer(t), "Read the file", "draft preserved");
});

check("the desktop app keeps density and accent after a restart", async (t) => {
  await desktopApp(t);
  await chooseCompactTeal(t);
  await t.until(`JSON.parse(localStorage.getItem("shell:skydocked"))?.value.view.prefs.density === "compact"`);
  await openDesktopSettings(t);
  await t.key("Escape");
  const look = `[document.documentElement.dataset.density, getComputedStyle(document.querySelector("#sidebar")).getPropertyValue("--row-height"), getComputedStyle(document.querySelector(".composer-button.is-fill")).backgroundColor]`;
  equal(await t.evaluate(look), ["compact", "44px", TEAL], "after a restart");
});
check("settings saved before density existed open as Cozy, with their theme and accent", async (t) => {
  await t.key(",", { ctrl: true });
  await t.select("Theme", "Light");
  await t.click(swatch("Teal"));
  const saved = JSON.parse(await stored(t, "skydocked"));
  delete saved.value.view.prefs.density;
  await plant(t, { skydocked: js(saved) });
  await reload(t);
  equal(await t.evaluate(`[document.documentElement.dataset.theme, document.documentElement.dataset.density]`), ["light", "cozy"], "theme and density");
  equal(await t.evaluate(BUBBLE), TEAL, "accent");
  equal(await has(t, ".toast"), false, "notice about unreadable data");
}, SAVED_THEME);
check("text on every accent is readable in light and dark", async (t) => {
  await t.key(",", { ctrl: true });
  const accents = await t.evaluate(`[...document.querySelectorAll(${js(`${OPEN_DIALOG} [data-pick="accent"] [role="radio"]`)})].map((el) => el.ariaLabel)`);
  await t.key("Escape");
  await t.gone("dialog[open]");
  const ratios = await t.evaluate(`(() => {
    const channel = (v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    const luminance = (rgb) => { const [r, g, b] = rgb.match(/\\d+/g).map(Number).map(channel); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const bubble = document.querySelector(".msg.from-user .bubble");
    return ["dark", "light"].flatMap((theme) => ${js(accents)}.map((accent) => {
      Skydocked.set({ theme, prefs: { ...Skydocked.state.prefs, accent } });
      const { backgroundColor, color } = getComputedStyle(bubble);
      const [hi, lo] = [luminance(backgroundColor), luminance(color)].sort((a, b) => b - a);
      return [theme, accent, backgroundColor, Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100];
    }));
  })()`);
  equal(accents.length, 9, "accent swatches");
  equal(ratios.filter(([, , background, ratio]) => background === "rgba(0, 0, 0, 0)" || ratio < 4.5), [], "accents without a fill or under 4.5:1");
});
check("Boxes keeps the last scan when returning from host setup or bot assignments", async (t) => {
  await t.evaluate('Skydocked.openSettings("boxes")');
  const status = ".box-platforms [role=status]";
  await t.see(status, "Detected on this PC");
  await t.act("scan");
  await t.see(status, "Detected just now");
  for (const action of ["add-host", "roster"]) {
    await t.act(action);
    await t.click(".box-bar button.box-text");
    await t.see(status, "Detected");
    equal(await t.evaluate(`document.querySelector(${js(status)}).innerText`), "Detected just now", action);
  }
});
check("Permissions keeps a connected app block after reopening Settings", async (t) => {
  const open = async () => {
    await t.key(",", { ctrl: true });
    await t.click('.settings-nav [data-page="permissions"]');
    await t.until('document.querySelector(".permissions")');
    for (const key of ["reads", "writes"]) equal(await has(t, `.permissions [data-toggle="${key}"]`), false, key);
    await t.see(".permissions", "Never allow");
  };
  const rule = "Never create Calendar events";
  await open();
  await t.click('button[aria-label="Add Never allow rule"]');
  await t.type(rule);
  await t.key("Enter");
  await t.see(".permission-rule", rule);
  await t.key("Escape");
  await t.gone("dialog[open]");
  await open();
  await t.see(".permission-rule", rule);
});
check("every switch in Settings keeps its new position", async (t) => {
  const flipped = {};
  const position = (key) => t.evaluate(`document.querySelector('dialog[open] [data-toggle="${key}"]').ariaChecked`);
  const general = async (each) => {
    await t.key(",", { ctrl: true });
    await t.see(OPEN_DIALOG, "Theme");
    await t.click('.settings-nav [data-page="general"]');
    for (const key of await t.evaluate(`[...document.querySelectorAll("dialog[open] [data-toggle]")].map((el) => el.dataset.toggle)`)) await each(key);
  };
  await general(async (key) => {
    const before = await position(key);
    await t.click(`dialog[open] [data-toggle="${key}"]`);
    flipped[key] = await position(key);
    if (flipped[key] === before) throw new Error(`${key} did not switch`);
  });
  equal(Object.keys(flipped).sort(), ["autoUpdate", "chatShortcut", "login", "notify", "sound", "spelling", "tray", "voiceOnPoint", "wordWrap"], "General switches");
  await reload(t);
  const after = {};
  await general(async (key) => (after[key] = await position(key)));
  equal(after, flipped, "switches");
});
check("the order of the Library survives a reload", async (t) => {
  await t.select_bot("quill");
  await t.click('[data-tab="library"]');
  await t.act("sort-menu");
  await t.pick("Group by");
  await t.pick("Type");
  await t.key("Escape");
  const list = `document.querySelector("#details").innerText`;
  await t.until(`!${list}.includes("Last week")`);
  const before = await t.evaluate(list);
  await reload(t);
  equal(await t.evaluate(list), before, "Library");
});
const servicesShown = (t) => t.evaluate(`[...document.querySelectorAll('dialog[open] [data-google-service]')].map((el) => el.dataset.googleService)`);
const presetsShown = (t) => t.evaluate(`[...document.querySelectorAll('dialog[open] [data-preset]')].map((el) => el.dataset.preset)`);
const PRESETS = ["cloudflare", "github", "tailscale", "vercel"];
check("Apps lists Google and the connectors, and Settings has the installed skills", async (t) => {
  await t.key("M", { ctrl: true, shift: true });
  await t.see(OPEN_DIALOG, "Google Sites");
  await t.see(OPEN_DIALOG, "Tailscale");
  equal((await servicesShown(t)).sort(), ["calendar", "contacts", "docs", "drive", "gmail", "sheets", "sites", "slides", "tasks"], "Google services");
  equal((await presetsShown(t)).sort(), PRESETS, "presets");
  await t.key("Escape");
  await t.gone("dialog[open]");
  await t.key(",", { ctrl: true });
  await t.see(OPEN_DIALOG, "Theme");
  equal(await has(t, '[data-page="connectors"]'), false, "Connectors page in Settings");
  equal(await has(t, '[data-page="skills"]'), true, "Skills page in Settings");
});
check("the search in Apps filters Google and the connectors", async (t) => {
  await t.act("open-apps");
  await t.see(OPEN_DIALOG, "Google Sites");
  await t.type("sheets");
  await t.until(`document.querySelectorAll('dialog[open] [data-google-service]').length === 1`);
  equal([await servicesShown(t), await presetsShown(t)], [["sheets"], []], "rows for sheets");
  await t.evaluate(`document.activeElement.select()`);
  await t.type("vercel");
  await t.until(`document.querySelectorAll('dialog[open] [data-preset]').length === 1`);
  equal([await servicesShown(t), await presetsShown(t)], [[], ["vercel"]], "rows for vercel");
  await t.evaluate(`document.activeElement.select()`);
  await t.type("zzzz");
  await t.see(OPEN_DIALOG, "No apps match that search.");
});
check("the search in Apps finds Gmail by its connected account", async (t) => {
  await t.act("open-apps");
  await connectGmail(t);
  await t.until(`document.querySelector('dialog[open] [data-google-service="gmail"] [aria-label="Manage Gmail"]')`, 10_000);
  await t.click(`${OPEN_DIALOG} [aria-label="Search apps"]`);
  await t.type("ana@example.com");
  await t.until(`document.querySelectorAll('dialog[open] [data-google-service]').length === 1`);
  equal(await servicesShown(t), ["gmail"], "Google services for the connected account");
});
async function connectGmail(t) {
  await t.until(`document.querySelector('dialog[open] [data-google-connect="gmail"]')`);
  await t.click(`${OPEN_DIALOG} [data-google-connect="gmail"]`);
}
check("the search in Apps keeps a Google sign-in that is not finished", async (t) => {
  await beforeLoad(t, `{ const later = window.setTimeout; window.setTimeout = (run, ms, ...rest) => later(run, ms === 2500 ? 60_000 : ms, ...rest); }`);
  await reload(t);
  await t.act("open-apps");
  await connectGmail(t);
  await t.until(`document.querySelector("dialog[open] [data-google-cancel]")`);
  await t.click(`${OPEN_DIALOG} [aria-label="Search apps"]`);
  await t.type("vercel");
  await t.until(`document.querySelectorAll('dialog[open] [data-preset]').length === 1`);
  equal(await servicesShown(t), ["gmail"], "Google services");
  await t.click(`${OPEN_DIALOG} [data-google-cancel]`);
  await t.until(`!document.querySelector("dialog[open] [data-google-service]")`);
});
check("a Google account signs in and is removed in Apps", async (t) => {
  await t.key("k", { ctrl: true });
  await t.see(OPEN_DIALOG, "Apps");
  await t.type("connectors");
  await t.until(`document.querySelectorAll("dialog[open] .palette-row").length === 1`);
  await t.key("Enter");
  await connectGmail(t);
  await t.until(`document.querySelector('dialog[open] [data-google-service="gmail"] [aria-label="Manage Gmail"]')`, 10_000);
  await t.click(`${OPEN_DIALOG} [aria-label="View Gmail details"]`);
  await t.click(`${OPEN_DIALOG} [data-google-remove="1001"]`);
  await t.click(`dialog[open] form .is-danger`);
  await t.until(`document.querySelector('dialog[open] [data-google-connect="gmail"]')`);
});
check("a change is saved at once, not when the window closes", async (t) => {
  await rename(t, "Marla");
  equal((await stored(t, "skydocked")).includes("Marla"), true, "name in the storage");
});

const WRONG = {
  "text that is not JSON": () => "{nope",
  "a later version": (raw) => js({ ...JSON.parse(raw), version: 99 }),
  "a missing part": (raw) => js({ ...JSON.parse(raw), value: {} }),
  "a wrong value in a Bot": (raw) => raw.replace(/"shape":"[^"]+"/, '"shape":"unknown"'),
  "a wrong value in the interface": (raw) => raw.replace(/"theme":"[^"]+"/, '"theme":"unknown"'),
};
for (const [name, damage] of Object.entries(WRONG)) {
  check(`saved data with ${name} opens the sample and keeps the old copy`, async (t) => {
    await t.key("b", { ctrl: true });
    await rename(t, "Marla");
    const raw = damage(await stored(t, "skydocked"));
    await plant(t, { skydocked: raw });
    await reload(t);
    await seesToast(t, "Saved data could not be read");
    await t.see(".hero-name", "Marlow");
    equal(await has(t, "#app.is-compact"), false, "compact list");
    equal(await stored(t, "skydocked.unreadable"), raw, "old copy");
    await rename(t, "Marnie");
    await reload(t);
    await t.see(".hero-name", "Marnie");
    equal(await has(t, ".toast"), false, "notice after the repair");
  });
}
check("a saved choice of a Bot that is gone opens another Bot", async (t) => {
  await t.key("b", { ctrl: true });
  const raw = await stored(t, "skydocked");
  await plant(t, { skydocked: raw.replace(/"selected":"[^"]+"/, '"selected":"nobody"') });
  await reload(t);
  await t.until(`document.querySelector('#sidebar [aria-current="true"]') && document.querySelectorAll(".msg").length > 0`);
});
check("opening a link to a Bot that is gone saves nothing", async (t) => {
  await t.select_bot("quill");
  const before = await stored(t, "skydocked");
  await t.open(`${page}?demo&bot=gone&theme=light&slow=300`);
  await t.until(`document.querySelector(".msg")`);
  equal(await stored(t, "skydocked"), before, "saved data");
  await rename(t, "Marla");
  equal((await stored(t, "skydocked")).includes("Marla"), true, "name in the storage");
});
for (const [name, source] of [
  ["full", `Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); };`],
  ["blocked", `Object.defineProperty(window, "localStorage", { get() { throw new DOMException("blocked", "SecurityError"); } });`],
]) {
  check(`${name} storage is reported once and the app keeps working`, async (t) => {
    await beforeLoad(t, source);
    await t.open(t.url);
    await rename(t, "Marla");
    await seesToast(t, UNSAVED);
    await t.until(`!document.querySelector(".toast")`, 5000);
    await t.send("Hello there");
    await t.until(`Skydocked.messages().at(-1).from === "bot"`, 6000);
    await t.wait(400);
    equal(await has(t, ".toast"), false, "second notice");
  });
}
check("unreadable data stays where it is when there is no room for a copy", async (t) => {
  await plant(t, { skydocked: "{nope" });
  await beforeLoad(t, `
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.endsWith(".unreadable")) throw new DOMException("full", "QuotaExceededError");
      setItem.call(this, key, value);
    };`);
  await t.open(t.url);
  await seesToast(t, UNSAVED);
  await t.see(".hero-name", "Marlow");
  await rename(t, "Marla");
  await t.see("#sidebar", "Marla");
  equal(await stored(t, "skydocked"), "{nope", "old data");
});

const allowWrites = (t, count) => t.evaluate(`{
  window.writesLeft = ${count};
  window.setItem ??= Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    if (window.writesLeft-- < 1) throw new DOMException("full", "QuotaExceededError");
    window.setItem.call(this, key, value);
  };
}`);
const leaveRoomFor = (t, letters) => t.evaluate(`{
  let size = 0;
  for (let step = 2 ** 23; step >= 1; step /= 2) {
    try {
      localStorage.setItem("filler", "z".repeat(size + step));
      size += step;
    } catch {}
  }
  localStorage.setItem("filler", "z".repeat(size - ${letters}));
}`);
const everything = async (t) => ({
  bots: await t.evaluate("Skydocked.data.bots.map(({ id, name }) => [id, name])"),
  selected: await t.evaluate(`document.querySelector('#sidebar [aria-current="true"]').dataset.bot`),
  messages: await transcript(t),
  draft: await composer(t),
  compact: await has(t, "#app.is-compact"),
});
const dialogsGone = (t) => t.until(`!document.querySelector("dialog")`);
async function createBot(t, name) {
  await t.key("n", { ctrl: true });
  await fill(t, "name", name);
  await submit(t);
  await dialogsGone(t);
  await t.see(".hero-name", name);
}
async function writeDraft(t, text) {
  await t.click("#composer-input");
  await t.type(text);
}
async function askForReset(t, row = "Sample data", title = "Go back to the sample data?") {
  // Account asks which apps are connected, to show the network of Skydocked Cloud.
  await t.evaluate(`{
    const shell = globalThis.__TAURI_INTERNALS__;
    const invoke = shell?.invoke;
    if (shell) shell.invoke = async (command, args, options) => (await invoke(command, args, options)) ?? (command === "connector_overview" ? { connectors: [] } : null);
  }`);
  await t.key(",", { ctrl: true });
  await t.click('.settings-nav [data-page="account"]');
  await t.mark(`[...document.querySelectorAll("dialog[open] .setting-row")].find((el) => el.innerText.includes(${js(row)}))?.querySelector("button")`);
  await t.see(".dialog-small", title);
}
const ACTIONS = {
  "sending a message": (t) => t.key("Enter"),
  "creating a Bot": (t) => createBot(t, "Beacon"),
  "deleting a Bot": async (t) => {
    await botMenu(t, "marlow", "Delete");
    await submit(t);
    await dialogsGone(t);
  },
  "going back to the sample": async (t) => {
    await askForReset(t);
    await t.click('.dialog-small [type="submit"]');
    await t.gone(".dialog-small");
  },
};
for (const [name, act] of Object.entries(ACTIONS)) {
  const customize = async (t) => {
    await t.key("b", { ctrl: true });
    await rename(t, "Marla");
    await writeDraft(t, "Hello there");
  };
  check(`${name} is saved whole, in one write`, async (t) => {
    await customize(t);
    const before = await everything(t);
    await allowWrites(t, 1);
    await act(t);
    const after = await everything(t);
    equal(js(after) === js(before), false, "nothing changed");
    equal(await t.evaluate("window.writesLeft"), 0, "writes left");
    await reload(t);
    equal(await everything(t), after, "saved data");
  });
  check(`${name} without room leaves the last save whole`, async (t) => {
    await customize(t);
    const before = await everything(t);
    await allowWrites(t, 0);
    await act(t);
    await seesToast(t, UNSAVED);
    await reload(t);
    equal(await everything(t), before, "saved data");
  });
}
async function noticeInSettings(t) {
  await allowWrites(t, 0);
  await t.key(",", { ctrl: true });
  await t.click(`${OPEN_DIALOG} [role="switch"]`);
  await seesToast(t, UNSAVED);
}
/** Like Chromium, the recorder loses what is announced before the page is first drawn. */
const RECORDER = `{
  let drawn = false;
  requestAnimationFrame(() => requestAnimationFrame(() => (drawn = true)));
  window.announced = [];
  document.ariaNotify = (text) => drawn && window.announced.push(text);
}`;
async function record(t) {
  await beforeLoad(t, RECORDER);
  await reload(t);
}
const told = async (t) => {
  await t.wait(400);
  return t.evaluate(`[
    ...window.announced,
    ...[...document.querySelectorAll('[aria-live], [role="log"], [role="status"], [role="alert"]')]
      .filter((el) => el.ariaLive !== "off" && el.innerText.trim())
      .map((el) => "live region: " + el.innerText),
  ]`);
};
const raiseUpdate = `Skydocked.toast(${js(UPDATE)})`;
const pressSettings = `document.dispatchEvent(new KeyboardEvent("keydown", { key: ",", ctrlKey: true, bubbles: true }))`;
check("a notice that a dialog covers at once is announced once", async (t) => {
  await record(t);
  await t.evaluate(`${raiseUpdate}; ${pressSettings}`);
  await t.until(`document.querySelector("dialog[open]")?.ariaLabel === "Settings"`);
  await seesToast(t, UPDATE);
  equal(await told(t), [UPDATE], "announcements in Settings");
  await t.key("Escape");
  await dialogsGone(t);
  equal(await told(t), [UPDATE], "announcements after Settings");
});
check("a notice is announced once while slow dialogs open and close over it", async (t) => {
  await record(t);
  await noticeInSettings(t);
  const steps = await t.evaluate(`(async () => {
    const steps = [];
    const { showModal } = HTMLDialogElement.prototype;
    HTMLDialogElement.prototype.showModal = function () {
      for (const end = performance.now() + 300; performance.now() < end; );
      showModal.call(this);
      steps.push("opened");
      this.addEventListener("close", () => steps.push("closed"));
    };
    const pause = () => new Promise((resolve) => setTimeout(resolve, 160));
    for (let round = 0; round < 3; round++) {
      document.querySelector(".settings-invite").click();
      await pause();
      [...document.querySelectorAll("dialog[open] .dialog-close")].at(-1).click();
      await pause();
    }
    return steps;
  })()`);
  equal(steps, ["opened", "closed", "opened", "closed", "opened", "closed"], "dialog changes");
  await t.key("Escape");
  await dialogsGone(t);
  equal(await told(t), [UNSAVED], "announcements");
});
check("two notices raised at once are both announced, in order", async (t) => {
  await record(t);
  await allowWrites(t, 0);
  await t.key(",", { ctrl: true });
  await t.evaluate(`${raiseUpdate}; document.querySelector('dialog[open] [role="switch"]').click()`);
  await seesToast(t, UNSAVED);
  equal(await told(t), [UPDATE, UNSAVED], "announcements");
});
check("a held key announces its notice once and does not delay the next one", async (t) => {
  await record(t);
  await t.evaluate(`window.held = setInterval(() => ${raiseUpdate}, 33)`);
  await t.wait(1000);
  await t.evaluate("clearInterval(window.held)");
  await t.act("account-menu");
  await t.pick("Sign out");
  await t.until(`document.querySelector(".toast").textContent !== ${js(UPDATE)}`);
  equal(await told(t), [UPDATE, await t.evaluate(`document.querySelector(".toast").textContent`)], "announcements");
});
check("a notice that comes back after it is gone is announced again", async (t) => {
  await record(t);
  await t.act("account-menu");
  await t.pick("Updates");
  await seesToast(t, UPDATE);
  await t.until(`!document.querySelector(".toast")`, 4000);
  await t.act("account-menu");
  await t.pick("Updates");
  equal(await told(t), [UPDATE, UPDATE], "announcements");
});
check("a notice that arrives while a dialog closes is announced once", async (t) => {
  await record(t);
  await t.key(",", { ctrl: true });
  const closing = await t.evaluate(`(async () => {
    const dialog = document.querySelector("dialog[open]");
    const closed = new Promise((resolve) => dialog.addEventListener("close", resolve, { once: true }));
    dialog.querySelector(".dialog-close").click();
    await closed;
    await new Promise(requestAnimationFrame);
    ${raiseUpdate};
    return dialog.isConnected;
  })()`);
  equal(closing, true, "dialog is still closing");
  await dialogsGone(t);
  equal(await told(t), [UPDATE], "announcements");
});
check("a notice at startup is announced once the page is drawn", async (t) => {
  await plant(t, { skydocked: "{first" });
  await record(t);
  await seesToast(t, "Saved data could not be read");
  equal(await told(t), [await t.evaluate(`document.querySelector(".toast").textContent`)], "announcements");
});
check("each new message of a Bot is announced once, and the rest of the conversation is not", async (t) => {
  await record(t);
  await t.send("Remind me every week");
  await t.until(`Skydocked.messages().at(-1).kind === "question"`, 6000);
  await t.gone(".status");
  await t.send("Hello there");
  await t.until(`Skydocked.messages().at(-1).from === "bot"`, 6000);
  await t.gone(".status");
  const announcements = ["Marlow: When should this run?", `Marlow: ${await t.evaluate("Skydocked.messages().at(-1).md")}`];
  equal(await told(t), announcements, "announcements");
  await t.key(",", { ctrl: true });
  await t.key("Escape");
  await dialogsGone(t);
  await t.select_bot("quill");
  equal(await told(t), announcements, "announcements after Settings and in another conversation");
});
check("the end of a voice chat is announced once", async (t) => {
  await record(t);
  await t.act("voice-chat");
  await t.act("voice-end");
  equal(await told(t), ["Marlow: Voice chat ended, Simulated"], "announcements");
});
for (const [action, outcome] of Object.entries({ allow: "Allowed", deny: "Denied" })) {
  check(`a request and its outcome are each announced once: ${action}`, async (t) => {
    await record(t);
    await t.send("Book a venue");
    await t.until(`Skydocked.messages().at(-1).kind === "approval"`, 6000);
    await t.see("#status", "Waiting for your approval");
    const announcements = ["Marlow: Submit the form on harborprint.example?"];
    equal(await told(t), announcements, "announcements of the request");
    await t.act(`approval-${action}`);
    await t.until(`Skydocked.messages().at(-1).kind === "text"`, 6000);
    announcements.push(`Marlow: ${outcome} · Submit forms`, `Marlow: ${await t.evaluate("Skydocked.messages().at(-1).md")}`);
    equal(await told(t), announcements, "announcements");
  });
}
check("the status line announces work once without naming the tool", async (t) => {
  await record(t);
  await t.send("Fix the bug");
  await t.until(`document.querySelector(".status-label")?.textContent === "Working"`, 6000);
  equal(await told(t), ["live region: Working"], "announcements during the task");
  await t.until(`Skydocked.messages().at(-1).md?.startsWith("Fixed.")`, 9000);
  await t.gone(".status");
  equal((await told(t)).map((text) => text.slice(0, 14)), ["Marlow: Fixed."], "announcements after the task");
});
check("pictures are announced once, when they can be opened", async (t) => {
  await record(t);
  await t.evaluate(`(() => {
    const notify = document.ariaNotify;
    document.ariaNotify = (text) => notify(document.querySelector('[aria-label="Open Direction B.png"]') ? text : "too early: " + text);
  })()`);
  await t.send("Draw a poster");
  await t.until(`document.querySelector(".image-tile.is-pending")`, 6000);
  await t.until(`!document.querySelector(".image-tile.is-pending")`, 6000);
  await t.gone(".status");
  const reply = await t.evaluate("Skydocked.messages().at(-1).md.replaceAll('*', '')");
  equal(await told(t), ["Marlow: Direction A.png, Direction B.png", `Marlow: ${reply}`], "announcements");
});
check("going back to the sample announces nothing", async (t) => {
  await t.select_bot("sprocket");
  await t.act("approval-deny");
  await t.until(`Skydocked.messages().at(-1).kind === "text"`, 6000);
  await record(t);
  await t.see(".receipt", "Denied");
  await ACTIONS["going back to the sample"](t);
  await t.key("Escape");
  await dialogsGone(t);
  await t.select_bot("sprocket");
  await t.see(".approval", "Allow Sprocket to open a pull request?");
  equal(await told(t), [], "announcements");
});
check("a notice on the page stays in place when Settings replaces the palette", async (t) => {
  await t.act("account-menu");
  await t.pick("Updates");
  await t.until(`getComputedStyle(document.querySelector(".toast")).opacity === "1"`);
  await t.key("k", { ctrl: true });
  await t.type("settings");
  await t.evaluate(`{
    const notice = document.querySelector(".toast");
    const { top } = notice.getBoundingClientRect();
    window.moved = false;
    const look = () => {
      window.moved ||= notice.getBoundingClientRect().top !== top;
      requestAnimationFrame(look);
    };
    look();
  }`);
  await t.key("Enter");
  await t.until(`document.querySelector("dialog[open]")?.ariaLabel === "Settings" && !document.querySelector("dialog:not([open])")`);
  equal(await t.evaluate("window.moved"), false, "notice moved");
});
check("a click on a notice leaves the dialog under it open", async (t) => {
  await noticeInSettings(t);
  await t.click(".toast");
  equal(await has(t, OPEN_DIALOG), true, "dialog is open");
});
check("a notice does not blink when the dialog under it closes", async (t) => {
  await noticeInSettings(t);
  await t.until(`getComputedStyle(document.querySelector(".toast")).opacity === "1"`);
  await t.evaluate(`{
    window.dimmest = 1;
    const look = () => {
      const notice = document.querySelector(".toast");
      window.dimmest = Math.min(window.dimmest, notice?.checkVisibility() ? getComputedStyle(notice).opacity : 0);
      requestAnimationFrame(look);
    };
    look();
  }`);
  await t.key("Escape");
  await dialogsGone(t);
  equal(await t.evaluate("window.dimmest"), 1, "lowest opacity");
});
check("the next change saves what there was no room for", async (t) => {
  await allowWrites(t, 0);
  await t.key("b", { ctrl: true });
  await t.send("Hello there");
  await seesToast(t, UNSAVED);
  await allowWrites(t, Infinity);
  await rename(t, "Marnie");
  await reload(t);
  await t.see(".hero-name", "Marnie");
  equal((await transcript(t)).some((text) => text.includes("Hello there")), true, "message in the conversation");
  equal(await composer(t), "", "draft");
  equal(await has(t, "#app.is-compact"), true, "compact list");
});
check("a draft that is cleared makes room for a message in a full storage", async (t) => {
  await t.select_bot("quill");
  await writeDraft(t, "q".repeat(3000));
  await t.select_bot("marlow");
  await leaveRoomFor(t, 500);
  await t.send(`Hello there ${"m".repeat(1500)}`);
  await seesToast(t, UNSAVED);
  await t.select_bot("quill");
  await t.click("#composer-input");
  await t.evaluate(`document.getElementById("composer-input").select()`);
  await t.key("Backspace");
  await reload(t);
  equal(await composer(t), "", "draft for Quill");
  await t.select_bot("marlow");
  equal((await transcript(t)).some((text) => text.includes("Hello there")), true, "message in the conversation");
  equal(await composer(t), "", "draft for Marlow");
});
check("a second unreadable save does not replace the copy of the first", async (t) => {
  for (const raw of ["{first", "{second", "{third"]) {
    await plant(t, { skydocked: raw });
    await reload(t);
    await seesToast(t, "Saved data could not be read");
  }
  equal(await t.evaluate("Object.values(localStorage).sort()"), ["{first", "{second", "{third"], "copies");
});
check("two Bots made while the clock stands still stay apart", async (t) => {
  await beforeLoad(t, "Date.now = () => 1800000000000;");
  await t.open(t.url);
  await createBot(t, "Beacon");
  await writeDraft(t, "For Beacon only");
  await createBot(t, "Lantern");
  equal(await composer(t), "", "draft of the second Bot");
  await t.see("#sidebar", "Beacon");
});
check("messages, Bots and routines can be made over plain HTTP from another computer", async (t) => {
  await t.open(t.url.replace("127.0.0.1", "skydocked.test"));
  equal(await t.evaluate("isSecureContext"), false, "secure page");
  await t.send("Hello there");
  await t.see(".msg", "Hello there");
  await createBot(t, "Beacon");
  await t.select_bot("quill");
  await t.reveal('[data-action="add-routine"]');
  await t.act("add-routine");
  await fill(t, "title", "Morning check");
  await submit(t);
  await t.see(".routine", "Morning check");
});
check("opening Skydocked and looking around saves nothing", async (t) => {
  await t.key("f", { ctrl: true });
  await t.key("Escape");
  await t.resize(700, 900);
  await t.resize(1536, 912);
  equal(await t.evaluate("Object.keys(localStorage)"), [], "saved data");
});
check("the capture mode neither shows nor changes saved data", async (t) => {
  await rename(t, "Marla");
  await reload(t);
  await t.open(`${page}?freeze`);
  await t.see("#sidebar", "Marlow");
  await rename(t, "Marnie");
  await t.see("#sidebar", "Marnie");
  await t.wait(400);
  await reload(t);
  await t.see("#sidebar", "Marla");
});
check("Settings can put the sample back, and Cancel changes nothing", async (t) => {
  await rename(t, "Marla");
  await t.send("Hello there");
  await t.key("b", { ctrl: true });
  await askForReset(t);
  await t.click('.dialog-small [data-action="close-dialog"]');
  await t.gone(".dialog-small");
  equal(await t.evaluate(`Skydocked.bot("marlow").name`), "Marla", "name after Cancel");
  await t.key("Escape");
  await t.gone("dialog[open]");
  await askForReset(t);
  await t.click('.dialog-small [type="submit"]');
  await t.gone(".dialog-small");
  const isSample = async () => {
    await t.see(".hero-name", "Marlow");
    equal(await t.evaluate(`[...document.querySelectorAll(".msg")].some((el) => el.innerText.includes("Hello there"))`), false, "old message");
    equal(await has(t, "#app.is-compact"), false, "compact list");
  };
  await isSample();
  await reload(t);
  await isSample();
});

const SLOW = { query: "theme=dark&demo&slow=800" };
check("opening shows a loading state, then the conversation, then its messages", async (t) => {
  await t.see('[role="status"]', "Opening Skydocked");
  await t.see('#chat [role="status"]', "Loading conversation");
  await t.see("#sidebar", "Marlow");
  await t.see(".msg", "A3 it is");
  await t.gone(".loading");
}, SLOW);
check("the startup animation covers the loading state and opens as soon as Skydocked is ready", async (t) => {
  equal(await t.evaluate(`document.querySelector(".splash-sky").checkVisibility()`), true, "animation while opening");
  const opened = await t.evaluate(`new Promise((resolve) => new MutationObserver((_, observer) => {
    if (!document.querySelector("#sidebar")) return;
    observer.disconnect();
    resolve(Boolean(document.querySelector("#splash.is-open")));
  }).observe(document.body, { childList: true, subtree: true }))`);
  equal(opened, true, "opens in the frame that first shows Skydocked");
  await t.click("#composer-input");
  await t.type("Hi");
  equal(await composer(t), "Hi", "message typed during the animation");
  await t.gone("#splash");
}, SLOW);
check("Quick Chat and the capture mode have no startup animation", async (t) => {
  for (const query of ["demo&quick=center&slow=800", "demo&point=screen&slow=800", "freeze"]) {
    await t.open(`${page}?${query}`);
    equal(await has(t, "#splash"), false, query);
  }
});
check("shortcuts do nothing until Skydocked has opened", async (t) => {
  await t.see('[role="status"]', "Opening Skydocked");
  for (const key of ["n", "k", ","]) await t.key(key, { ctrl: true });
  await t.until(`document.querySelector(".msg")`);
  equal(await has(t, "dialog[open]"), false, "dialog");
  await t.key("n", { ctrl: true });
  await t.see(OPEN_DIALOG, "Create new Bot");
}, SLOW);
check("a message written while the conversation loads is kept until it can be sent", async (t) => {
  await t.see("#chat", "Loading conversation");
  await t.send("Hello there");
  equal(await composer(t), "Hello there", "message");
  await t.until(`document.querySelector(".msg")`);
  await t.click("#composer-input");
  await t.key("Enter");
  equal(await composer(t), "", "message after sending");
  await t.see(".msg.from-user", "Hello there");
}, SLOW);
check("a conversation loads once", async (t) => {
  await t.until(`document.querySelector(".msg")`);
  await t.select_bot("quill");
  await t.see("#chat", "Loading conversation");
  await t.until(`document.querySelector(".msg")`);
  await t.select_bot("marlow");
  equal(await has(t, ".loading"), false, "loading state");
  await t.see(".msg", "A3 it is");
}, SLOW);
check("changing the Bot while its conversation loads shows the right messages", async (t) => {
  await t.until(`document.querySelector(".msg")`);
  await t.select_bot("quill");
  await t.select_bot("juno");
  await t.see(".msg", "night train");
  await t.wait(900);
  await t.see(".msg", "night train");
  await t.gone(".loading");
}, SLOW);
check("a new Bot does not wait for a conversation to load", async (t) => {
  await t.until(`document.querySelector(".msg")`);
  await t.key("n", { ctrl: true });
  await fill(t, "name", "Beacon");
  await submit(t);
  equal(await has(t, ".loading"), false, "loading state");
  await t.see(".msg", "I'm Beacon");
}, SLOW);

const shapes = (t) => t.evaluate(`['#sidebar [data-bot="marlow"] .avatar', "#details .avatar"].map((s) => document.querySelector(s).dataset.shape)`);
const tones = (t) => t.evaluate(`['#sidebar [data-bot="marlow"] .avatar', "#details .avatar"].map((s) => document.querySelector(s).style.getPropertyValue("--tone"))`);
check("AI avatar previews a result and keeps it on failure", async (t) => {
  await t.evaluate(`(() => {
    const send = window.fetch;
    window.fetch = (path, options) => {
      if (path !== "/v1/home/avatar") return send(path, options);
      if (options.body !== JSON.stringify({ prompt: "Red fox" })) return Response.json({ error: "Try again" }, { status: 502 });
      const canvas = document.createElement("canvas");
      return Response.json({ image: canvas.toDataURL("image/jpeg").split(",")[1] });
    };
  })()`);
  await t.act("edit-avatar");
  await t.click(".picture-options [aria-expanded]");
  await t.click(".picture-prompt textarea");
  await t.type("Red fox");
  await t.click(".picture-prompt button");
  await t.until('document.querySelector(".create-face img")?.naturalWidth === 256');
  await t.click(".picture-prompt textarea");
  await t.type("!");
  await t.click(".picture-prompt button");
  await t.see(".picture-picker [role=alert]", "Try again");
  await submit(t);
  await reload(t);
  await t.until('document.querySelector("#details .avatar img")?.naturalWidth === 256');
}, { query: "theme=dark&demo&agentd" });
check("photo avatars survive creation, cancel, replacement and removal", async (t) => {
  async function upload(color) {
    const before = await t.evaluate('document.querySelector(".create-face img")?.src ?? ""');
    await t.evaluate(`(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 600;
      canvas.getContext("2d").fillStyle = "${color}";
      canvas.getContext("2d").fillRect(0, 0, 600, 150);
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      const files = new DataTransfer();
      files.items.add(new File([blob], "face.png", { type: blob.type }));
      const input = document.querySelector('dialog[open] input[type=file]');
      input.files = files.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await t.until(`document.querySelector(".create-face img")?.src !== ${js(before)}`);
    await t.until('document.querySelector(".create-face img")?.naturalWidth === 256 && !document.querySelector("dialog[open] [type=submit]").disabled');
    return t.evaluate('document.querySelector(".create-face img").src');
  }
  const current = 'document.querySelector(\'#sidebar [aria-current="true"] .avatar img\')';
  await t.key("n", { ctrl: true });
  await fill(t, "name", "Photo");
  const first = await upload("red");
  if (!first.startsWith("data:image/jpeg;base64,") || first.length > 24000) throw new Error("Invalid thumbnail");
  await submit(t);
  await reload(t);
  await t.until(`${current}?.src === ${js(first)}`);
  await t.act("edit-avatar");
  await upload("blue");
  await cancel(t);
  equal(await t.evaluate(`${current}.src`), first, "cancelled photo");
  await t.act("edit-avatar");
  const next = await upload("green");
  await submit(t);
  await reload(t);
  await t.until(`${current}?.src === ${js(next)}`);
  await t.act("edit-avatar");
  await t.click(".picture-options button:first-child");
  await submit(t);
  await reload(t);
  await t.until('document.querySelector(\'#sidebar [aria-current="true"] .avatar svg\')');
});
check("a new shape and color show in every place and survive a reload", async (t) => {
  await t.act("edit-avatar");
  await t.click(`${OPEN_DIALOG} [data-shape="kite"]`);
  await t.click(`${OPEN_DIALOG} [data-color="red"]`);
  await submit(t);
  for (const again of [false, true]) {
    if (again) await reload(t);
    equal(await shapes(t), ["kite", "kite"], "shapes");
    equal(await tones(t), ["var(--bot-red)", "var(--bot-red)"], "colors");
  }
});
check("Cancel in the avatar dialog changes nothing", async (t) => {
  const before = [await shapes(t), await tones(t)];
  await t.act("edit-avatar");
  await t.click(`${OPEN_DIALOG} [data-shape="kite"]`);
  await t.click(`${OPEN_DIALOG} [data-color="red"]`);
  await cancel(t);
  equal([await shapes(t), await tones(t)], before, "avatar");
});
check("Bot settings save the name and profile as they are typed", async (t) => {
  await t.act("manage");
  await t.see('[data-setting="apps"]', "Unavailable");
  await t.click(".bot-name input");
  await t.key("a", { ctrl: true });
  await t.type("Marla");
  await t.click(".bot-about textarea");
  await t.key("a", { ctrl: true });
  await t.type("Paints signs.");
  await t.key("Escape");
  await t.gone(OPEN_DIALOG);
  for (const again of [false, true]) {
    if (again) await reload(t);
    await t.see("#sidebar", "Marla");
    await t.see(".hero-name", "Marla");
    await t.reveal(".about");
    await t.see(".about", "Paints signs.");
  }
});
check("an empty name goes back to the old one", async (t) => {
  await rename(t, "");
  await t.see(".hero-name", "Marlow");
  await t.see("#sidebar", "Marlow");
});
check("a deleted Bot is gone after a confirmation, also after a reload", async (t) => {
  await botMenu(t, "marlow", "Delete");
  await t.see(OPEN_DIALOG, "Delete Marlow?");
  await cancel(t);
  await t.see("#sidebar", "Marlow");
  await botMenu(t, "marlow", "Delete");
  await submit(t);
  await t.gone('#sidebar [data-bot="marlow"]');
  await t.until(`document.querySelector('#sidebar [aria-current="true"]') && document.querySelectorAll(".msg").length > 0`);
  await reload(t);
  equal(await has(t, '#sidebar [data-bot="marlow"]'), false, "deleted Bot");
});
check("a Bot can be deleted while it answers", async (t) => {
  await t.send("fix the bug");
  await t.see(".status", "Thinking");
  await botMenu(t, "marlow", "Delete");
  await submit(t);
  await t.gone('#sidebar [data-bot="marlow"]');
  await t.gone(".status:not([hidden])");
  await t.wait(2500);
  equal(await t.evaluate(`document.querySelectorAll('#sidebar [data-bot="marlow"]').length`), 0, "deleted Bot");
});
check("a Bot that answers in the background marks itself unread", async (t) => {
  const unread = `Skydocked.bot("marlow").unread`;
  await t.select_bot("tally");
  await t.select_bot("marlow");
  await t.until(`!${unread}`);
  await t.send("Hello there");
  await t.select_bot("tally");
  equal(await t.evaluate(`Boolean(${unread})`), false, "unread before the reply");
  await t.until(unread, 6000);
  await reload(t);
  await t.until(unread);
  await t.select_bot("marlow");
  await t.until(`!${unread}`);
  equal(await t.evaluate(`Skydocked.messages().at(-1).from`), "bot", "sender of the last message");
});
check("avatars keep moving while other things change", async (t) => {
  await t.evaluate(`document.querySelectorAll("#sidebar .avatar").forEach((el) => (el.wasHere = true))`);
  await t.send("Hello there");
  await t.until(`Skydocked.messages().at(-1).from === "bot"`, 6000);
  await rename(t, "Marla");
  await t.key("b", { ctrl: true });
  await t.until(`!document.getAnimations().some((animation) => animation.transitionProperty === "width")`);
  await t.select_bot("tally");
  equal(await t.evaluate(`[...document.querySelectorAll("#sidebar .avatar")].filter((el) => !el.wasHere).length`), 0, "avatars that started again");
});
check("code inside the label of a link is shown", async (t) => {
  await t.send("See [`plan.md` today](https://example.com/plan)");
  await t.until(`document.querySelector('.bubble a[href="https://example.com/plan"]')`);
  equal(await t.evaluate(`document.querySelector('.bubble a[href="https://example.com/plan"]').innerHTML`), "<code>plan.md</code> today", "link");
});
check("a character that Skydocked uses to hold code in place is shown", async (t) => {
  await t.send("Mark \uE0000\uE000 and `x\uE0001\uE000` stay");
  await t.see(".chat", "Mark");
  equal(await t.evaluate(`[...document.querySelectorAll(".msg.from-user .bubble")].at(-1).innerText`), "Mark \uE0000\uE000 and x\uE0001\uE000 stay", "message");
});
check("a running task stays out of chat and its steps open in the Activity log", async (t) => {
  await t.send("run the tests");
  await t.until(`document.querySelector("#status")?.innerText.includes("Working")`, 6000);
  await t.gone("#messages .tool, .log-entry");
  await t.reveal('[data-action="toggle-activity"]');
  await t.act("toggle-activity");
  const row = '.log-entry[data-entry="tool"]';
  await t.see(row, "Running");
  await t.click(row);
  await t.see(".log .steps", "Run the suite");
  await t.until(`document.querySelector(".log .steps li:nth-child(2)")?.dataset.state === "active"`, 6000);
  await t.click(row);
  await t.gone(".log .steps");
  await t.until(`document.querySelector(".log-entry")?.innerText.includes("4s")`, 6000);
  await t.gone("#messages .tool, .log .steps");
});
check("a disabled menu item opens no submenu", async (t) => {
  await botMenu(t, "marlow", "Move to new section");
  await fill(t, "name", "Work");
  await submit(t);
  await botMenu(t, "pip");
  await t.until(`document.querySelector(".menu")`);
  const at = (label) => t.evaluate(`(() => {
    const box = [...document.querySelectorAll(".menu-item")].find((el) => el.innerText.trim().startsWith(${js(label)})).getBoundingClientRect();
    return [box.x + 30, box.y + box.height / 2];
  })()`);
  const hover = async (label) => {
    await t.mouse("mouseMoved", ...(await at(label)));
    await t.settle();
  };
  await hover("Move to section");
  equal(await t.evaluate(`document.querySelectorAll(".menu").length`), 1, "menus for Pip");
  await t.key("Escape");
  await botMenu(t, "quill");
  await t.until(`document.querySelector(".menu")`);
  await hover("Move to section");
  equal(await t.evaluate(`document.querySelectorAll(".menu").length`), 2, "menus for Quill");
});
check("find marks a capital letter that has no plain small letter", async (t) => {
  await t.send("\u0130zmir");
  await t.see(".chat", "\u0130zmir");
  await t.key("f", { ctrl: true });
  await t.type("izmir");
  await t.until(`CSS.highlights.get("find")?.size === 1`);
  equal(await t.evaluate(`[...CSS.highlights.get("find")].map(String).join("|")`), "\u0130zmir", "marked text");
});
check("find marks the right letters after a letter that changes length", async (t) => {
  await t.send("\u0130\u0130 Zebra (1) and zebra (2)");
  await t.see(".chat", "Zebra (1)");
  await t.key("f", { ctrl: true });
  await t.type("zebra (");
  await t.until(`CSS.highlights.get("find")?.size === 2`);
  equal(await t.evaluate(`[...CSS.highlights.get("find")].map(String).join("|")`), "Zebra (|zebra (", "marked text");
});

const LOGIN_PAGE = "https://example.com/skydocked-sample-sign-in";
const press = (t, selector) => t.until(`document.querySelector(${js(selector)})`).then(() => t.click(selector));
const model = (key) => `[data-model="${key}"]`;
const effort = (level) => `[data-effort="${level}"]`;
const row = (provider, rest = "") => `.provider[data-provider="${provider}"]${rest}`;
const detail = (provider, rest = "") => `.account-detail[data-provider="${provider}"]${rest}`;
/** The row that a program shares with the API of the same company. */
const ROWS = { "codex-cli": "openai", "claude-cli": "anthropic", "grok-cli": "xai", "opencode-cli": "opencode" };
async function openProvider(t, provider) {
  if (await has(t, ".account-back")) await press(t, ".account-back");
  await press(t, row(ROWS[provider] ?? provider, " .account-summary"));
  await t.until(`document.querySelector(${js(detail(provider))})`);
}
const inPicker = (t, attribute) => t.evaluate(`[...document.querySelectorAll(".picker [data-${attribute}]")].map((el) => el.dataset.${attribute})`);
const pressed = (t, selector) => t.until(`document.querySelector(${js(selector)})?.getAttribute("aria-pressed") === "true"`);
const seesChoice = (t, label) => t.until(`document.querySelector(".picker-trigger")?.ariaLabel === ${js(`Model: ${label}`)}`);
const modelSwitch = (key) => `[data-model-switch="${key}"]`;
const savedPrefs = async (t) => JSON.parse(await t.evaluate(`JSON.stringify(Skydocked.state.prefs)`));
async function star(t, key) {
  await t.evaluate(`document.querySelector(${js(model(key))}).focus()`);
  await t.click(`${model(key)} + .picker-star`);
}
async function openPicker(t) {
  await t.act("model-picker");
  await t.until(`document.querySelector(".picker [data-model], .picker-notice") && !document.querySelector(".picker-models[aria-busy=true]")`);
}
async function openProviders(t) {
  // Settings that just closed stay in the page while they fade, and their buttons would be found first.
  await t.until(`!document.querySelector("dialog.is-closing")`);
  await t.evaluate(`void Skydocked.openSettings("providers")`);
  await t.until(`document.querySelector('.providers[aria-busy="false"] .provider')`);
}

const skillNames = (t) => t.evaluate(`[...document.querySelectorAll(".skills [data-skill]")].map((el) => el.dataset.skill)`);
async function openSkills(t) {
  await t.act("open-apps");
  await press(t, '[data-action="app-categories"]');
  await t.pick("Skills");
  await t.until(`document.querySelector('.skills[aria-busy="false"] [data-skill]')`);
}
async function fillSkill(t, fields) {
  for (const [name, value] of Object.entries(fields)) {
    await t.evaluate(`document.querySelector('.skill-editor [name="${name}"]').select()`);
    await t.type(value);
  }
}
const saveSkill = (t) => t.click(".skill-editor footer .is-solid");

check("Apps creates, edits and deletes a skill", async (t) => {
  await openSkills(t);
  await t.act("new-skill");
  await t.until(`document.activeElement.matches('.skill-editor [name="name"]')`);
  await fillSkill(t, { name: "Trip plan", description: "Use for travel.", instructions: "Ask for the dates." });
  equal(await t.evaluate(`document.querySelector('.skill-editor [name="folder"]').value`), "trip-plan", "the suggested folder");
  await saveSkill(t);
  await t.see(".skills", "Use for travel.");
  equal(await skillNames(t), ["meeting-notes", "trip-plan", "weekly-report"], "skills after the create");

  await press(t, '[data-skill="trip-plan"]');
  await t.until(`document.querySelector('.skill-editor [name="instructions"]')?.value === "Ask for the dates."`);
  await fillSkill(t, { name: "Travel plan" });
  await saveSkill(t);
  await t.see(".skills", "Travel plan");
  equal(await skillNames(t), ["meeting-notes", "trip-plan", "weekly-report"], "skills after the edit");

  await press(t, '[data-skill="trip-plan"]');
  await press(t, ".skill-editor .is-danger");
  await t.see(".dialog-small", "Delete Travel plan?");
  await t.click(".dialog-small .is-danger");
  await t.until(`document.querySelector(".skills") && !document.querySelector('[data-skill="trip-plan"]')`);
  equal(await skillNames(t), ["meeting-notes", "weekly-report"], "skills after the delete");
});

check("a new skill never replaces one with the same folder", async (t) => {
  await openSkills(t);
  await t.act("new-skill");
  await t.until(`document.querySelector(".skill-editor")`);
  await fillSkill(t, { name: "Weekly report", description: "Another one.", instructions: "Replace it." });
  await saveSkill(t);
  await t.see('.skill-editor [role="alert"]', "already exists");
  equal(await t.evaluate(`document.querySelector('.skill-editor [name="instructions"]').value`), "Replace it.", "the typed text");
});

/** The user's own two skills and the ones from providers. */
const SKILLS = ["code-review", "lesson-plan", "meal-plan", "meeting-notes", "poster", "release-notes", "slide-deck", "trip-planner", "weekly-report"];
const optionNames = (t, menu = ".skill-picker") => t.evaluate(`[...document.querySelectorAll("${menu} [data-skill]")].map((el) => el.dataset.skill)`);
const isMarked = (t, slug) => t.until(`(() => {
  const marked = document.querySelectorAll('.skill-picker [aria-selected="true"]');
  return marked.length === 1 && marked[0].dataset.skill === ${js(slug)} && document.querySelector(".skill-picker input").getAttribute("aria-activedescendant") === marked[0].id;
})()`);
async function openSkillPicker(t) {
  await t.act("composer-menu");
  await t.pick("Use a skill");
  await t.until(`document.activeElement.matches(".skill-picker input")`);
}
const writes = (t) => t.until(`document.activeElement.id === "composer-input" && !document.querySelector(".menu")`);

check("the skill picker filters, moves with the arrows and names the skill in the message", async (t) => {
  await t.click("#composer-input");
  await t.type("what shipped?");
  await openSkillPicker(t);
  await t.until(`document.querySelector(".skill-picker [data-skill]")`);
  equal(await optionNames(t), SKILLS, "every skill");
  await isMarked(t, "code-review");
  await t.key("ArrowUp");
  await isMarked(t, "weekly-report");
  await t.key("ArrowDown");
  await isMarked(t, "code-review");
  await t.key("ArrowDown");
  await isMarked(t, "lesson-plan");
  await t.type("transcript");
  await isMarked(t, "meeting-notes");
  equal(await optionNames(t), ["meeting-notes"], "skills for transcript");
  await t.key("Enter");
  await writes(t);
  equal(await composer(t), "Use the meeting-notes skill: what shipped?", "the message");

  await openSkillPicker(t);
  await isMarked(t, "meeting-notes");
  await t.click('.skill-picker [data-skill="weekly-report"]');
  await writes(t);
  equal(await composer(t), "Use the weekly-report skill: what shipped?", "the message after another choice");
});

check("the skill picker says when nothing matches, keeps Tab inside and closes with Escape", async (t) => {
  await openSkillPicker(t);
  await t.type("invoices");
  await t.see('.skill-picker [role="status"]', "No skills match \u201cinvoices\u201d.");
  equal(await t.evaluate(`document.querySelector(".skill-picker input").ariaExpanded`), "false", "the list");
  await t.key("Enter");
  await t.key("ArrowDown");
  equal(await has(t, ".skill-picker"), true, "the picker after Enter");
  equal(await composer(t), "", "the message");
  await t.key("Tab");
  await t.until(`document.activeElement.matches('[data-action="manage-skills"]')`);
  await t.key("Tab");
  await t.until(`document.activeElement.matches(".skill-picker input")`);
  await t.key("Escape");
  await t.gone(".skill-picker");
  await t.until(`document.activeElement.matches('[data-action="composer-menu"]')`);
  await openSkillPicker(t);
  await t.act("manage-skills");
  await t.see(".dialog-apps .skills", "Weekly report");
});

const skillPickerFits = (t, menu = ".skill-menu") => t.evaluate(`(() => {
  const box = document.querySelector("${menu}").getBoundingClientRect();
  return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= document.querySelector(".composer").getBoundingClientRect().top;
})()`);
check("the skill picker fits a narrow window", async (t) => {
  await openSkillPicker(t);
  await t.until(`document.querySelector(".skill-picker [data-skill]")`);
  equal(await skillPickerFits(t), true, "the picker above the composer");
}, { width: 380, height: 420 });

check("Apps shows where a skill comes from, and Escape goes back to it", async (t) => {
  await openSkills(t);
  await t.see(".skills .setting-row", "skills/weekly-report/SKILL.md");
  await press(t, '[data-skill="weekly-report"]');
  await t.until(`document.activeElement.matches('.skill-editor [name="name"]')`);
  await t.see(".skill-editor", "skills/weekly-report/SKILL.md");
  await t.key("Escape");
  await t.until(`document.activeElement.dataset.skill === "weekly-report"`);
  await t.act("new-skill");
  await t.until(`document.querySelector(".skill-editor")`);
  await t.key("Escape");
  await t.until(`document.activeElement.dataset.action === "new-skill"`);
  await press(t, '[data-skill="weekly-report"]');
  await press(t, ".skill-editor .is-danger");
  await t.click(".dialog-small .is-danger");
  await t.gone(".dialog-small");
  await t.until(`document.activeElement.dataset.action === "new-skill"`);
  await t.key("Escape");
  await t.gone("dialog[open]");
});

async function openSkillSettings(t) {
  await t.evaluate(`void Skydocked.openSettings("skills")`);
  await t.until(`document.querySelector(".skill-tiles")`);
}
async function searchSkills(t, text) {
  await t.click('[aria-label="Search skills"]');
  await t.type(text);
}
const isOn = (t, label) => t.evaluate(`document.querySelector(${js(`.switch[aria-label="${label}"]`)}).ariaChecked === "true"`);
const flip = (t, label) => press(t, `.switch[aria-label="${label}"]`);

check("provider skills are on in Settings, and a switch or the Bot menu changes who has them", async (t) => {
  await openSkillSettings(t);
  equal(await t.evaluate(`[...document.querySelectorAll(".skill-tiles b")].map((el) => el.innerText)`), ["Work", "Personal", "Other"], "the categories");
  await press(t, '[data-category="work"]');
  await t.until(`document.activeElement.innerText === "Work"`);
  await t.see(".access-bar", "All Bots");
  equal(await isOn(t, "Release notes"), true, "a skill that the user never touched");

  await press(t, ".access-bar .access-pill");
  await press(t, '.access-list [data-bot="quill"]');
  await t.key("Escape");
  await t.see(".access-bar", "Quill only");
  await flip(t, "Work skills");
  await t.until(`document.querySelector(".skill-rows .switch").disabled`);
  equal(await isOn(t, "Release notes"), false, "a skill in a category that is off");
  await flip(t, "Work skills");
  await t.see(".access-bar", "Quill only");
  equal(await isOn(t, "Release notes"), true, "a skill after its category is on again");

  await press(t, '[data-skill="release-notes"]');
  await t.see(".skill-row dl", "From Claude Code");
  await press(t, '[aria-label="Read Release notes"]');
  await t.see(".skill-editor", "SKILL.md");
  equal(await t.evaluate(`[...document.querySelectorAll(".skill-editor textarea")].map((el) => [el.readOnly, el.value.split("\\n").at(-1)])`),
    [[true, "Then do the work in small steps."], [true, "## Fixed"]], "the text of the skill");
  await t.key("Escape");
  await press(t, '[aria-label="Category: Work"]');
  await t.pick("Personal");
  await t.gone('[data-skill="release-notes"]');
  await press(t, ".settings-back");
  await t.until(`document.activeElement.dataset.category === "work"`);
  await press(t, '[data-category="personal"]');
  await t.see(".skill-rows", "Quill only");
});

check("the Skills page finds a new skill by itself, and its search opens a skill", async (t) => {
  await openSkillSettings(t);
  await t.see('[data-category="other"]', "4 skills");
  await searchSkills(t, "complaint");
  await t.see(".skill-rows", "Bug report");
  await press(t, '[data-skill="bug-report"]');
  await t.see(".skill-row dl", "From Grok");
});

check("the Skills page says when your own skill is used, and never offers a provider skill in Apps", async (t) => {
  await openSkillSettings(t);
  await searchSkills(t, "meeting-notes");
  await press(t, '[data-skill="meeting-notes"]');
  await t.see(".skill-row dl", "Bots get your own meeting-notes skill instead.");
  await t.key("Escape");
  await t.gone("dialog[open]");
  await openSkills(t);
  equal(await skillNames(t), ["meeting-notes", "weekly-report"], "skills in Apps");
  equal(await t.evaluate(`/waiting for your approval|release notes/i.test(document.querySelector(".dialog-apps").innerText)`), false, "a provider skill in Apps");
});

for (const width of [380, 1100]) check(`the Skills page fits a window of ${width}px`, async (t) => {
  await openSkillSettings(t);
  await press(t, '[data-category="work"]');
  await press(t, '[data-skill="slide-deck"]');
  await t.see(".skill-row dl", "Codex has a different version, which is not used.");
  equal(await t.evaluate(`[...document.querySelectorAll(".skills-page button")].every((button) => {
    const box = button.getBoundingClientRect();
    return box.width > 0 && box.left >= 0 && box.right <= innerWidth;
  })`), true, "every button inside the window");
}, { width, height: 700 });

check("a skill that loads late does not replace the new skill the user started", async (t) => {
  await openSkills(t);
  await t.evaluate(`document.querySelector('[data-skill="weekly-report"]').click(); document.querySelector('[data-action="new-skill"]').click()`);
  await t.until(`document.activeElement.matches('.skill-editor [name="name"]')`);
  await t.evaluate(`new Promise((resolve) => setTimeout(resolve, 300))`);
  equal(await t.evaluate(`document.querySelector('.skill-editor [name="name"]')?.value`), "", "the name in the new skill");
  await t.key("Escape");
  await t.until(`document.activeElement.dataset.action === "new-skill"`);
});

async function openPalette(t, text) {
  await t.key("k", { ctrl: true });
  await t.until(`document.activeElement.matches(".palette-field input")`);
  await t.type(text);
}

check("the palette finds a skill and shows it in Apps", async (t) => {
  await openPalette(t, "weekly rep");
  await t.see(".palette-row[aria-selected=true]", "Weekly report");
  await t.key("Enter");
  await t.until(`document.querySelector('.dialog-apps [data-category="Skills"][aria-pressed="true"]')`);
  await t.until(`document.activeElement.dataset.skill === "weekly-report"`);
});

check("the palette shows a provider skill in Settings, and an Obsidian skill on its own page", async (t) => {
  await openPalette(t, "slide deck");
  await t.see(".palette-row[aria-selected=true]", "Slide deck");
  await t.key("Enter");
  await t.see('.dialog-settings [aria-current="page"]', "Skills");
  equal(await t.evaluate(`[...document.querySelectorAll(".skill-rows [data-skill]")].map((el) => el.dataset.skill)`), ["slide-deck"], "the skill on the page");
  await t.key("Escape");
  await t.gone("dialog[open]");
  await t.act("open-apps");
  await press(t, '[aria-label="Connect Obsidian"]');
  await t.until(`document.querySelector('.apps-detail-page .switch[aria-label="knap"]')`);
  await t.key("Escape");
  await t.key("Escape");
  await t.gone("dialog[open]");
  await openPalette(t, "knap");
  await t.key("Enter");
  await t.see(".dialog-app-detail", "does not link a vault");
});

check("the palette finds a routine with its Bot and opens it", async (t) => {
  await openPalette(t, "friday wrap");
  await t.see(".palette-row[aria-selected=true]", "Friday wrap-up");
  await t.see(".palette-row[aria-selected=true]", "Pip · Paused");
  await t.key("Enter");
  await t.see('.dialog-wide[open] .settings-nav [aria-current="page"]', "Friday wrap-up");
  await t.until(`document.activeElement.matches('.settings-nav [aria-current="page"]')`);
});

check("skills that load late join the palette and leave the marked row alone", async (t) => {
  await openHeldSkills(t);
  await openPalette(t, "vault");
  const marked = `document.querySelector('.palette-row[aria-selected="true"]').innerText`;
  await t.see(".palette-row[aria-selected=true]", "Vault");
  const before = await t.evaluate(marked);
  const many = Array.from({ length: 40 }, (_, i) => ({ slug: `skill-${i}`, name: `Vault skill ${i}`, description: "Use it often." }));
  await answerSkills(t, "resolve", { skills: [...many, { slug: "keys", name: "Keys", description: "Use for vault skill 37." }], broken: [] });
  await t.until(`[...document.querySelectorAll(".palette-row")].filter((row) => row.innerText.includes("Vault skill")).length === 5`);
  equal(await t.evaluate(marked), before, "the marked row");
  await t.type(" skill 37");
  await t.see(".palette-list", "Skills · by description");
  await t.see(".palette-row[aria-selected=true]", "Vault skill 37");
  await t.key("Enter");
  await t.until(`document.activeElement.dataset.skill === "skill-37"`);
  await t.until(`(() => {
    const row = document.activeElement.closest(".setting-row").getBoundingClientRect();
    const pane = document.activeElement.closest(".scrolls").getBoundingClientRect();
    return row.top >= pane.top && row.bottom <= pane.bottom;
  })()`);
});

check("the model picker opens above the composer, takes the focus and closes with Escape", async (t) => {
  await openPicker(t);
  await t.until(`document.activeElement.matches(".picker-search input")`);
  await t.until(`document.querySelector(".picker-menu").getBoundingClientRect().bottom <= document.querySelector(".composer").getBoundingClientRect().top`);
  equal(await inPicker(t, "shelf"), ["favorites", "anthropic", "gemini", "openrouter", "ollama"], "the rail, without the providers that have no account");
  await t.key("Escape");
  await t.gone(".picker");
  await t.until(`document.activeElement.matches(".picker-trigger")`);
  await openPicker(t);
  await t.act("model-picker");
  await t.gone(".picker");
});

check("the picker searches the models of every provider", async (t) => {
  await openPicker(t);
  await t.type("6.2-SOL");
  await t.see(".picker-notice", "No matching models");
  await t.evaluate(`document.querySelector(".picker-search input").select()`);
  await t.type("HAIKU 5");
  await t.until(`document.querySelectorAll(".picker [data-model]").length === 1`);
  equal(await inPicker(t, "model"), ["claude-cli:claude-haiku-5-5"], "the match");
  await t.key("Enter");
  await seesChoice(t, "Haiku 5.5, Medium reasoning");
  await t.type(" nothing like it");
  await t.see(".picker-notice", "No matching models");
});

const saveSignedOutCodex = (t) => t.evaluate(`Skydocked.replaceProviders({ ...Skydocked.providers.overview, accounts: [
  ...Skydocked.providers.overview.accounts, { provider: "codex-cli", id: "work", label: "Work", isDefault: true, login: null, key: null },
] })`);

check("the provider rail filters the models and says why a provider has none", async (t) => {
  await openPicker(t);
  await saveSignedOutCodex(t);
  await press(t, '[data-shelf="openai"]');
  await t.until(`document.querySelectorAll('.picker [data-model^="codex-cli:"]').length === 3`);
  equal((await inPicker(t, "model")).length, 3, "models of the shelf");
  await t.see(".picker-notice", "Codex is signed out");
  await press(t, '[data-shelf="ollama"]');
  await t.until(`document.querySelector('.picker [data-model="ollama:qwen2.5:0.5b"]')`);
  await press(t, '[data-shelf="gemini"]');
  await t.see(".picker-notice", "Gemini did not accept the API key.");
  await t.see(".picker-notice", "Open provider settings");
  equal(await inPicker(t, "model"), [], "models of gemini");
  await press(t, '[data-action="manage-providers"]');
  await t.see(`${OPEN_DIALOG} h2`, "Providers");
});

check("favorite models have their own shelf and survive a reload", async (t) => {
  await openPicker(t);
  await star(t, "claude-cli:claude-sonnet-5-6");
  await star(t, "claude-cli:claude-opus-5-6");
  await t.key("Escape");
  await t.gone(".picker");
  await reload(t);
  await openPicker(t);
  await pressed(t, '[data-shelf="favorites"]');
  equal(await inPicker(t, "model"), ["claude-cli:claude-opus-5-6", "claude-cli:claude-sonnet-5-6"], "the favorites");
  await star(t, "claude-cli:claude-opus-5-6");
  await t.until(`document.querySelectorAll(".picker [data-model]").length === 1`);
  await star(t, "claude-cli:claude-sonnet-5-6");
  await t.see(".picker-notice", "Star a model to keep it here.");
  await t.key("Escape");
  await t.gone(".picker");
}, SAVED_THEME);

check("Ctrl 1 to 4 choose the first four listed models and leave the Bot alone", async (t) => {
  const bot = await t.evaluate("Skydocked.state.selected");
  await openPicker(t);
  const keys = await inPicker(t, "model");
  await t.click(".picker-reasoning header");
  for (const nth of [2, 3, 4]) {
    await t.key(String(nth), { ctrl: true });
    await pressed(t, model(keys[nth - 1]));
  }
  await t.key("5", { ctrl: true });
  await pressed(t, model(keys[3]));
  await t.key("1", { ctrl: true });
  await pressed(t, model(keys[0]));
  equal(await t.evaluate("Skydocked.state.selected"), bot, "the open Bot");
});

check("the reasoning pane offers only the levels of the chosen model", async (t) => {
  await openPicker(t);
  await press(t, model("claude-cli:claude-opus-5-6"));
  await press(t, effort("max"));
  await seesChoice(t, "Opus 5.6, Max reasoning");
  equal(await inPicker(t, "effort"), ["low", "medium", "high", "extra_high", "max"], "levels of Opus");
  await press(t, '[data-shelf="openrouter"]');
  await press(t, '.picker [data-model^="openrouter:"]');
  await t.until(`document.querySelectorAll(".picker [data-effort]").length === 3`);
  equal(await inPicker(t, "effort"), ["low", "medium", "high"], "levels of an OpenRouter model");
  await press(t, '[data-shelf="ollama"]');
  await press(t, model("ollama:qwen2.5:0.5b"));
  await t.see(".picker-reasoning", "qwen2.5:0.5b has no reasoning setting.");
  equal(await inPicker(t, "effort"), [], "levels of a model without any");
  equal((await savedPrefs(t)).model, { provider: "ollama", model: "qwen2.5:0.5b", name: "qwen2.5:0.5b" }, "the choice");
});

check("a chosen model survives reload until Use Bot defaults clears the override", async (t) => {
  await openPicker(t);
  await press(t, model("claude-cli:claude-sonnet-5-6"));
  await press(t, effort("extra_high"));
  await t.key("Escape");
  await reload(t);
  await seesChoice(t, "Sonnet 5.6, Extra High reasoning");
  equal((await savedPrefs(t)).model, { provider: "claude-cli", model: "claude-sonnet-5-6", name: "Sonnet 5.6", effort: "extra_high" }, "the saved choice");
  await openPicker(t);
  await press(t, model("anthropic:claude-opus-5-6"));
  await seesChoice(t, "Claude Opus 5.6, Medium reasoning");
  const configured = { provider: "anthropic", model: "claude-opus-5-6", name: "Claude Opus 5.6", effort: "medium" };
  equal((await savedPrefs(t)).model, configured, "the configured model picked explicitly");
  await t.key("Escape");
  await reload(t);
  equal((await savedPrefs(t)).model, configured, "the saved override");
  await openPicker(t);
  await t.act("use-bot-defaults");
  await t.gone('[data-action="use-bot-defaults"]');
  await reload(t);
  const prefs = await savedPrefs(t);
  equal(prefs.model, undefined, "the cleared override");
  equal(prefs.picksModel, true, "automatic selection after reload");
}, SAVED_THEME);

check("the model selector sits below the draft and before Dictate in all three looks", async (t) => {
  for (const look of ["a", "b", "c"]) {
    await t.open(`${page}?theme=dark&selector=${look}`);
    await t.until(`document.querySelector('.composer .picker-trigger[data-look="${look}"]')`);
    const [text, trigger, dictate] = await t.evaluate(`["textarea", ".picker-trigger", '[data-action="dictate"]'].map((each) => { const { top, bottom, left, right } = document.querySelector(".composer " + each).getBoundingClientRect(); return { top, bottom, left, right }; })`);
    equal(text.bottom <= trigger.top && trigger.right <= dictate.left && trigger.top < dictate.bottom && trigger.bottom > dictate.top, true, `the order in look ${look}`);
  }
  await t.open(`${page}?theme=dark`);
  await t.until(`document.querySelector('.composer .picker-trigger[data-look="c"]')`);
}, SAVED_THEME);

check("a model that is switched off leaves the picker, keeps running and stays off after a reload", async (t) => {
  const key = "claude-cli:claude-opus-5-6";
  await openPicker(t);
  await press(t, model(key));
  await star(t, key);
  await t.key("Escape");
  await openProviders(t);
  await openProvider(t, "claude-cli");
  await press(t, detail("claude-cli", " .provider-models"));
  await t.evaluate(`document.querySelector(${js(modelSwitch(key))}).focus()`);
  await t.key(" ");
  await t.until(`document.querySelector(${js(modelSwitch(key))}).ariaChecked === "false"`);
  await t.see(detail("claude-cli", " .provider-models"), "3 of 4 on");
  await reload(t);
  await openPicker(t);
  equal((await savedPrefs(t)).disabledModels, [key], "the saved models");
  await seesChoice(t, "Opus 5.6, Medium reasoning");
  equal((await inPicker(t, "effort")).length, 5, "levels of the model in use");
  equal(await inPicker(t, "model"), [], "the favorites");
  await t.type("opus 5.6");
  await t.until(`document.querySelectorAll(".picker [data-model]").length === 2`);
  equal(await inPicker(t, "model"), ["anthropic:claude-opus-5-6", "openrouter:anthropic/claude-opus-5.6"], "the matches");
}, SAVED_THEME);

check("arrows move through one pane of the picker and Tab stays inside", async (t) => {
  await openPicker(t);
  const focused = () => t.evaluate(`document.activeElement.dataset.model ?? document.activeElement.dataset.shelf ?? document.activeElement.tagName`);
  const keys = await inPicker(t, "model");
  await t.key("ArrowDown");
  equal(await focused(), keys[0], "the first row");
  await t.key("ArrowDown");
  equal(await focused(), keys[1], "the second row");
  await t.key("ArrowUp");
  await t.key("ArrowUp");
  equal(await focused(), "INPUT", "above the first row");
  await t.evaluate(`document.querySelector('[data-shelf="favorites"]').focus()`);
  await t.key("ArrowDown");
  await t.key("ArrowDown");
  equal(await focused(), "gemini", "the third stop of the rail");
  await t.evaluate(`document.querySelector('[data-shelf="favorites"]').focus()`);
  await t.key("Tab", { shift: true });
  await t.until(`document.activeElement.matches(".picker-reasoning button")`);
});

const OUTSIDE = `[...document.querySelectorAll(".picker-menu, .picker [data-pane], .picker-search, .picker-reasoning header")].filter((el) => { const b = el.getBoundingClientRect(); return b.left < 0 || b.right > innerWidth || b.top < 0; }).length`;

check("the picker fits a narrow window", async (t) => {
  await openPicker(t);
  equal(await t.evaluate(OUTSIDE), 0, "parts outside the window");
}, { width: 380, height: 420 });

check("the model picker stays over its trigger with both side panels closed", async (t) => {
  await t.click("#identity");
  await t.click("#sidebar-toggle");
  await t.until('document.querySelector("#app.is-compact:not(.has-details)")');
  await t.until('!document.querySelector("#app").getAnimations({ subtree: true }).some(a => a.transitionProperty === "width")');
  await openPicker(t);
  await t.until('Math.abs(document.querySelector(".picker-menu").getBoundingClientRect().left - document.querySelector(".picker-trigger").getBoundingClientRect().left) < 1');
  equal(await t.evaluate(OUTSIDE), 0, "parts outside the window");
  await t.key("Escape");
  await t.until('document.activeElement.matches(".picker-trigger")');
});

check("the details tabs and Library keep each Bot's search separate", async (t) => {
  await t.select_bot("sprocket");
  await t.see(".pending", "Waiting for your approval");
  await t.click("#tab-activity");
  await t.key("ArrowRight");
  await t.until('document.activeElement.id === "tab-library"');
  await t.click("#library-search");
  await t.type("tide");
  await t.click("#tab-browser");
  await t.key("ArrowLeft");
  await t.until('document.querySelector("#library-search")?.value === "tide"');
  await t.select_bot("quill");
  await t.until('document.querySelector("#library-search")?.value === ""');
  await t.select_bot("sprocket");
  await t.until('document.querySelector("#library-search")?.value === "tide"');
});

check("a Bot keeps the draft and reading position through a trip to another Bot", async (t) => {
  await t.select_bot("sprocket");
  await t.click("#identity");
  await t.click("#composer-input");
  await t.type("Check the tide table");
  await t.until('document.querySelector("#chat-scroll").scrollTop > 100');
  await t.evaluate('document.querySelector("#chat-scroll").scrollTop = 70');
  await t.wait(100);
  await t.click("#identity");
  await t.click("#tab-library");
  await t.select_bot("quill");
  await t.select_bot("sprocket");
  await t.click('#details [data-action="toggle-details"]');
  await t.wait(300);
  equal(await composer(t), "Check the tide table", "draft after returning");
  equal(await t.evaluate('document.querySelector("#chat-scroll").scrollTop'), 70, "reading position after returning");
}, { width: 1440, height: 800 });

check("phone details give the keyboard back to the Bot name", async (t) => {
  await t.click("#identity");
  await t.until('document.activeElement.id === "tab-activity" && document.querySelector("#chat").inert');
  await t.key("Escape");
  await t.until('document.activeElement.id === "identity" && document.querySelector("#details").inert');
}, { width: 390, height: 844 });

const logRows = (t) => t.evaluate(`[...document.querySelectorAll(".log-card .log-entry")].map((el) => [el.dataset.entry, el.querySelector("small").innerText])`);
const logStatus = (t) => t.evaluate(`document.querySelector('.log-summary [role="status"]').innerText`);
const kindChip = (kind) => `[data-action="activity-kind"][data-filter="${kind}"]`;
const outcomeChip = (outcome) => `[data-action="activity-outcome"][data-filter="${outcome}"]`;
const pressedChips = (t) => t.evaluate(`[...document.querySelectorAll('.log-filters [aria-pressed="true"]')].map((el) => el.dataset.filter)`);
const searchesLog = (t) => t.until(`document.activeElement.matches('[data-input="activity"]')`);

check("the Activity log filters by kind and by approval outcome", async (t) => {
  await t.select_bot("sprocket");
  await t.reveal('[data-action="toggle-activity"]');
  await t.act("toggle-activity");
  equal([await pressedChips(t), await logStatus(t), await has(t, outcomeChip("allowed"))], [["all"], "", false], "the log before a filter");
  for (const kind of ["tool", "run", "approval"]) {
    await t.click(kindChip(kind));
    await pressed(t, kindChip(kind));
    equal(await pressedChips(t), [kind], "the pressed chips");
    equal([...new Set((await logRows(t)).map(([entry]) => entry))], [kind], `the entries under ${kind}`);
  }
  for (const [outcome, label] of [["waiting", "Waiting for your approval"], ["denied", "Denied"]]) {
    await t.click(outcomeChip(outcome));
    await pressed(t, outcomeChip(outcome));
    equal([...new Set((await logRows(t)).map(String))], [`approval,${label}`], `approvals that are ${outcome}`);
  }
  await t.click(outcomeChip("allowed"));
  await t.see('.log-summary [role="status"]', "Nothing matches these filters");
  await t.click(outcomeChip("allowed"));
  equal(await pressedChips(t), ["approval"], "the chips after a second press of an outcome");
});

check("the Activity log is searched and cleared, and a found tool opens its steps", async (t) => {
  await t.select_bot("pip");
  await t.reveal('[data-action="toggle-activity"]');
  await t.act("toggle-activity");
  const all = await logRows(t);
  await t.click('[data-input="activity"]');
  await t.type("NOTES");
  await t.see('.log-summary [role="status"]', "Showing 2 entries");
  await t.type(" zzz");
  await t.see('.log-summary [role="status"]', "Nothing matches these filters");
  equal(await logRows(t), [], "entries for a search without a match");
  await t.act("activity-clear-search");
  await searchesLog(t);
  equal(await logRows(t), all, "entries after the search is cleared");

  await t.evaluate(`document.querySelector(${js(kindChip("all"))}).focus()`);
  await t.key("Tab");
  await t.key("Enter");
  await pressed(t, kindChip("approval"));
  await t.click(outcomeChip("allowed"));
  await t.see('.log-summary [role="status"]', "Showing 1 entry");
  await t.click('[data-input="activity"]');
  await t.type("notes");
  await t.see('.log-summary [role="status"]', "Nothing matches these filters");
  await t.act("activity-clear");
  await searchesLog(t);
  equal([await pressedChips(t), await logStatus(t), await logRows(t)], [["all"], "", all], "the log after Clear filters");

  await t.select_bot("quill");
  await t.reveal('[data-action="toggle-activity"]');
  await t.act("toggle-activity");
  await t.click('[data-input="activity"]');
  await t.type("3 reports");
  await t.see('.log-summary [role="status"]', "Showing 1 entry");
  await t.click(".log-card .log-entry");
  await t.see(".log .steps", "Opened Harbor Cell field study.pdf");
  await t.until(`document.activeElement.matches(".log-entry") && document.activeElement.ariaExpanded === "true"`);
});

check("the Activity log keeps the keyboard when the opened entry leaves the list", async (t) => {
  await openRoutine(t);
  await t.act("run-routine");
  await untilOutcome(t, "waiting_approval");
  await t.key("Escape");
  await t.reveal('[data-action="toggle-activity"]');
  await t.act("toggle-activity");
  await t.click(kindChip("approval"));
  await t.click(outcomeChip("waiting"));
  await t.see('.log-summary [role="status"]', "Showing 1 entry");
  await t.click(".log-card .log-entry");
  await t.until(`document.querySelector(".run")`);
  await t.key("Escape");
  await t.until(`document.activeElement.matches(".log-entry")`);
  await t.click(".log-card .log-entry");
  await t.click(`${OPEN_DIALOG} [data-action="approval-allow"]`);
  await untilOutcome(t, "completed");
  await t.key("Escape");
  await searchesLog(t);
  equal(await logStatus(t), "Nothing matches these filters", "the log after the approval");
});

check("the Activity log of a Bot that did nothing says so and has no filters", async (t) => {
  await t.select_bot("juno");
  await t.reveal('[data-action="toggle-activity"]');
  await t.act("toggle-activity");
  await t.see(".log-none", "No activity yet");
  equal([await has(t, '[data-input="activity"]'), await has(t, ".log-filters")], [false, false], "a search field and filters");
});

/** Answers the page like the Rust side of the desktop app, and keeps the messages it was asked to send. */
function standInShell() {
  const callbacks = new Map();
  const model = (id, name) => ({ id, name, efforts: ["low", "medium", "high"], defaultEffort: null });
  const answers = {
    chat_reminders: () => ({ items: [] }),
    claim_reminders: () => ({ bots: [] }),
    home_status: () => ({ kind: "local" }),
    load_documents: () => ({}),
    provider_overview: () => ({
      configured: { provider: "fake", model: null, effort: null },
      cli: [{ provider: "claude-cli", name: "Claude Code", path: "/bin/claude", version: "2.1.0", problem: null, signedIn: true, login: null, methods: ["browser"], install: { command: "install claude", run: null }, models: [model("opus", "Opus"), model("sonnet", "Sonnet")] }],
    }),
    desktop_status: () => ({ agentd: { state: "connected", url: "http://127.0.0.1" }, shortcut: { state: "off" }, trayShown: false, notifications: null, hyprland: null, openAtLogin: false }),
    follow: ({ updates }) => callbacks.get(updates.id)({ index: 0, message: { kind: "opening", lastSeq: 0 } }),
    send_message: (message) => globalThis.sent.push(message),
    list_dictionary: () => [],
    list_pulled_skills: () => ({ skills: [], broken: [] }),
    act_on_skill_packs: () => ({ catalogs: [], downloads: [], problems: [] }),
    "plugin:event|listen": ({ event, handler }) => void globalThis.shellEvents.set(event, callbacks.get(handler)),
  };
  globalThis.shellCallbacks = callbacks;
  globalThis.sent = [];
  globalThis.isTauri = true;
  globalThis.shellEvents = new Map();
  globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  globalThis.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" } },
    transformCallback: (run) => callbacks.set(callbacks.size + 1, run).size,
    unregisterCallback: () => {},
    invoke: async (command, args) => answers[command]?.(args) ?? null,
  };
}

/** Runs after standInShell. Keeps the attachments it was asked to save. */
function keepSaved() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  globalThis.saved = [];
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args, options) => {
    if (command !== "save_attachment") return invoke(command, args, options);
    const name = decodeURIComponent(options.headers["x-attachment-name"]);
    globalThis.saved.push({ name, data: args.toBase64() });
    return `attachments/0a1b2c3d/${name}`;
  };
}

/** Runs after standInShell. Each list of skills waits until the check answers it. */
function heldSkills() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  globalThis.skillLists = [];
  globalThis.__TAURI_INTERNALS__.invoke = (command, args) =>
    command === "list_skills" ? new Promise((resolve, reject) => globalThis.skillLists.push({ resolve, reject })) : invoke(command, args);
}
async function openDesktop(t, ...parts) {
  await beforeLoad(t, [standInShell, ...parts].map((part) => `(${part})();`).join(" "));
  await t.open(installed);
  await t.see(".dialog-onboarding[open]", "Welcome to Skydocked");
  await t.key("Escape");
  await t.gone("dialog[open]");
}
/** Saves the sample world as a Skydocked from before the Chief of Staff did. */
async function useSkydocked(t) {
  await t.evaluate(`Skydocked.data.bots = Skydocked.data.bots.map(bot => bot.id === "pip" ? { ...bot, unread: true } : bot)`);
  await t.until(`JSON.parse(localStorage.getItem("skydocked"))?.value.world?.bots`);
}
function usedSkydocked() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => (command === "load_documents" ? { skydocked: localStorage.getItem("skydocked") } : invoke(command, args));
}
async function openUsedDesktop(t, ...parts) {
  await useSkydocked(t);
  await beforeLoad(t, [standInShell, usedSkydocked, ...parts].map((part) => `(${part})();`).join(" "));
  await t.open(installed);
  await t.until(`document.querySelector('#sidebar [data-bot="pip"]')`);
}

/** Runs after usedSkydocked. The Bots have no messages and no files on this computer. */
function withoutHistory() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => {
    const answer = await invoke(command, args);
    if (command !== "load_documents") return answer;
    const saved = JSON.parse(answer.skydocked);
    Object.assign(saved.value.world, { conversations: {}, library: {} });
    return { skydocked: JSON.stringify(saved) };
  };
}
const openHeldSkills = (t) => openDesktop(t, heldSkills);
/** Runs after standInShell. The user has a server of their own, and the agentd that answers is too old to install a CLI. */
function ownServer() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  const model = { id: "mine-7b", name: "mine-7b", efforts: [], defaultEffort: null };
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => {
    const answer = await invoke(command, args);
    if (command !== "provider_overview") return answer;
    const cli = { ...answer.cli[0], provider: "grok-cli", name: "Grok", path: null, signedIn: null, models: [], methods: [], install: null };
    return { ...answer, cli: [cli], api: [{ provider: "openai-compatible", key: null, problem: null, models: [model], modelsProblem: null }] };
  };
}
check("a server of the user's own has model switches, and an agentd that cannot install offers no install", async (t) => {
  await openDesktop(t, ownServer);
  await t.key(",", { ctrl: true });
  await press(t, '[data-page="providers"]');
  await press(t, row("openai-compatible", " .provider-models"));
  await t.click(modelSwitch("openai-compatible:mine-7b"));
  await t.see(row("openai-compatible", " .provider-models"), "0 of 1 on");
  await t.see(row("grok-cli"), "Not installed");
  equal(await has(t, row("grok-cli", " .pill")), false, "an install button");
});

async function answerSkills(t, how, value) {
  await t.until("skillLists.length > 0");
  await t.evaluate(`skillLists.splice(0).forEach((list) => list.${how}(${js(value)}))`);
}
const NO_ANSWER = { message: "agentd did not answer" };
const BROKEN = { folder: "Bad Name", problem: "the folder has no SKILL.md" };

check("Apps says when skills load, cannot be read or are missing", async (t) => {
  await openHeldSkills(t);
  await t.key("M", { ctrl: true, shift: true });
  await press(t, '[data-action="app-categories"]');
  await t.pick("Skills");
  await t.see('.skills [role="status"]', "Loading skills");
  await answerSkills(t, "reject", NO_ANSWER);
  await t.see('.skills [role="alert"]', "agentd did not answer");
  equal(await has(t, ".skills .empty"), false, "the empty state after an error");
  await t.act("retry-skills");
  await answerSkills(t, "resolve", { skills: [], broken: [BROKEN] });
  await t.see(".skills .empty", "No skills yet");
  await t.see(".skills .setting-row", BROKEN.problem);
  equal(await has(t, ".skills [role=alert]"), false, "the error after a retry");
  await t.until(`document.activeElement.matches(".skills")`);
});

check("the skill picker says when skills load, cannot be read or are missing", async (t) => {
  await openHeldSkills(t);
  await openSkillPicker(t);
  await t.see('.skill-picker [role="status"]', "Loading skills");
  await answerSkills(t, "reject", NO_ANSWER);
  await t.see('.skill-picker [role="alert"]', "agentd did not answer");
  await t.act("retry-skills");
  await t.until(`document.activeElement.matches(".skill-picker input")`);
  await answerSkills(t, "resolve", { skills: [], broken: [] });
  await t.see('.skill-picker [role="status"]', "There are no skills yet.");
  await t.key("Escape");
  await openSkillPicker(t);
  await answerSkills(t, "resolve", { skills: [], broken: [BROKEN] });
  await t.see('.skill-picker [role="status"]', "None of your skills can be used.");
  await t.key("Escape");
  await openSkillPicker(t);
  const many = Array.from({ length: 40 }, (_, i) => ({ slug: `skill-${i}`, name: `Skill ${i}`, description: "Use it often. ".repeat(40) }));
  await answerSkills(t, "resolve", { skills: many, broken: [] });
  await t.until(`document.querySelectorAll(".skill-picker [data-skill]").length === 40`);
  equal(await skillPickerFits(t), true, "a long list above the composer");
  await t.key("ArrowUp");
  await isMarked(t, "skill-39");
  equal(await t.evaluate(`(() => {
    const row = document.querySelector('[data-skill="skill-39"]').getBoundingClientRect();
    return row.bottom <= document.querySelector(".skill-options").getBoundingClientRect().bottom;
  })()`), true, "the marked row in view");
});

function standInSearch() {
  const { invoke, transformCallback } = globalThis.__TAURI_INTERNALS__;
  const callbacks = new Map();
  const at = "2026-07-01T09:00:00.000Z";
  const events = Array.from({ length: 60 }, (_, i) => {
    const seq = i + 1;
    return { seq, at, kind: "assistant_message", content: [{ type: "text", text: seq === 7 ? "The **harbor** opens at six" : `Message ${seq}\n\nabout harbors` }] };
  });
  globalThis.finder = { asked: [], down: false, seqs: [7] };
  globalThis.__TAURI_INTERNALS__.transformCallback = (run) => {
    const id = transformCallback(run);
    callbacks.set(id, run);
    return id;
  };
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (command === "search_messages") {
      finder.asked.push(args);
      if (finder.pending) await finder.pending;
      if (finder.down) throw { message: "agentd did not answer" };
      const hits = finder.seqs.map((seq) => ({ botId: "juno", seq, snippet: ["The **", "harbor", "** opens at six"] }));
      return { hits, total: hits.length };
    }
    if (command !== "follow" || args.botId !== "juno") return invoke(command, args);
    const tell = callbacks.get(args.updates.id);
    tell({ index: 0, message: { kind: "opening", lastSeq: 60 } });
    finder.arrive = (replace = {}) => {
      const history = events.map(event => replace[event.seq] ? { seq: event.seq, at, ...replace[event.seq] } : event);
      tell({ index: 1, message: { kind: "events", events: history } });
    };
    finder.write = (seq, text) => tell({ index: 2, message: { kind: "events", events: [{ ...events[0], seq, content: [{ type: "text", text }] }] } });
    finder.start = (turn) => tell({ index: 2, message: { kind: "events", events: [{ at, seq: 61, ...turn }] } });
  };
}
check("request clarification offers lettered choices and preserves the draft", async (t) => {
  await openUsedDesktop(t, withoutHistory, standInSearch);
  await t.click('#sidebar [data-bot="juno"]');
  await t.until(junoIsOpen);
  const prompt = "Which request should I continue?";
  const labels = ["Put this in terms of a non-drummer", "How good is Danny Carey at drums", "Join this meeting on meet.google.com"];
  const event = { kind: "chat_pending", turnId: "ask", text: "all of it", notice: prompt, clarify: { prompt, labels } };
  await t.evaluate(`finder.arrive({60: ${js(event)}})`);
  await t.see(".clarification", prompt);
  await t.until('document.querySelector("#composer-input").placeholder === "Type your answer, or talk about something else"');
  await t.resize(390, 800);
  await t.until('[...document.querySelectorAll(".clarification .option-label")].every(el => el.scrollWidth <= el.clientWidth)');
  equal(await t.evaluate(`[...document.querySelectorAll(".clarification .option")].map(el => el.textContent)`),
    labels.map((label, i) => "ABC"[i] + label), "request options");
  await t.click("#composer-input");
  await t.type("Later");
  await t.click(".clarification button:nth-child(2)");
  await t.until("sent.length === 1");
  equal(await t.evaluate("sent[0].text"), "2", "selected request");
  equal(await composer(t), "Later", "unsent draft");
  await t.evaluate('finder.start({kind: "turn_started", turnId: "answer", text: "2"})');
  await t.gone(".clarification button:enabled");
});

const messageRows = `[...document.querySelectorAll(".palette-row")].filter((row) => row.innerText.includes("arbor")).map((row) => row.innerText)`;
const FOUND_ROW = ["The harbor opens at six\nJuno"];
const junoIsOpen = `document.querySelector('#sidebar [data-bot="juno"]').getAttribute("aria-current") === "true"`;
const jumpedRowInView = (target) => `(() => {
  const box = document.querySelector('${target}[data-jumped]')?.getBoundingClientRect();
  return Boolean(box) && box.top > 0 && box.bottom < innerHeight;
})()`;
const jumpedInView = (id = "t7") => jumpedRowInView(`.msg[data-id="${id}"]`);

check("the desktop palette shows what agentd found and opens the conversation at that message", async (t) => {
  await openUsedDesktop(t, withoutHistory, standInSearch);
  await openPalette(t, "harbor");
  await t.until(`${js(FOUND_ROW)}.join() === ${messageRows}.join()`);
  equal(await t.evaluate("finder.asked.at(-1).query"), "harbor", "the query");
  await t.key("Enter");
  await t.until(junoIsOpen);
  equal(await has(t, '.msg[data-id="t7"]'), false, "the message before its conversation arrives");
  await t.evaluate("finder.arrive()");
  await t.until(jumpedInView());
  await t.click('#sidebar [data-bot="pip"]');
  await t.gone('.msg[data-id="t7"]');
  await openPalette(t, "harbor");
  await t.until(`${js(FOUND_ROW)}.join() === ${messageRows}.join()`);
  await t.key("Enter");
  await t.until(jumpedInView());
});

const harborTurn = { kind: "turn_started", turnId: "port", text: "The harbor opens at six" };
const harborQuestion = { id: "where", prompt: "Where?", options: [{ id: "port", label: "The harbor opens at six" }, { id: "bay", label: "Bay" }] };
for (const [name, id, events] of [
  ["queued request", "t6", { 6: { ...harborTurn, kind: "chat_pending" }, 7: harborTurn }],
  ["answered card", "pick:q1", {
    6: { kind: "tool_call", callId: "pick", tool: "ask_question", access: "safe", input: { questions: [harborQuestion] } },
    7: { ...harborTurn, card: { callId: "pick", state: "answered", answers: [{ questionId: "where", optionIds: ["port"] }] } },
  }],
  ["dismissed card", "pick:q1", {
    6: { kind: "tool_call", callId: "pick", tool: "ask_question", access: "safe", input: { questions: [{ ...harborQuestion, prompt: harborTurn.text }] } },
    7: { ...harborTurn, card: { callId: "pick", state: "dismissed" } },
  }],
  ["worker completion", "ev7", { 7: { ...harborTurn, from: { kind: "subagent", id: "w1", title: harborTurn.text, status: "completed" } } }],
]) {
  check(`the desktop palette jumps to the original ${name} when history arrives`, async (t) => {
    await openUsedDesktop(t, withoutHistory, standInSearch);
    await openPalette(t, "harbor");
    await t.until(`${js(FOUND_ROW)}.join() === ${messageRows}.join()`);
    await t.key("Enter");
    await t.until(junoIsOpen);
    await t.evaluate(`finder.arrive(${js(events)})`);
    const target = `[data-key="${id}"]`;
    await t.until(`document.querySelector('${target}')?.textContent.includes(${js(harborTurn.text)})`);
    await t.until(jumpedRowInView(target));
    await shoot(t, name);
  });
}

check("a message that agentd finds before the window has it is opened when it arrives", async (t) => {
  await openUsedDesktop(t, withoutHistory, standInSearch);
  await t.evaluate("finder.arrive(); finder.seqs = [61]");
  await openPalette(t, "harbor");
  await t.until(`${js(FOUND_ROW)}.join() === ${messageRows}.join()`);
  await t.key("Enter");
  await t.until(junoIsOpen);
  await t.see(".chat", "Message 60");
  await t.evaluate(`finder.write(61, "The **harbor** opens at six")`);
  await t.until(jumpedInView("t61"));
});

check("the desktop palette marks the best message when agentd answers", async (t) => {
  await openUsedDesktop(t, withoutHistory, standInSearch);
  await t.evaluate("finder.arrive(); finder.seqs = [7, 1]");
  await openPalette(t, "harbor");
  await t.until(`${messageRows}.length === 2`);
  equal(await t.evaluate(`document.querySelector('.palette-row[aria-selected="true"]').dataset.index`), "0", "the marked row");
  await t.key("ArrowDown");
  equal(await t.evaluate(`document.querySelector('.palette-row[aria-selected="true"]').dataset.index`), "1", "the marked row after an arrow key");
});

check("the desktop palette keeps an arrow selection when agentd reorders messages", async (t) => {
  await openUsedDesktop(t, withoutHistory, standInSearch);
  await t.evaluate(`finder.arrive(); finder.seqs = [2, 7];
    void (finder.pending = new Promise((resolve) => { finder.release = resolve; }))`);
  await openPalette(t, "harbor");
  await t.until(`${messageRows}.length === 20`);
  await t.key("ArrowDown");
  await t.see(".palette-row[aria-selected=true]", "Message 2");
  await t.until("finder.asked.length > 0");
  await t.evaluate("finder.release()");
  await t.until(`${messageRows}.length === 2`);
  equal(await t.evaluate(`document.querySelector(".palette-field input").getAttribute("aria-activedescendant")`), "palette-0", "reordered selection");
  await t.key("Enter");
  await t.until(jumpedInView("t2"));
});

check("the desktop palette keeps a queued request selected when agentd answers", async (t) => {
  await openUsedDesktop(t, withoutHistory, standInSearch);
  await t.evaluate(`finder.arrive(${js({ 2: { ...harborTurn, kind: "chat_pending" }, 3: harborTurn })});
    finder.seqs = [7, 3];
    void (finder.pending = new Promise((resolve) => { finder.release = resolve; }))`);
  await openPalette(t, "harbor");
  await t.until(`${messageRows}.length === 20`);
  await t.key("ArrowDown");
  await t.see(".palette-row[aria-selected=true]", harborTurn.text);
  await t.until("finder.asked.length > 0");
  await t.evaluate("finder.release()");
  await t.until(`${messageRows}.length === 2`);
  await t.key("Enter");
  await t.gone("dialog[open]");
  await t.until("document.querySelector('[data-jumped]')");
  await shoot(t, "keyboard");
  equal(await t.evaluate("document.querySelector('[data-jumped]').dataset.id"), "t2", "the selected message");
});

check("the desktop palette keeps a daemon result selected when history reveals its queued row", async (t) => {
  await openUsedDesktop(t, withoutHistory, standInSearch);
  await t.click('#sidebar [data-bot="juno"]');
  await t.until(junoIsOpen);
  await t.evaluate("finder.seqs = [1, 7]");
  await openPalette(t, "harbor");
  await t.until(`${messageRows}.length === 2`);
  await t.key("ArrowDown");
  await t.until(`document.querySelector('.palette-row[aria-selected="true"]').dataset.index === "1"`);
  await t.evaluate(`finder.arrive(${js({ 6: { ...harborTurn, kind: "chat_pending" }, 7: harborTurn })})`);
  await t.see(".chat", "Message 60");
  await t.key("Enter");
  await t.until("document.querySelector('[data-jumped]')");
  await shoot(t, "history");
  equal(await t.evaluate("document.querySelector('[data-jumped]').dataset.id"), "t6", "the selected queued message");
});

check("the desktop palette keeps a queued request selected as it starts", async (t) => {
  await openUsedDesktop(t, withoutHistory, standInSearch);
  await t.evaluate(`finder.arrive(${js({ 2: { ...harborTurn, kind: "chat_pending" } })}); finder.down = true`);
  await openPalette(t, "harbor");
  await t.until(`${messageRows}.length === 20`);
  await t.key("ArrowDown");
  await t.see(".palette-row[aria-selected=true]", harborTurn.text);
  await t.evaluate(`finder.start(${js(harborTurn)})`);
  await t.key("Enter");
  await t.until("document.querySelector('[data-jumped]')");
  equal(await t.evaluate("document.querySelector('[data-jumped]').dataset.id"), "t2", "the selected message");
});

check("the desktop palette refreshes local results as messages arrive with the same query", async (t) => {
  await openUsedDesktop(t, withoutHistory, standInSearch);
  await t.evaluate("finder.arrive(); finder.down = true");
  await openPalette(t, "quayside");
  await t.until("finder.asked.length > 0");
  await t.see(".palette-list", "No results");
  await t.evaluate('finder.write(61, "Meet at the quayside")');
  await t.see(".palette-row[aria-selected=true]", "Meet at the quayside");
  await t.key("Enter");
  await t.until(jumpedInView("t61"));
});

check("the conversation opened from a search result is open after a reload", async (t) => {
  await openPalette(t, "night train to the coast");
  await t.key("Enter");
  await t.gone("dialog[open]");
  await t.until(junoIsOpen);
  await reload(t);
  await t.until(junoIsOpen);
});

check("the desktop palette searches the loaded conversations while agentd does not answer", async (t) => {
  await openUsedDesktop(t, withoutHistory, standInSearch);
  await t.evaluate("finder.arrive(); finder.down = true");
  await openPalette(t, "arbor");
  await t.until("finder.asked.length > 0");
  await t.see(".palette-list", "Messages · first 20 of 60");
  await t.until(`${messageRows}.length === 20`);
});

check("the desktop palette drops an old answer when agentd stops answering", async (t) => {
  await openUsedDesktop(t, withoutHistory, standInSearch);
  await t.evaluate("finder.arrive()");
  await openPalette(t, "harbor");
  await t.until(`${js(FOUND_ROW)}.join() === ${messageRows}.join()`);
  await t.evaluate("finder.down = true; finder.asked.length = 0");
  await t.type("s");
  await t.key("Backspace");
  equal(await t.evaluate(`${messageRows}.length`), 20, "messages before agentd is asked again");
  await t.until("finder.asked.length > 0");
  await t.see(".palette-list", "Messages · first 20 of 60");
});

const slashMarks = (t, slug) => t.until(`(() => {
  const marked = document.querySelectorAll('.slash-menu [role="listbox"] [aria-selected="true"]');
  const field = document.activeElement;
  return marked.length === 1 && marked[0].dataset.skill === ${js(slug)} && field.id === "composer-input" && field.getAttribute("aria-activedescendant") === marked[0].id;
})()`);
const slashShows = (t, slug) => t.until(`(() => {
  const list = document.querySelector(".slash-menu .skill-options")?.getBoundingClientRect();
  const row = document.querySelector('.slash-menu [data-skill="${slug}"]')?.getBoundingClientRect();
  return row && list.top >= 0 && row.top >= list.top - 1 && row.bottom <= list.bottom + 1;
})()`);
const sentTexts = (t) => t.evaluate(`[...document.querySelectorAll(".msg.from-user")].map((el) => el.innerText.trim())`);
const frameOf = (t, menu) => t.evaluate(`(({ backgroundColor, border, boxShadow }) => ({ backgroundColor, border, boxShadow }))(getComputedStyle(document.querySelector("${menu}")))`);
async function retypeWithSlash(t, text) {
  await t.click("#composer-input");
  await t.evaluate(`document.activeElement.select()`);
  await t.key("Backspace");
  await t.type(text);
  await t.until(`document.querySelector(".slash-menu")`);
}

check("a slash opens the skills, filters them and Enter picks without sending", async (t) => {
  const before = await sentTexts(t);
  await retypeWithSlash(t, "/");
  await slashMarks(t, "code-review");
  equal(await optionNames(t, ".slash-menu"), SKILLS, "every skill");
  const frame = await frameOf(t, ".slash-menu");
  await t.key("ArrowUp");
  await slashMarks(t, "weekly-report");
  await t.key("ArrowDown");
  await slashMarks(t, "code-review");
  await t.key("ArrowDown");
  await slashMarks(t, "lesson-plan");
  await t.type("meet");
  await slashMarks(t, "meeting-notes");
  equal(await optionNames(t, ".slash-menu"), ["meeting-notes"], "skills for meet");
  await t.key("Enter");
  await t.gone(".slash-menu");
  await t.call("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r", autoRepeat: true });
  await t.key("Shift");
  const picked = await composer(t);
  equal(await sentTexts(t), before, "the messages after a pick");
  await retypeWithSlash(t, "/");
  await t.key("Backspace");
  await t.gone(".slash-menu");
  equal(await composer(t), "", "the message before the skill picker opens");
  await openSkillPicker(t);
  equal(frame, await frameOf(t, ".skill-menu"), "the frame of the list and of the skill picker");
  await t.click('.skill-picker [data-skill="meeting-notes"]');
  await writes(t);
  equal(picked, await composer(t), "the message from the slash and from the skill picker");
  await t.type("what shipped?");
  await t.key("Enter");
  await t.until(`document.getElementById("composer-input").value === ""`);
  equal((await sentTexts(t)).length, before.length + 1, "the messages after Enter with the list closed");
});

check("Tab and the mouse pick a skill after a slash, and the rest of the message stays", async (t) => {
  await retypeWithSlash(t, "what shipped? /week");
  await slashMarks(t, "weekly-report");
  await t.key("Tab");
  await writes(t);
  equal(await composer(t), "Use the weekly-report skill: what shipped? ", "the message after Tab");
  await t.type("/");
  await slashMarks(t, "code-review");
  await t.click('.slash-menu [data-skill="meeting-notes"]');
  await t.gone(".slash-menu");
  await writes(t);
  equal(await composer(t), "Use the meeting-notes skill: what shipped? ", "the message after a click");
  await retypeWithSlash(t, "/wekly");
  for (let i = 0; i < 3; i++) await t.key("ArrowLeft");
  await t.type("e");
  await slashMarks(t, "weekly-report");
  await t.key("Enter");
  await writes(t);
  equal(await composer(t), "Use the weekly-report skill: ", "the message after a pick inside the command");
});

check("the skills after a slash close when another Bot opens, and stay closed on the way back", async (t) => {
  await retypeWithSlash(t, "/me");
  await t.key("ArrowDown", { alt: true });
  await t.gone(".slash-menu");
  await t.key("ArrowUp", { alt: true });
  await t.until(`document.getElementById("composer-input").value === "/me"`);
  equal(await has(t, ".slash-menu"), false, "the list on the way back");
  await t.key("ArrowDown", { alt: true });
  await t.until(`document.getElementById("composer-input").value !== "/me"`);
  await retypeWithSlash(t, "/me");
  await t.key("ArrowUp", { alt: true });
  await t.gone(".slash-menu");
  equal(await composer(t), "/me", "the same message for the other Bot");
});

check("Escape closes the skills after a slash and keeps the text, and a path does not open them", async (t) => {
  const before = await sentTexts(t);
  await retypeWithSlash(t, "/me");
  await t.key("Escape");
  await t.gone(".slash-menu");
  await writes(t);
  equal(await composer(t), "/me", "the message after Escape");
  await t.type("et");
  equal([await composer(t), await has(t, ".slash-menu")], ["/meet", false], "the message and the list after more letters");
  await t.key("Enter");
  await t.until(`document.getElementById("composer-input").value === ""`);
  equal((await sentTexts(t)).length, before.length + 1, "the messages after Enter");
  await retypeWithSlash(t, "/etc");
  await t.type("/hosts and/or");
  await t.gone(".slash-menu");
  await retypeWithSlash(t, "/");
  await t.click(".chat-head .identity");
  await t.gone(".slash-menu");
});

check("the skills after a slash say when they load, cannot be read or are missing", async (t) => {
  await openUsedDesktop(t, heldSkills);
  await retypeWithSlash(t, "/");
  await t.see('.slash-menu [role="status"]', "Loading skills");
  await t.key("Enter");
  equal([await composer(t), await t.evaluate("sent.length")], ["/", 0], "the message while skills load");
  await answerSkills(t, "reject", NO_ANSWER);
  await t.see('.slash-menu [role="alert"]', "agentd did not answer");
  await t.key("Tab");
  await t.until(`document.activeElement.matches('.slash-menu [data-action="retry-skills"]')`);
  await t.key("Enter");
  await t.until(`document.activeElement.id === "composer-input"`);
  await t.see('.slash-menu [role="status"]', "Loading skills");
  equal(await has(t, '.slash-menu [role="alert"]'), false, "the old error while skills load again");
  await answerSkills(t, "resolve", { skills: [], broken: [] });
  await t.see('.slash-menu [role="status"]', "There are no skills yet.");
  await t.key("Escape");
  await retypeWithSlash(t, "/");
  await answerSkills(t, "resolve", { skills: [], broken: [BROKEN] });
  await t.see('.slash-menu [role="status"]', "None of your skills can be used.");
  await t.key("Escape");
  await retypeWithSlash(t, "/invoices");
  await answerSkills(t, "resolve", { skills: [{ slug: "trip", name: "Trip", description: "Use for travel." }], broken: [] });
  await t.see('.slash-menu [role="status"]', "No skills match \u201cinvoices\u201d.");
  equal(await t.evaluate(`document.getElementById("composer-input").hasAttribute("aria-controls")`), false, "a list to control");
  await t.key("Enter");
  await t.until("sent.length === 1");
  equal(await t.evaluate("sent[0].text"), "/invoices", "the message sent when nothing matches");
  await retypeWithSlash(t, "/trip");
  await answerSkills(t, "reject", NO_ANSWER);
  await t.see('.slash-menu [role="alert"]', "agentd did not answer");
  await slashMarks(t, "trip");
  equal(await has(t, '[data-action="retry-skills"]'), false, "a button that Tab cannot reach");
});

const LONG_SKILLS = Array.from({ length: 40 }, (_, i) => ({ slug: `skill-${i}`, name: `Skill ${i}`, description: "Use it often. ".repeat(40) }));

check("the skills after a slash fit a narrow window", async (t) => {
  await openHeldSkills(t);
  await retypeWithSlash(t, "/");
  await answerSkills(t, "resolve", { skills: LONG_SKILLS, broken: [] });
  await slashMarks(t, "skill-0");
  equal(await skillPickerFits(t, ".slash-menu"), true, "the list above the composer");
  await t.key("ArrowUp");
  await slashMarks(t, "skill-39");
  await slashShows(t, "skill-39");
}, { width: 380, height: 420 });

check("the skills after a slash fit the Quick Chat windows with a message box, also with a long message", async (t) => {
  await beforeLoad(t, `(${standInShell})(); (${heldSkills})();`);
  for (const [layout, width, height] of [["panel", 400, 680], ["card", 380, 460], ["strip", 920, 220]]) {
    await t.call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await t.open(`${page}?theme=dark&quick=${layout}`);
    await t.until(`document.querySelector(".quick.is-${layout}")`);
    await retypeWithSlash(t, "/");
    await answerSkills(t, "resolve", { skills: LONG_SKILLS, broken: [] });
    await slashMarks(t, "skill-0");
    equal(await skillPickerFits(t, ".slash-menu"), true, `the list above the composer in ${layout}`);
    await retypeWithSlash(t, "a line\n".repeat(9) + "/");
    await slashShows(t, "skill-0");
    await t.key("ArrowUp");
    await slashMarks(t, "skill-39");
    await slashShows(t, "skill-39");
    await retypeWithSlash(t, "/39");
    await t.key("Enter");
    await t.gone(".slash-menu");
    await t.type("go");
    await t.key("Enter");
    await t.until("sent.length === 1");
    equal(await t.evaluate("sent[0].text"), "Use the skill-39 skill: go", `the message sent from ${layout}`);
  }
});

function agentdSwitch() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  let changed;
  let agentd = { state: "connected", url: "http://127.0.0.1" };
  globalThis.setAgentd = (next) => {
    agentd = next;
    shellCallbacks.get(changed)({ event: "desktop-changed", id: 1, payload: null });
  };
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (command === "plugin:event|listen" && args.event === "desktop-changed") changed = args.handler;
    const answer = await invoke(command, args);
    return command === "desktop_status" ? { ...answer, agentd } : answer;
  };
}

function streamingChat() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (command !== "follow" || args.botId !== "pip") return invoke(command, args);
    const send = shellCallbacks.get(args.updates.id);
    let index = 0;
    const push = message => send({ index: index++, message });
    const append = events => push({ kind: "events", events: events.map(event => ({ at: "2026-11-01T09:00:00.000Z", turnId: "one", ...event })) });
    push({ kind: "opening", lastSeq: 0 });
    append([{ seq: 1, kind: "turn_started", text: "Greet me" }]);
    const draft = { seq: 1, kind: "assistant_draft", text: `Hello${" world".repeat(50)}` };
    append([draft]);
    globalThis.finishChat = () => append([draft, { seq: 2, kind: "assistant_message", content: [{ type: "text", text: `Hello${" world".repeat(50)}, and goodbye` }] },
      { seq: 3, kind: "turn_ended", status: "completed" }]);
  };
}

check("a long paused reply shows its first words and settles into one message", async (t) => {
  await openUsedDesktop(t, withoutHistory, streamingChat);
  await t.click('#sidebar [data-bot="pip"]');
  await t.see("#messages", "Hello");
  await t.evaluate("finishChat()");
  await t.see("#messages", "and goodbye");
  equal(await t.evaluate('document.querySelector("#messages").innerText.match(/Hello/g)'), ["Hello"], "one reply");
});

function teammateChat() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (command !== "follow" || args.botId !== "pip") return invoke(command, args);
    const send = shellCallbacks.get(args.updates.id);
    let seq = 0;
    let index = 0;
    const say = (text) => ({ kind: "assistant_message", content: [{ type: "text", text }] });
    const call = (callId, tool, input = {}) => [
      { kind: "tool_call", callId, tool, input, access: "safe" },
      { kind: "tool_started", callId },
    ];
    const done = (callId, output) => ({ kind: "tool_result", callId, status: "ok", output });
    const history = [
      { kind: "turn_started", turnId: "one", text: "How many devices are online?" },
      say("I'll check your network."),
      ...call("network", "mcp__tailscale__status"),
      done("network", "internal network details"),
      say("All 12 devices are online."),
      { kind: "turn_ended", status: "completed" },
      { kind: "turn_started", turnId: "two", text: "Can you tell Fern hi?" },
      say("I'll look for Fern among your other Bots."),
      ...call("list", "list_teammates"),
      done("list", "internal roster"),
      say("Found Fern. I'll pass along your hello."),
      ...call("send", "send_to_agent", { to: "fern", message: "hi", priority: true }),
      done("send", "Sent. Fern starts on it now."),
      say("I said hi to Fern for you. I haven't seen a reply yet."),
      { kind: "turn_ended", status: "completed" },
    ];
    const push = (message) => send({ index: index++, message });
    const append = (batch) => push({ kind: "events", events: batch.map((event) => ({ seq: ++seq, at: "2026-11-01T09:00:00.000Z", ...event })) });
    const replay = sessionStorage.getItem("replay") === "yes";
    push({ kind: "opening", lastSeq: replay ? history.length : 4 });
    append(replay ? history : history.slice(0, 4));
    globalThis.finishChat = () => append(history.slice(4));
  };
}

check("MCP calls stay in Activity and a sent message leaves one receipt, live and after reload", async (t) => {
  await openUsedDesktop(t, withoutHistory, teammateChat);
  await t.click('#sidebar [data-bot="pip"]');
  await t.see("#status", "Looking into this…");
  const hidden = () => t.evaluate(`/mcp__|List teammates|internal network|internal roster|Message fern/.test(document.body.innerText)`);
  equal(await hidden(), false, "tool names while working");
  await t.evaluate("finishChat()");
  for (const mode of ["live", "replayed"]) {
    if (mode === "replayed") {
      await t.evaluate('sessionStorage.setItem("replay", "yes")');
      await t.open(installed);
      await t.click('#sidebar [data-bot="pip"]');
    }
    await t.see("#messages", "I said hi to Fern");
    equal(await hidden(), false, mode);
    equal(await t.evaluate(`[...document.querySelectorAll(".msg-handoff")].map((el) => el.innerText)`), ["Sent a message to Fern"], mode);
    equal(await t.evaluate(`document.querySelectorAll("#messages .tool, .msg-handoff button").length`), 0, mode);
    equal(await t.evaluate(`document.querySelector('[data-key="t6"]').dataset.gap`), "tight", mode);
  }
  await t.reveal('[data-action="toggle-activity"]');
  await t.act("toggle-activity");
  await t.see(".log-entry", "mcp__tailscale__status");
  await t.mark(`[...document.querySelectorAll(".log-card .log-entry")].find((row) => row.innerText.includes("mcp__"))`);
  await t.see(".log .steps", "internal network details");
  await t.gone("#messages .tool");
});

function pipChat() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (command !== "follow" || args.botId !== "pip") return invoke(command, args);
    const send = shellCallbacks.get(args.updates.id);
    send({ index: 0, message: { kind: "opening", lastSeq: 1 } });
    send({ index: 1, message: { kind: "events", events: [{ seq: 1, at: "2026-11-01T09:00:00.000Z", kind: "turn_started", turnId: "chat-1", text: "Hello Pip" }] } });
    return null;
  };
}

function longHistory() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  const at = (day) => new Date(Date.UTC(2026, 10, day, 9)).toISOString();
  const day = (sessionId) => Number(sessionId.slice(4));
  globalThis.runReads = [];
  globalThis.answerRuns = () => runReads.filter((read) => !read.done).forEach((read) => {
    read.done = true;
    const asked = [
      { seq: 1, at: at(1), kind: "turn_started", turnId: "turn-1", text: "Tidy the inbox" },
      { seq: 2, at: at(1), kind: "tool_call", callId: "call-1", tool: "write_file", input: { path: "inbox.md" }, access: "needs_approval" },
      { seq: 3, at: at(1), kind: "waiting_approval", callId: "call-1", reason: "Changes a file" },
      { seq: 4, at: at(1), kind: "approval_decided", callId: "call-1", decision: "approve" },
      { seq: 5, at: at(1), kind: "tool_result", callId: "call-1", status: "ok", output: "" },
    ];
    const events = day(read.sessionId) === 1 ? asked : [];
    read.send({ index: 0, message: { kind: "opening", lastSeq: events.length } });
    if (events.length) read.send({ index: 1, message: { kind: "events", events } });
  });
  const answers = {
    follow_routines: ({ updates }) => shellCallbacks.get(updates.id)({ index: 0, message: {
      routines: [{ id: "tidy", botId: "pip", title: "Tidy the inbox", prompt: "Tidy the inbox", schedule: { kind: "interval", everySeconds: 86400 }, paused: false }],
      runs: Array.from({ length: 14 }, (_, i) => 14 - i).map((n) => ({ id: `turn-${n}`, routineId: "tidy", sessionId: `run-${n}`, startedAt: at(n), outcome: "completed" })),
    } }),
    follow_run: ({ sessionId, updates }) => void runReads.push({ sessionId, send: shellCallbacks.get(updates.id) }),
  };
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => (command in answers ? answers[command](args) : invoke(command, args));
}

check("a filter on the desktop reads older runs before it says that nothing matches", async (t) => {
  await openUsedDesktop(t, longHistory);
  await t.click('#sidebar [data-bot="pip"]');
  await t.reveal('[data-action="toggle-activity"]');
  await t.act("toggle-activity");
  await t.until(`document.querySelectorAll(".log-card .log-entry").length === 6`);
  await t.until("runReads.length === 6");
  await t.evaluate("answerRuns()");
  await t.until("runReads.length === 8");
  await t.evaluate("answerRuns()");
  await t.click(kindChip("run"));
  await t.see('.log-summary [role="status"]', "Showing 6 entries");
  await t.act("activity-more");
  await t.see('.log-summary [role="status"]', "Showing 12 entries");
  await t.click('[data-input="activity"]');
  await t.type("tidy");
  await t.see('.log-summary [role="status"]', "Showing 6 entries");
  await t.act("activity-more");
  await t.see('.log-summary [role="status"]', "Showing 12 entries");
  await t.act("activity-clear");
  await t.until(`document.querySelectorAll(".log-card .log-entry").length === 6`);
  equal(await t.evaluate("runReads.length"), 8, "runs read for the newest entries");
  await t.click(kindChip("approval"));
  await t.click(outcomeChip("allowed"));
  equal([await logStatus(t), await t.evaluate("runReads.length")], ["Looking through activity", 14], "the log while runs are read");
  await t.evaluate("answerRuns()");
  await t.see('.log-summary [role="status"]', "Showing 1 entry");
  equal(await logRows(t), [["approval", "Allowed"]], "the approval in the oldest run");
  await t.click(outcomeChip("denied"));
  await t.see('.log-summary [role="status"]', "Nothing matches these filters");
});

/** Two routines from agentd: one with a run that waits and twelve older runs, and a paused one whose next run agentd refuses once. */
function routineTimeline() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  const ago = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const run = (n, routineId, change) => ({ id: `turn-${n}`, routineId, sessionId: `run-${n}`, startedAt: ago(n * 20), outcome: "completed", trigger: "schedule", reason: "", reply: `Brief number ${n}`, ...change });
  const brief = [
    run(0, "brief", { outcome: "waiting_approval", trigger: "manual", reply: "" }),
    run(1, "brief", { outcome: "failed", reason: "model call failed: the model is away", reply: "" }),
    run(2, "brief", { outcome: "stopped", trigger: "manual", reason: "stopped by the user" }),
    run(3, "brief", { reply: "## Tide is high at 9:40 and the ferry runs on time." }),
    ...Array.from({ length: 9 }, (_, i) => run(i + 4, "brief")),
  ];
  globalThis.runAsked = [];
  const answers = {
    follow_routines: ({ updates }) => shellCallbacks.get(updates.id)({ index: 0, message: {
      routines: [
        { id: "brief", botId: "pip", title: "Morning brief", prompt: "Morning brief", schedule: { kind: "cron", expression: "0 9 * * 1-5", timezone: "UTC" }, paused: false },
        { id: "weekly", botId: "pip", title: "Weekly report", prompt: "Weekly report", schedule: { kind: "interval", everySeconds: 604800 }, paused: true },
      ],
      runs: [...brief, run(20, "weekly", { reply: "Sent the report to the team." })],
    } }),
    follow_run: ({ sessionId, updates }) => {
      const send = shellCallbacks.get(updates.id);
      const events = sessionId !== "run-0" ? [] : [
        { seq: 1, at: brief[0].startedAt, kind: "turn_started", turnId: "turn-0", text: "Morning brief" },
        { seq: 2, at: brief[0].startedAt, kind: "tool_call", callId: "call-1", tool: "write_file", input: { path: "brief.md" }, access: "needs_approval" },
        { seq: 3, at: brief[0].startedAt, kind: "waiting_approval", callId: "call-1", reason: "Changes a file" },
      ];
      send({ index: 0, message: { kind: "opening", lastSeq: events.length } });
      if (events.length) send({ index: 1, message: { kind: "events", events } });
    },
    run_routine: ({ routineId }) => {
      runAsked.push(routineId);
      if (runAsked.length === 1) throw { kind: "busy", message: "the last run of this routine is still active" };
      return run(21, routineId, { outcome: "running", trigger: "manual", reply: "" });
    },
  };
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => (command in answers ? answers[command](args) : invoke(command, args));
}
const shoot = async (t, name) => {
  if (process.env.SKYDOCKED_SHOTS) await writeFile(join(process.env.SKYDOCKED_SHOTS, `${name}.png`), await t.screenshot());
};
const runRows = (t) => t.evaluate(`[...document.querySelectorAll(".run")].map((el) =>
  [el.dataset.outcome, el.querySelector(".run-trigger").innerText, el.querySelector(".run-outcome").innerText, el.querySelector(".run-summary").innerText])`);
async function openTimeline(t) {
  await openUsedDesktop(t, routineTimeline);
  await t.click('#sidebar [data-bot="pip"]');
  await t.reveal('[data-action="open-routines"]');
  await t.act("open-routines");
  await t.until(`document.querySelectorAll(".run").length > 0`);
}

check("the run history shows when and how each run started, how it ended and what it said, newest first", async (t) => {
  await openTimeline(t);
  equal((await runRows(t)).slice(0, 5), [
    ["waiting_approval", "Started by hand", "Waiting for your approval", "Open it to allow or deny the step it asks about"],
    ["failed", "Scheduled", "Failed", "Model call failed: the model is away"],
    ["stopped", "Started by hand", "Stopped", "Stopped by the user"],
    ["completed", "Scheduled", "Completed", "Tide is high at 9:40 and the ferry runs on time."],
    ["completed", "Scheduled", "Completed", "Brief number 4"],
  ], "the newest runs");
  const started = `[...document.querySelectorAll(".run time")].map((el) => Date.parse(el.dateTime))`;
  const times = await t.evaluate(started);
  equal(times.toSorted((a, b) => b - a), times, "the order of the start times");
  equal(await t.evaluate(`document.querySelector(".run time").innerText`), await t.evaluate(`"Today " + new Date(${times[0]}).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })`), "the start of the newest run");
  equal(await t.evaluate(`[...document.querySelectorAll(".dialog-routines [data-page] small")].map((el) => el.innerText)`), ["Waiting for your approval", "Paused"], "the state of each routine");
  await t.until(`document.querySelector('.run[data-outcome="waiting_approval"] [data-action="approval-allow"]')`);
  equal(await t.evaluate(`[...document.querySelectorAll('[data-action="toggle-run"]')].map((el) => el.ariaExpanded).indexOf("true")`), 0, "the run that is open");
  await shoot(t, "2-expanded-run");
  await t.click('[data-action="toggle-run"]');
  await t.gone(".run-items");
  await shoot(t, "1-timeline");
  equal((await runRows(t)).length, 10, "runs shown at first");
  await t.see('[data-action="older-runs"]', "Show 3 older runs");
  await t.act("older-runs");
  equal((await runRows(t)).at(-1)[3], "Brief number 12", "the oldest run");
  equal(await has(t, '[data-action="older-runs"]'), false, "Show older after the last run");
});

check("Run now says so when a run is still going, and a paused routine says it waits", async (t) => {
  await openTimeline(t);
  await t.act("run-routine");
  await t.see('.routine-notice[data-notice="busy"]', "The last run is still going");
  equal(await t.evaluate("runAsked"), [], "runs asked of agentd while Skydocked knows one is active");
  await t.click('.dialog-routines [data-page="weekly"]');
  await t.see(".routine-when", "Paused · Every 7 days");
  await t.see(".routine-paused", "It does not run on its schedule until you resume it");
  equal(await has(t, ".routine-notice:not(:empty)"), false, "a notice from the other routine");
  await shoot(t, "3-paused-routine");
  await t.act("run-routine");
  await t.see('.routine-notice[data-notice="busy"]', "so Skydocked did not start another");
  equal(await has(t, ".toast"), false, "a toast for the refused run");
  await shoot(t, "4-run-now-refused");
  await t.act("run-routine");
  await t.see('.routine-notice[data-notice="started"]', "Run started");
  equal(await t.evaluate("runAsked"), ["weekly", "weekly"], "runs asked of agentd");
});

check("the Activity log says when it cannot read activity", async (t) => {
  const away = { state: "unavailable", reason: "agentd stopped." };
  await openUsedDesktop(t, agentdSwitch, longHistory, pipChat);
  await t.click('#sidebar [data-bot="marlow"]');
  await t.reveal('[data-action="toggle-activity"]');
  await t.act("toggle-activity");
  await t.see(".log-none", "No activity yet");
  await t.evaluate(`setAgentd(${js(away)})`);
  await t.see(".log-none", "Skydocked is not connected");
  await t.click('#sidebar [data-bot="pip"]');
  await t.reveal('[data-action="toggle-activity"]');
  await t.act("toggle-activity");
  await t.until(`document.querySelectorAll(".log-card .log-entry").length === 6`);
  await t.click(kindChip("approval"));
  await t.see('.log-summary [role="status"]', "Skydocked is not connected, so some activity is missing");
  await t.click(kindChip("run"));
  await t.see('.log-summary [role="status"]', "Showing 6 entries");
  await t.click(kindChip("approval"));
  await t.evaluate(`setAgentd({ state: "connected", url: "http://127.0.0.1" })`);
  await t.see('.log-summary [role="status"]', "Looking through activity");
});

check("the picker fits every Quick Chat window and its choice goes with the message", async (t) => {
  await beforeLoad(t, `(${standInShell})()`);
  const windows = { palette: [680, 420], panel: [400, 680], card: [380, 460], strip: [920, 220] };
  for (const [layout, [width, height]] of Object.entries(windows)) {
    await t.call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await t.open(`${page}?theme=dark&quick=${layout}`);
    await t.until(`document.querySelector(".quick.is-${layout}")`);
    await openPicker(t);
    await press(t, '[data-shelf="anthropic"]');
    await press(t, model("claude-cli:opus"));
    await press(t, effort("high"));
    await seesChoice(t, "Opus, High reasoning");
    equal(await t.evaluate(OUTSIDE), 0, `parts outside ${layout}`);
    await t.key("Escape");
    await t.gone(".picker");
    await t.click("#composer-input");
    await t.type("Hello");
    await t.key("Enter");
    await t.until("sent.length === 1");
    equal(await t.evaluate("sent[0].selection"), { provider: "claude-cli", model: "opus", effort: "high" }, `the choice sent from ${layout}`);
  }
});

const selectOption = async (t, selector, value) => {
  await t.until(`document.querySelector(${js(selector)})?.querySelector('option[value="${value}"]')`);
  await t.evaluate(`{ const el = document.querySelector(${js(selector)}); el.value = ${js(value)}; el.dispatchEvent(new Event("change", { bubbles: true })); }`);
};

check("provider accounts keep the Bot pin through a default change and offer a chat override", async (t) => {
  await openProviders(t);
  await openProvider(t, "anthropic");
  await press(t, detail("anthropic", " .account-heading .is-solid"));
  await fill(t, "key", "sample-key-never-keep");
  await press(t, ".account-form [type=submit]");
  await t.see(detail("anthropic", " .account-list"), "Account 2");
  const studio = await t.evaluate('Skydocked.providers.overview.accounts.find((each) => each.label === "Account 2").id');
  await cancel(t);
  await t.act("manage");
  await press(t, '[data-setting="model"]');
  await press(t, '[data-model="anthropic:claude-opus-5-6"]');
  await press(t, '[data-setting="model"]');
  await selectOption(t, ".account-select select", studio);
  await press(t, '[data-model="anthropic:claude-opus-5-6"]');
  await t.until(`Skydocked.current().selection?.account === ${js(studio)}`);
  await press(t, '.bot-bar [data-action="close-dialog"]');
  await t.gone(OPEN_DIALOG);
  await openProviders(t);
  await openProvider(t, "anthropic");
  await press(t, '[aria-label="Set Account 2 as default"]');
  await t.see(`[data-account="${studio}"]`, "Default");
  await press(t, '[aria-label="Set Saved key as default"]');
  await t.see('[data-account="primary"]', "Default");
  await cancel(t);
  await openPicker(t);
  equal(await t.evaluate('document.querySelector(".account-select select").value'), studio, "the Bot account");
  await selectOption(t, ".account-select select", "");
  equal(await t.evaluate('document.querySelector(".account-select select").value'), "", "override the pin with the provider default");
  await selectOption(t, ".account-select select", "primary");
  await press(t, '[data-model="anthropic:claude-opus-5-6"]');
  await press(t, effort("high"));
  await t.key("Escape");
  await reload(t);
  equal((await savedPrefs(t)).model.account, "primary", "the chat override after a reload");
  equal(await t.evaluate("Skydocked.current().selection.account"), studio, "the saved Bot account");
  equal(await t.evaluate('JSON.stringify(localStorage).includes("sample-key-never-keep")'), false, "a saved API key");
}, SAVED_THEME);

check("provider accounts stay searchable on a narrow screen with a long list and a new sign-in", async (t) => {
  await openProviders(t);
  await t.evaluate(`Skydocked.replaceProviders({ ...Skydocked.providers.overview, accounts: [
    ...Skydocked.providers.overview.accounts,
    ...Array.from({ length: 22 }, (_, i) => ({ id: "team" + i, label: "North American operations · Project " + (i+1), isDefault: false, provider: "codex-cli", login: null, key: null })),
  ] })`);
  await t.see(row("openai"), "22 accounts");
  equal(await t.evaluate(`[...document.querySelectorAll(".account-summary")].every(el => el.lastElementChild.getBoundingClientRect().right <= el.closest(".setting-card").getBoundingClientRect().right)`), true, "chevrons inside the list");
  await openProvider(t, "codex-cli");
  await press(t, '[aria-label="Find an account"]');
  await t.type("project 18");
  await t.until('document.querySelectorAll("[data-account]").length === 1');
  await t.see(".account-list", "Project 18");
  await press(t, detail("codex-cli", " .account-other"));
  await t.see(".login-device", "SAMP-LE12");
  equal(await t.evaluate(`document.querySelector(".login-device").getBoundingClientRect().bottom <= document.querySelector(".account-list").getBoundingClientRect().bottom`), true, "device code in view");
  await press(t, ".account-options .pill");
  await t.until('document.querySelectorAll("[data-account]").length === 22');
}, { width: 370, height: 820 });

check("the Providers page shows each state of a CLI", async (t) => {
  await openProviders(t);
  await openProvider(t, "claude-cli");
  await press(t, ".account-name");
  await t.see(detail("claude-cli"), "Signed in");
  await press(t, ".account-info summary");
  await t.see(detail("claude-cli"), "/home/sample/.local/bin/claude");
  await t.see(detail("claude-cli"), "4 models");
  await t.see(detail("claude-cli", " .pill.is-quiet"), "Reconnect");
  await openProvider(t, "codex-cli");
  await t.see(detail("codex-cli", " .account-heading .pill"), "Sign in");
  equal(await has(t, detail("codex-cli", " .provider-chip")), false, "a status before any sign-in");
  equal(await has(t, detail("codex-cli", " [data-account]")), false, "an account before any sign-in");
  await openProvider(t, "grok-cli");
  await t.see(detail("grok-cli", " .provider-chip"), "Not installed");
  await t.see(detail("grok-cli"), "Install runs");
  await t.see(detail("grok-cli", " .pill.is-quiet"), "Install");
  await openProvider(t, "opencode-cli");
  await t.see(detail("opencode-cli"), "opencode auth login");
  await t.evaluate(`Skydocked.replaceProviders({ ...Skydocked.providers.overview, cli: Skydocked.providers.overview.cli.map((each) => each.provider === "claude-cli" ? { ...each, signedIn: null } : { ...each, path: "/bin/old", problem: "This version is too old.", signedIn: null, models: [] }) })`);
  await openProvider(t, "claude-cli");
  await t.see(detail("claude-cli", " .provider-chip"), "Unknown");
  await press(t, ".account-name");
  await t.see(detail("claude-cli", " .pill.is-quiet"), "Sign in");
  await openProvider(t, "codex-cli");
  await t.see(detail("codex-cli", " .provider-chip"), "Not usable");
  await t.see(detail("codex-cli"), "This version is too old.");
  await t.see(detail("codex-cli", " .pill.is-quiet"), "Install");
});

check("a failed install shows its output and can be tried again, and a finished one starts the sign-in", async (t) => {
  await openProviders(t);
  await openProvider(t, "opencode-cli");
  await press(t, detail("opencode-cli", " .pill.is-quiet"));
  await t.see(detail("opencode-cli", " .provider-chip"), "Installing");
  await t.until(`document.querySelector(${js(detail("opencode-cli", " .provider-chip"))}).innerText === "Install failed"`, 9000);
  await t.see(detail("opencode-cli", " .install-output"), "EACCES");
  await t.see(detail("opencode-cli", " .pill.is-quiet"), "Try again");
  await press(t, detail("opencode-cli", " .pill.is-quiet"));
  await t.see(detail("opencode-cli", " .provider-chip"), "Installing");
  await t.see(detail("opencode-cli", " .pill.is-quiet"), "Cancel");
  await press(t, detail("opencode-cli", " .pill.is-quiet"));
  await t.see(detail("opencode-cli", " .login-panel"), "cancelled");
  await openProvider(t, "grok-cli");
  await press(t, detail("grok-cli", " .pill.is-quiet"));
  await t.until(`document.querySelector(${js(detail("grok-cli", " .provider-chip"))}).innerText === "Signing in"`, 12000);
  await t.until(`document.querySelector(${js(detail("grok-cli", " .login-device"))})`, 9000);
});

check("signing in to Claude Code takes the pasted code and never keeps it", async (t) => {
  await openProviders(t);
  await openProvider(t, "claude-cli");
  await press(t, ".account-name");
  await press(t, detail("claude-cli", " .pill.is-quiet"));
  await t.see(detail("claude-cli", " .provider-chip"), "Signing in");
  await t.until(`document.querySelector(${js(detail("claude-cli", " a"))})?.href === ${js(LOGIN_PAGE)}`);
  await press(t, detail("claude-cli", " .login-code input"));
  await t.type("expired");
  await t.key("Enter");
  await t.see(detail("claude-cli", " .login-panel"), "The sign-in code has expired. Start again.");
  await press(t, detail("claude-cli", " .pill.is-quiet"));
  await press(t, detail("claude-cli", " .login-code input"));
  await t.type("secret-code-123");
  await t.click(detail("claude-cli", " .login-code button"));
  await t.see(detail("claude-cli", " .provider-chip"), "Signed in");
  await t.gone(detail("claude-cli", " .login-panel"));
  equal(await t.evaluate(`JSON.stringify({ ...localStorage }).includes("secret-code-123") || document.documentElement.innerHTML.includes("secret-code-123")`), false, "the code is still here");
}, SAVED_THEME);

check("signing in to Codex shows a device code and ends by itself", async (t) => {
  await openProviders(t);
  await openProvider(t, "codex-cli");
  await press(t, detail("codex-cli", " .account-other"));
  await t.see(detail("codex-cli", " .login-device"), "SAMP-LE12");
  equal(await has(t, detail("codex-cli", " .login-code")), false, "a field for a code");
  await t.until(`document.querySelector(${js(detail("codex-cli", " .provider-chip"))}).innerText === "Signed in"`, 9000);
  await t.gone(detail("codex-cli", " .login-panel"));
  equal(await has(t, ".account-default"), false, "a default label on the only account");
  await press(t, ".account-back");
  await t.see(row("openai"), "1 account");
});

check("a sign-in can be cancelled, and is only polled while the page is open", async (t) => {
  await openProviders(t);
  await openProvider(t, "codex-cli");
  await press(t, detail("codex-cli", " .account-heading .pill"));
  await t.see(detail("codex-cli", " .login-panel"), "Open the sign-in page");
  await press(t, `${OPEN_DIALOG} [data-action="close-dialog"]`);
  await t.gone("dialog[open]");
  await t.wait(5000);
  await openProviders(t);
  await openProvider(t, "codex-cli");
  await t.see(detail("codex-cli", " .provider-chip"), "Signing in");
  await press(t, detail("codex-cli", " .account-options .pill.is-quiet"));
  await t.gone(detail("codex-cli", " [data-account]"));
  await t.gone(detail("codex-cli", " .provider-chip"));
});

check("the API key rows show what agentd uses and how to set up a key", async (t) => {
  await openProviders(t);
  const rows = await t.evaluate(`[...document.querySelectorAll(".account-directory .provider")].map((el) => [el.dataset.provider, el.querySelector(".account-summary small").innerText])`);
  equal(rows, [
    ["openai", "Sign in or API key"], ["anthropic", "2 accounts"], ["gemini", "Check setup"], ["xai", "Sign in or API key"], ["openrouter", "1 account"],
    ["opencode", "Sign in or API key"], ["github-copilot", "Sign in"], ["pi", "API key"], ["ollama", "Running"],
  ], "the provider summaries");
  await openProvider(t, "anthropic");
  await t.see(detail("anthropic"), "Claude Opus 5.6 · Medium");
  await openProvider(t, "gemini");
  await t.see(detail("gemini", " .provider-chip"), "Check setup");
  await t.see(detail("gemini"), "Gemini did not accept the API key.");
  await openProvider(t, "xai");
  equal(await has(t, detail("xai", " .provider-chip")), false, "a status before anybody added a key");
  await t.see(detail("xai", " .account-heading .pill"), "Add API key");
});

check("every account can be removed, the next one becomes the default, and the provider leaves the picker with the last one", async (t) => {
  await openProviders(t);
  await openProvider(t, "claude-cli");
  await t.see('[data-account="primary"]', "This computer");
  for (const label of ["Account 2", "Account 3"]) {
    await press(t, ".account-heading .is-solid");
    await press(t, ".login-code input");
    await t.type("good-code");
    await t.key("Enter");
    await t.until(`Skydocked.providers.overview.accounts.some((each) => each.label === ${js(label)} && !each.isNew)`);
  }
  const remove = async (label) => {
    if (await has(t, '.account-name[aria-expanded="true"]')) await press(t, '.account-name[aria-expanded="true"]');
    await t.evaluate(`[...document.querySelectorAll(".account-name")].find((el) => el.innerText === ${js(label)}).click()`);
    await press(t, ".remove-account");
    await press(t, ".account-form [type=submit]");
    await t.until(`![...document.querySelectorAll(".account-name")].some((el) => el.innerText === ${js(label)})`);
  };
  await remove("This computer");
  await t.see(detail("claude-cli"), "Use the Claude Code sign-in of this computer");
  equal(await t.evaluate(`document.querySelector(".account-default").closest("li").querySelector(".account-name").innerText`), "Account 2", "the next default");
  await remove("Account 2");
  await t.gone(".account-default");
  await remove("Account 3");
  await t.gone(detail("claude-cli", " .provider-chip"));
  await cancel(t);
  await openPicker(t);
  equal(await t.evaluate(`document.querySelectorAll('.picker [data-model^="claude-cli:"]').length`), 0, "models of a provider without an account");
  await t.key("Escape");
  await openProviders(t);
  await openProvider(t, "claude-cli");
  await t.evaluate(`[...document.querySelectorAll(".account-help button")].at(0).click()`);
  await t.see('[data-account="primary"]', "This computer");
});

check("without any provider the picker leads to Providers", async (t) => {
  await t.evaluate(`Skydocked.replaceProviders({ ...Skydocked.providers.overview, accounts: [], cli: Skydocked.providers.overview.cli.map((cli) => ({ ...cli, signedIn: false })),
    api: Skydocked.providers.overview.api.map((api) => ({ ...api, models: [], key: api.key && { ...api.key, configured: false, source: null } })) })`);
  await seesChoice(t, "Connect a provider");
  await openPicker(t);
  await t.see(".picker-notice", "No providers connected");
  equal(await has(t, ".picker-rail"), false, "a rail without providers");
  await press(t, ".picker-notice .pill");
  await t.see(`${OPEN_DIALOG} h2`, "Providers");
});

check("an older agentd that reports no accounts keeps its Providers page", async (t) => {
  await openDesktop(t);
  await t.key(",", { ctrl: true });
  await press(t, '[data-page="providers"]');
  await press(t, '[aria-label="Set up xAI"]');
  await t.see("#setup-xai", "XAI_API_KEY");
  await t.see("#setup-xai", "secrets.json");
  await press(t, '[aria-label="Set up Anthropic"]');
  equal(await t.evaluate(`document.getElementById("setup-anthropic").innerText.includes("secrets.json")`), false, "a file agentd does not read for Anthropic");
  equal(await has(t, ".key-steps input"), false, "a field that cannot save");
});

async function openMemory(t, fact = "Prefers short answers") {
  await t.key(",", { ctrl: true });
  await t.click('.settings-nav [data-page="memory"]');
  await t.see(OPEN_DIALOG, fact);
}
const savedFacts = (t) => t.evaluate(`[...document.querySelectorAll("[data-memory] b")].map((el) => el.innerText)`);
const factsBecome = (t, wanted) => t.until(`JSON.stringify([...document.querySelectorAll("[data-memory] b")].map((el) => el.innerText)) === ${js(JSON.stringify(wanted))}`);

check("the Memory page adds, finds and deletes a fact", async (t) => {
  await openMemory(t);
  const before = await savedFacts(t);
  await press(t, '.memory-add [name="fact"]');
  await t.type("Standup is at ten");
  await press(t, '.memory-add [name="subject"]');
  await t.type("Sample team");
  await t.key("Enter");
  await seesToast(t, "Saved to memory");
  await factsBecome(t, ["Standup is at ten", ...before]);
  await t.see("[data-memory] small", "Sample team · About you");
  equal(await t.evaluate(`document.querySelector('.memory-add [name="fact"]').value`), "", "the field after saving");

  await press(t, ".memory-search input");
  await t.type("team standup");
  await factsBecome(t, ["Standup is at ten"]);
  await press(t, "[data-memory] .round");
  await t.see(OPEN_DIALOG, "Delete this fact?");
  await press(t, `${OPEN_DIALOG} [type="submit"]`);
  await t.see(".memories", "No fact matches.");
  await t.evaluate(`document.querySelector(".memory-search input").select()`);
  await t.key("Backspace");
  await factsBecome(t, before);
});

check("the Memory page shows one category at a time", async (t) => {
  await openMemory(t);
  await press(t, '[data-pick="memory-filter"]');
  await t.evaluate(`[...document.querySelectorAll('[role^="menuitem"]')].find((el) => el.innerText.includes("Ongoing work")).click()`);
  await factsBecome(t, ["The beta opens in September"]);
});

const memoryTool = (t, name) => press(t, `[data-memory-tool="${name}"]:not(:disabled)`);
async function shootMemory(t, name, selector) {
  if (!process.env.SKYDOCKED_SHOTS) return;
  await t.evaluate(`document.querySelector(${js(selector)}).scrollIntoView({ block: "start" })`);
  await t.until(`!document.querySelector(".toast:not(.is-closing)")?.checkVisibility()`, 8000);
  await shoot(t, name);
}
const confirmDialog = (t) => press(t, `${OPEN_DIALOG} [type="submit"]`);
async function chooseMemoryFile(t, name, content) {
  await t.evaluate(`{
    const files = new DataTransfer();
    files.items.add(new File([${js(content)}], ${js(name)}));
    const input = document.querySelector("[data-memory-file]");
    input.files = files.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }`);
}

check("Select mode deletes the chosen facts after one confirmation that counts them", async (t) => {
  await openMemory(t);
  const [first, second, third] = await savedFacts(t);
  await memoryTool(t, "select");
  await t.click('label[data-memory="1"]');
  await t.click('label[data-memory="2"]');
  await t.see(".memory-tools", "2 selected");
  await shootMemory(t, "memory-select", ".memory-search");
  await memoryTool(t, "delete-selected");
  await t.see(OPEN_DIALOG, "Delete 2 facts?");
  await confirmDialog(t);
  await seesToast(t, "Deleted 2 facts");
  await t.see(".memory-tools", "0 selected");
  equal(await savedFacts(t), [third], `the facts left after deleting ${first} and ${second}`);
  await t.click("[data-select-all]");
  await t.see(".memory-tools", "1 selected");
  await memoryTool(t, "done");
  await t.until(`document.querySelector("[data-memory] .round")`);
});

check("the duplicate finder keeps the chosen fact of a group and deletes the rest", async (t) => {
  await openMemory(t);
  const before = await savedFacts(t);
  await press(t, '.memory-add [name="fact"]');
  await t.type("prefers short answers, result first!");
  await t.key("Enter");
  await seesToast(t, "Saved to memory");
  await memoryTool(t, "duplicates");
  await t.see(".memory-tools", "1 group of near-duplicates.");
  equal(await t.evaluate(`[...document.querySelectorAll("[data-duplicate] b")].map((el) => el.innerText)`), ["prefers short answers, result first!", before[0]], "the group");
  await t.click('[data-duplicate="1"]');
  await shootMemory(t, "memory-duplicates", ".memory-tools");
  await memoryTool(t, "keep-one");
  await t.see(OPEN_DIALOG, `Keeps "${before[0]}".`);
  await confirmDialog(t);
  await seesToast(t, "Deleted 1 fact");
  await t.see(".memory-tools", "No near-duplicates.");
  await memoryTool(t, "done");
  await factsBecome(t, before);
});

check("memory exports as JSON and imports only the new facts of a file", async (t) => {
  await keepLastFile(t);
  await openMemory(t);
  const before = await savedFacts(t);
  await t.see('[data-memory-tool="export"]', "Export all");
  await shootMemory(t, "memory-export", ".memory-search");
  await memoryTool(t, "export");
  await seesToast(t, "Downloading skydocked-memories-");
  const file = JSON.parse(await savedFile(t));
  equal([file.format, file.memories.map(({ text }) => text), Object.keys(file.memories[0])], ["skydocked-memories", before, ["text", "category", "subject", "createdAt", "updatedAt"]], "the export");

  await chooseMemoryFile(t, "broken.json", "{");
  await t.see(".memory-trouble", "This file is not complete JSON.");
  equal(await savedFacts(t), before, "the facts after a broken file");

  file.memories.push({ text: "Standup is at ten", category: "workstream", subject: "Sample team" }, { text: "", category: "world" });
  await chooseMemoryFile(t, "memories.json", js(file));
  await t.see("[data-import-preview]", "memories.json: 1 new, 3 already saved, 1 invalid.");
  await shootMemory(t, "memory-import-preview", "[data-import-preview]");
  await memoryTool(t, "import-new");
  await seesToast(t, "Imported 1 fact");
  await factsBecome(t, ["Standup is at ten", ...before]);
});

/** Runs after standInShell. agentd starts out missing, and `workspace.files` is what it lists later. */
function standInWorkspace() {
  const { invoke, transformCallback } = globalThis.__TAURI_INTERNALS__;
  const callbacks = new Map();
  const followed = [];
  const modifiedAt = new Date().toISOString();
  const file = (path, type) => ({ path, type, size: 1200, modifiedAt });
  globalThis.workspace = { files: null, saved: [], refusal: null, thumbnails: [] };
  const answers = {
    list_library_files() {
      if (!workspace.files) throw { kind: "unreachable", message: "agentd took too long" };
      if (workspace.refusal) throw { kind: "refused", message: workspace.refusal };
      return { files: workspace.files, truncated: false };
    },
    preview_library_file({ path }) {
      if (path === "Photos/Lake.jpg") {
        const image = document.createElement("canvas").toDataURL("image/jpeg").split(",")[1];
        return { file: workspace.files.find((each) => each.path === path), preview: { kind: "image", data: image } };
      }
      const damagedImage = { kind: "image", data: "AAAA" };
      const text = { kind: "text", text: `Content of ${path}`, truncated: false };
      return { file: workspace.files.find((each) => each.path === path), preview: path.endsWith(".png") ? damagedImage : text };
    },
    library_video_thumbnail({ path }) {
      workspace.thumbnails.push(path);
      if (path.endsWith(".mov")) return { data: null, duration: null };
      return { data: document.createElement("canvas").toDataURL("image/jpeg").split(",")[1], duration: 84 };
    },
    save_library_file({ path }) {
      workspace.saved.push(path);
      return "/home/someone/Downloads/plan (1).md";
    },
    delete_library_file({ path }) {
      workspace.files = workspace.files.filter((each) => each.path !== path);
    },
  };
  let index = 1;
  workspace.tell = (event) => {
    const update = { index: index++, message: { kind: "events", events: [{ at: modifiedAt, ...event }] } };
    for (const id of followed) callbacks.get(id)(update);
  };
  workspace.fill = () => { workspace.files = [file("notes/plan.md", "text/markdown"), file("old/plan.md", "text/markdown"), file("cost.png", "image/png")]; };
  globalThis.__TAURI_INTERNALS__.transformCallback = (run) => {
    const id = transformCallback(run);
    callbacks.set(id, run);
    return id;
  };
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (command === "follow") followed.push(args.updates.id);
    return command in answers ? answers[command](args) : invoke(command, args);
  };
}
async function openWorkspaceLibrary(t) {
  await beforeLoad(t, `(${standInShell})(); (${standInWorkspace})();`);
  await t.open(installed);
  await t.see(".dialog-onboarding[open]", "Welcome to Skydocked");
  await t.key("Escape");
  await t.gone("dialog[open]");
  await t.click('[data-tab="library"]');
  await t.see('.library [role="alert"]', "Skydocked cannot reach agentd");
}
const libraryRows = `[...document.querySelectorAll(".library-open")].map((row) => row.dataset.name).join()`;

check("the desktop Library draws text thumbnails and labels unsupported files", async (t) => {
  await openWorkspaceLibrary(t);
  await t.evaluate(`workspace.files = ["Page.html", "Costs.csv", "Values.json", "Backup.bin"].map(path =>
    ({ path, type: "application/octet-stream", size: 120, modifiedAt: "2026-01-01T12:00:00Z" }))`);
  await t.act("library-retry");
  await t.until(`["HTML", "CSV", "JSON"].every(type => document.querySelector('.library-media[data-kind="' + type + '"] img')?.naturalWidth > 0)`);
  await t.see('[data-name="Backup.bin"] .library-doc', "BIN");
});

check("the desktop Library shows image and video thumbnails and reuses only unchanged previews", async (t) => {
  await openWorkspaceLibrary(t);
  await t.evaluate(`workspace.files = [
    ["Plans/Guide.pdf", "application/pdf"], ["Clips/Coast.mp4", "video/mp4"],
    ["Photos/Lake.jpg", "image/jpeg"], ["Clips/Other.mov", "video/quicktime"]
  ].map(([path, type]) => ({ path, type, size: 1024, modifiedAt: "2026-01-01T12:00:00Z" }))`);
  await t.act("library-retry");
  await t.see(".library-doc", "PDF");
  await t.see(".library-duration", "1:24");
  await t.until(`document.querySelectorAll(".library-media img").length === 2 && workspace.thumbnails.length === 2`);
  await t.until(`document.querySelector('[data-name="Clips/Other.mov"] .library-media .icon')`);
  await t.click('[data-filter="files"]');
  await t.gone(".library-media");
  await t.click('[data-filter="media"]');
  await t.see(".library-duration", "1:24");
  equal(await t.evaluate("workspace.thumbnails.length"), 2, "thumbnail requests after filtering");
  await t.evaluate('workspace.files[1].modifiedAt = "2026-01-01T12:00:01Z"');
  await t.act("library-refresh");
  await t.until('workspace.thumbnails.length === 3');
  equal(await t.evaluate("workspace.thumbnails.at(-1)"), "Clips/Coast.mp4", "the changed video");
});

check("the desktop Library lists, previews, saves and deletes workspace files", async (t) => {
  await openWorkspaceLibrary(t);
  await t.evaluate("workspace.files = []");
  await t.act("library-retry");
  await t.see(".library .empty", "Nothing here yet");
  await t.evaluate("workspace.fill()");
  await t.act("library-refresh");
  await t.until(`${libraryRows} === "notes/plan.md,old/plan.md,cost.png"`);
  await t.click('.library-open[data-name="old/plan.md"]');
  await t.see(".dialog-file .file-text", "Content of old/plan.md");
  await t.act("save-file");
  await t.see(".toast", "Saved plan (1).md to your Downloads folder");
  equal(await t.evaluate("workspace.saved.join()"), "old/plan.md", "the saved file");
  await t.key("Escape");
  await t.gone("dialog[open]");
  await t.click('.library-open[data-name="cost.png"]');
  await t.see(".dialog-file .file-note", "Skydocked cannot show this image");
  await t.key("Escape");
  await t.gone("dialog[open]");
  await t.click('.library-more[data-name="old/plan.md"]');
  await t.pick("Delete");
  await t.see("dialog[open]", "old/plan.md will be deleted");
  await t.act("close-dialog");
  await t.gone("dialog[open]");
  equal(await t.evaluate("workspace.files.length"), 3, "files after Cancel");
  await t.click('.library-more[data-name="old/plan.md"]');
  await t.pick("Delete");
  await t.click('dialog[open] [type="submit"]');
  await t.until(`${libraryRows} === "notes/plan.md,cost.png"`);
});

check("the desktop Library keeps a long reason inside its pane", async (t) => {
  await openWorkspaceLibrary(t);
  await t.evaluate(`Object.assign(workspace, { files: [], refusal: "cannot read /" + "folder".repeat(40) })`);
  await t.act("library-retry");
  await t.see('.library [role="alert"]', "Skydocked cannot read the workspace");
  equal(await t.evaluate(`(({ scrollWidth, clientWidth }) => scrollWidth - clientWidth)(document.querySelector(".library .empty p"))`), 0, "the text past the edge");
  equal(await t.evaluate(`document.querySelector(".library .empty p").getBoundingClientRect().right <= document.querySelector("#details").getBoundingClientRect().right`), true, "the reason ends inside the pane");
});

check("the desktop Library shows the files that a turn left behind", async (t) => {
  await openWorkspaceLibrary(t);
  await t.evaluate("workspace.files = []");
  await t.act("library-retry");
  await t.see(".library .empty", "Nothing here yet");
  await t.evaluate(`workspace.tell({ seq: 1, kind: "turn_started", turnId: "turn-1", text: "Write a plan" })`);
  await t.see(".msg", "Write a plan");
  await t.evaluate(`{ workspace.fill(); workspace.tell({ seq: 2, kind: "turn_ended", turnId: "turn-1", status: "completed", reason: "" }); }`);
  await t.until(`${libraryRows} === "notes/plan.md,old/plan.md,cost.png"`);
  await t.evaluate("workspace.files = workspace.files.slice(0, 1)");
  await t.act("toggle-details");
  await t.until(`document.querySelector("#details").inert`);
  await t.act("toggle-details");
  await t.until(`${libraryRows} === "notes/plan.md"`);
});

function freshInstall() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  const openai = (configured) => ({
    provider: "openai", problem: configured ? null : "openai has no API key",
    key: { name: "OPENAI_API_KEY", configured, source: configured ? "provider-keys.enc" : null, shadowedBy: null },
    models: [], modelsProblem: null,
  });
  let hasKey = localStorage.getItem("test:key") !== null;
  const signedOut = (cli) => ({
    ...cli,
    ...(localStorage.getItem("test:signed-out") && { signedIn: false }),
    ...(localStorage.getItem("test:no-models") && { models: [] }),
  });
  const memories = () => JSON.parse(localStorage.getItem("test:memories") ?? "[]");
  let followed;
  globalThis.savedKeys = [];
  globalThis.failsOverview = localStorage.getItem("test:fails-overview") !== null;
  globalThis.overviewGate = Promise.resolve();
  globalThis.holdOverview = () => {
    globalThis.overviewGate = new Promise((resolve) => {
      globalThis.releaseOverview = resolve;
    });
  };
  const answers = {
    home_status: () => ({ kind: "local" }),
    load_documents: () => Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith("shell:")).map(([key, text]) => [key.slice(6), text])),
    save_document: ({ key, text }) => {
      if (globalThis.refusesDocuments || globalThis.refusesDocument === key) throw { kind: "refused", message: "The disk is full" };
      if (globalThis.holdsText && text.includes(globalThis.holdsText)) {
        return new Promise((_, refuse) => {
          globalThis.refuseHeld = () => refuse({ kind: "refused", message: "The disk is full" });
        });
      }
      localStorage.setItem(`shell:${key}`, text);
    },
    provider_overview: async () => {
      if (globalThis.failsOverview) throw { kind: "refused", message: "agentd did not answer" };
      await globalThis.overviewGate;
      const overview = await invoke("provider_overview");
      return { ...overview, cli: overview.cli.map(signedOut), configured: { provider: "openai", model: "gpt-sample", effort: null }, api: [openai(hasKey), { provider: "ollama", key: null, problem: null, models: [], modelsProblem: null }] };
    },
    follow: (args) => {
      if (args.botId === "chief-of-staff") followed = args.updates.id;
      return invoke("follow", args);
    },
    open_session: ({ botId, botName }) => {
      if (globalThis.refusesSessions) throw { kind: "refused", message: "agentd is not running" };
      if (localStorage.getItem("test:session")) return;
      localStorage.setItem("test:session", JSON.stringify([botId, botName]));
      const event = { seq: 1, at: new Date().toISOString(), kind: "session_created", title: botName, origin: "api" };
      [{ kind: "cleared" }, { kind: "opening", lastSeq: 1 }, { kind: "events", events: [event] }]
        .forEach((message, index) => shellCallbacks.get(followed)({ index: index + 1, message }));
    },
    list_memories: memories,
    add_memory: async ({ memory }) => {
      if (globalThis.refusesMemories) throw { kind: "refused", message: "agentd is not running" };
      const known = memories().find(({ subject, text }) => subject === memory.subject && text === memory.text);
      const added = known ?? { ...memory, id: Math.max(0, ...memories().map(({ id }) => id)) + 1, createdAt: new Date().toISOString() };
      if (!known) localStorage.setItem("test:memories", JSON.stringify([...memories(), added]));
      if (globalThis.keepsQuiet) await new Promise(() => {});
      return added;
    },
    delete_memory: ({ memoryId }) => localStorage.setItem("test:memories", JSON.stringify(memories().filter(({ id }) => id !== memoryId))),
    save_provider_key: (request) => {
      hasKey = true;
      globalThis.savedKeys.push(request);
      return openai(true);
    },
  };
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => (command in answers ? answers[command](args) : invoke(command, args));
}
/** Runs after standInShell. The conversation of the Chief of Staff gets a message that this window did not send. */
function chiefChat() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (command === "follow" && args.botId === "chief-of-staff") {
      let index = 0;
      const tell = (event) => {
        index++;
        shellCallbacks.get(args.updates.id)({
          index, message: { kind: "events", events: [{ seq: index, at: new Date().toISOString(), turnId: "quick-1", ...event }] },
        });
      };
      globalThis.chiefHears = (text) => tell({ kind: "turn_started", text });
      globalThis.chiefIsDone = () => tell({ kind: "turn_ended", status: "completed", reason: "" });
    }
    return invoke(command, args);
  };
}
const WIZARD = ".dialog-onboarding[open]";
const FLAG = "shell:onboarding_completed";
async function firstLaunch(t) {
  await beforeLoad(t, `(${standInShell})(); (${freshInstall})();`);
  await t.open(installed);
}
async function withoutProvider(t) {
  await beforeLoad(t, `localStorage.setItem("test:signed-out", "true")`);
  await firstLaunch(t);
}
async function openAccounts(t) {
  await t.see(WIZARD, "Your name");
  await t.act("onboarding-next");
  await t.see(WIZARD, "AI accounts");
}
async function closeWizard(t) {
  await t.see(WIZARD, "Welcome to Skydocked");
  await t.key("Escape");
  await t.gone(WIZARD);
}
async function listedBots(t) {
  await t.until(`document.querySelector("#sidebar [data-bot]")`);
  return t.evaluate(`[...document.querySelectorAll("#sidebar [data-bot]")].map((el) => el.dataset.bot).sort()`);
}
const savedBots = async (t, key) => JSON.parse(await stored(t, key)).value.world.bots.map(({ id }) => id).sort();
const remembered = async (t) => JSON.parse((await stored(t, "test:memories")) ?? "[]").map(({ subject, text }) => [subject, text]);
const NOTICE = "#no-provider";
const INTERVIEW = "#interview-bar";
const chosenModel = (t) => t.evaluate(`JSON.parse(localStorage.getItem("shell:skydocked")).value.view.prefs.model ?? null`);
async function sendsWith(t, text, provider) {
  await t.evaluate("sent.length = 0");
  await t.send(text);
  await t.until("sent.length === 1");
  equal(await t.evaluate("sent[0].selection?.provider ?? null"), provider, `the provider that got ${text}`);
}
/** The page that is asked while it goes away cannot answer, so only the next one counts. */
async function goes(t, action, selector) {
  await t.evaluate(`setTimeout(() => document.querySelector('[data-action="${action}"]').click()) && true`);
  for (let tries = 0; !(await has(t, selector).catch(() => false)); tries++) {
    if (tries > 100) throw new Error(`${action} did not lead to ${selector}`);
    await t.wait(50);
  }
  await t.until(`document.readyState === "complete"`);
}
const settledWithoutWizard = async (t, what) => {
  await t.until(`document.querySelector("#sidebar [data-bot]")`);
  await t.wait(400);
  equal(await has(t, WIZARD), false, what);
};

check("the desktop app opens the setup wizard until it is closed once", async (t) => {
  await firstLaunch(t);
  await t.see(WIZARD, "Welcome to Skydocked");
  equal(await t.evaluate(`document.activeElement.name`), "name", "focus");
  await t.open(installed);
  await t.see(WIZARD, "Welcome to Skydocked");
  await t.key("Escape");
  await t.gone(WIZARD);
  await t.until(`JSON.parse(localStorage.getItem(${js(FLAG)}))?.value === true`);
  await t.open(installed);
  await settledWithoutWizard(t, "wizard after it was closed");
});
check("the setup wizard stays away from a Skydocked that was used before", async (t) => {
  await t.evaluate(`Skydocked.set({ compact: true })`);
  await t.until(`localStorage.getItem("skydocked")`);
  await t.evaluate(`localStorage.setItem("shell:skydocked", localStorage.getItem("skydocked"))`);
  await firstLaunch(t);
  await settledWithoutWizard(t, "wizard for a known user");
});
check("a Skydocked from before the Chief of Staff keeps every Bot and is not interviewed", async (t) => {
  await useSkydocked(t);
  await t.evaluate(`localStorage.setItem("shell:skydocked", localStorage.getItem("skydocked"))`);
  const before = await savedBots(t, "skydocked");
  equal([before.length, before.includes("chief-of-staff")], [8, false], "the old Bots");
  await firstLaunch(t);
  await settledWithoutWizard(t, "wizard for a known user");
  equal(await listedBots(t), before, "the Bots after the update");
  equal(await has(t, INTERVIEW), false, "interview for a known user");
  await t.click('#sidebar [data-bot="tally"]');
  await t.key("U", { ctrl: true, shift: true });
  await t.until(`JSON.parse(localStorage.getItem("shell:skydocked")).value.world.bots.find(({ id }) => id === "tally").unread`);
  equal(await savedBots(t, "shell:skydocked"), before, "the saved Bots");
});
check("a new Skydocked has one Bot, which asks for the user's name and then for its own", async (t) => {
  await withoutProvider(t);
  equal(await listedBots(t), ["chief-of-staff"], "the Bots");
  await t.see("#pinned", "Chief of Staff");
  await shoot(t, "setup-1-welcome");
  await closeWizard(t);
  await t.see(".msg", "What's your name?");
  await shoot(t, "setup-2-your-name");
  await t.send("Ada Example");
  await t.see(INTERVIEW, "Question 2 of 2");
  await t.open(installed);
  await t.see(".msg", "What would you like to call me?");
  await shoot(t, "setup-3-bot-name");
  await t.send("Pip");
  await t.gone(INTERVIEW);
  await t.see("#pinned", "Pip");
  await t.see(".msg", "What can I help you with?");
  await shoot(t, "setup-4-named");
  equal(JSON.parse(await stored(t, "test:session")), ["chief-of-staff", "Pip"], "the session in agentd");
  equal(await remembered(t), [["Name", "Ada Example"]], "the memory");
  equal(await t.evaluate("sent"), [], "messages that reached agentd");
  await t.evaluate(SIGN_IN);
  await t.send("Hello");
  await t.until("sent.length === 1");
  equal(await t.evaluate("[sent[0].botName, sent[0].instructions]"), ["Pip", 'The user calls you "Pip".'], "the name that a message carries");
  await t.open(installed);
  await settledWithoutWizard(t, "wizard after the interview");
  equal([await has(t, INTERVIEW), await listedBots(t)], [false, ["chief-of-staff"]], "interview after a restart");
  await t.see("#pinned", "Pip");
  equal(await remembered(t), [["Name", "Ada Example"]], "the memory after a restart");
});
check("answers that agentd refuses go back to the composer, and the Bot keeps its name until agentd takes the new one", async (t) => {
  await firstLaunch(t);
  await closeWizard(t);
  await t.evaluate("refusesMemories = true");
  await t.send("Ada Example");
  await seesToast(t, "agentd is not running");
  equal([await composer(t), await remembered(t)], ["Ada Example", []], "the composer and the memory");
  await t.evaluate("refusesMemories = false");
  await t.key("Enter");
  await t.see(INTERVIEW, "Question 2 of 2");
  await t.evaluate("refusesSessions = true");
  await t.send("Pip");
  await t.until(`document.querySelector("#composer-input").value === "Pip"`);
  await t.see("#pinned", "Chief of Staff");
  await t.evaluate("refusesSessions = false");
  await t.key("Enter");
  await t.see("#pinned", "Pip");
  await t.gone(INTERVIEW);
});
check("a skipped interview gives the composer back and does not return", async (t) => {
  await firstLaunch(t);
  await closeWizard(t);
  await t.act("skip-interview");
  await t.gone(INTERVIEW);
  await t.send("Hello");
  await t.until("sent.length === 1");
  await t.open(installed);
  await settledWithoutWizard(t, "wizard after a skipped interview");
  equal([await has(t, INTERVIEW), await remembered(t)], [false, []], "after a restart");
});
check("an answer that was on its way when Skydocked closed is saved once and leaves the composer empty", async (t) => {
  await firstLaunch(t);
  await closeWizard(t);
  await t.evaluate("keepsQuiet = true");
  await t.send("Ada Example");
  await t.see(".msg", "Ada Example");
  await t.until(`localStorage.getItem("test:memories")`);
  equal([await composer(t), await has(t, INTERVIEW)], ["", true], "while the answer is on its way");
  await t.open(installed);
  await t.see(INTERVIEW, "Question 2 of 2");
  equal([await composer(t), await remembered(t)], ["", [["Name", "Ada Example"]]], "after a restart");
});
check("skipping the interview works while an answer is still being saved", async (t) => {
  await firstLaunch(t);
  await closeWizard(t);
  await t.evaluate("keepsQuiet = true");
  await t.send("Ada Example");
  await t.until(`localStorage.getItem("test:memories")`);
  await t.act("skip-interview");
  await t.gone(INTERVIEW);
  await t.open(installed);
  await settledWithoutWizard(t, "wizard after a skipped interview");
  equal([await has(t, INTERVIEW), await remembered(t)], [false, [["Name", "Ada Example"]]], "after a restart");
});
check("saved preferences without saved Bots do not bring the sample Bots back", async (t) => {
  await useSkydocked(t);
  await t.evaluate(`{ const { value: { world: _world, ...value }, ...rest } = JSON.parse(localStorage.getItem("skydocked")); localStorage.setItem("shell:skydocked", JSON.stringify({ ...rest, value })); }`);
  await firstLaunch(t);
  await settledWithoutWizard(t, "wizard for a known user");
  equal(await listedBots(t), ["chief-of-staff"], "the Bots");
});
check("a notice leads to setup until a provider is set up", async (t) => {
  await withoutProvider(t);
  await closeWizard(t);
  await t.see(NOTICE, "Connect an AI account to get answers");
  await t.until(`localStorage.getItem("shell:skydocked")`);
  equal(await chosenModel(t), null, "a model that nobody chose");
  await t.act("open-providers");
  await t.see(`${WIZARD} .onboarding-status[data-setup="needed"]`, "Sign in to use it.");
  await t.evaluate(`localStorage.removeItem("test:signed-out")`);
  await t.key("Escape");
  await t.gone("dialog[open]");
  await t.evaluate(`window.dispatchEvent(new Event("focus"))`);
  await t.gone(NOTICE);
});
check("the notice comes when the user returns to a Skydocked whose CLI signed out", async (t) => {
  await firstLaunch(t);
  await closeWizard(t);
  await t.wait(300);
  equal(await has(t, NOTICE), false, "notice with a signed-in CLI");
  await t.evaluate(`{ localStorage.setItem("test:signed-out", "true"); window.dispatchEvent(new Event("focus")); }`);
  await t.see(NOTICE, "Connect an AI account to get answers");
});
check("an answer that the disk refuses goes back to the composer and not to the memory", async (t) => {
  await firstLaunch(t);
  await closeWizard(t);
  await t.see(INTERVIEW, "Question 1 of 2");
  await t.evaluate("refusesDocuments = true");
  await t.send("Ada Example");
  await seesToast(t, "Skydocked could not save your answer on this computer");
  equal([await composer(t), await remembered(t)], ["Ada Example", []], "the composer and the memory");
  await t.see(INTERVIEW, "Question 1 of 2");
  await t.evaluate("refusesDocuments = false");
  await t.key("Enter");
  await t.see(INTERVIEW, "Question 2 of 2");
  equal(await remembered(t), [["Name", "Ada Example"]], "the memory");
});
const askedForBotName = async (t) => {
  await firstLaunch(t);
  await closeWizard(t);
  await t.send("Ada Example");
  await t.see(INTERVIEW, "Question 2 of 2");
};
check("a name that the disk refuses goes back to the composer, and agentd gets only the name that is saved", async (t) => {
  await askedForBotName(t);
  await t.evaluate(`refusesDocument = "skydocked"`);
  await t.send("Pip");
  await seesToast(t, "Skydocked could not save the name on this computer");
  equal([await composer(t), await stored(t, "test:session")], ["Pip", null], "the composer and the session in agentd");
  await t.see(INTERVIEW, "Question 2 of 2");
  await t.see("#pinned", "Chief of Staff");
  await t.evaluate("refusesDocument = undefined");
  await t.evaluate(`document.querySelector("#composer-input").select()`);
  await t.type("Marlow");
  await t.key("Enter");
  await t.gone(INTERVIEW);
  equal(JSON.parse(await stored(t, "test:session")), ["chief-of-staff", "Marlow"], "the session in agentd");
  await t.open(installed);
  await settledWithoutWizard(t, "wizard after the interview");
  await t.see("#pinned", "Marlow");
});
check("a message after a skip waits until the disk has answered about the name", async (t) => {
  await askedForBotName(t);
  await t.evaluate(`holdsText = '"name":"Pip"'`);
  await t.send("Pip");
  await t.until("globalThis.refuseHeld !== undefined");
  await t.act("skip-interview");
  await t.gone(INTERVIEW);
  await t.send("Hello");
  await t.wait(300);
  equal([await composer(t), await t.evaluate("sent.length")], ["Hello", 0], "while the disk is busy");
  await t.evaluate("{ holdsText = undefined; refuseHeld(); }");
  await t.until(`document.querySelector("#composer-input").value === "Pip\\nHello"`);
  await t.see("#pinned", "Chief of Staff");
  await t.key("Enter");
  await t.until("sent.length === 1");
  equal(await t.evaluate("[sent[0].botName, sent[0].text]"), ["Chief of Staff", "Pip\nHello"], "the message");
});
check("a user who skips the name after agentd refused it keeps the Chief of Staff", async (t) => {
  await askedForBotName(t);
  await t.evaluate("refusesSessions = true");
  await t.send("Pip");
  await seesToast(t, "agentd is not running");
  await t.see("#pinned", "Chief of Staff");
  await t.act("skip-interview");
  await t.gone(INTERVIEW);
  await t.open(installed);
  await settledWithoutWizard(t, "wizard after the interview");
  await t.see("#pinned", "Chief of Staff");
  equal(await stored(t, "test:session"), null, "the session in agentd");
});
check("a new Skydocked in a browser keeps the interview's answers after a reload and shows the notice", async (t) => {
  const plain = new URL("/", t.url).href;
  await t.evaluate(`localStorage.clear()`);
  await t.open(plain);
  await t.see(NOTICE, "Connect an AI account to get answers");
  await t.see(".msg", "What's your name?");
  equal(await has(t, ".msg .msg-actions"), false, "controls on a line of the interview");
  await t.send("Ada Example");
  await t.see(INTERVIEW, "Question 2 of 2");
  await t.open(plain);
  await t.see(".msg", "What would you like to call me?");
  await openMemory(t, "Ada Example");
  await factsBecome(t, ["Ada Example"]);
});
check("a signed-in CLI is used at once, without a notice", async (t) => {
  await firstLaunch(t);
  await closeWizard(t);
  await t.act("skip-interview");
  await t.send("Hello");
  await t.until("sent.length === 1");
  equal((await t.evaluate("sent[0].selection")).provider, "claude-cli", "the provider");
  equal(await has(t, NOTICE), false, "notice");
});
check("a signed-in CLI that lists no model leaves the notice", async (t) => {
  await t.evaluate(`localStorage.setItem("test:no-models", "true")`);
  await firstLaunch(t);
  await closeWizard(t);
  await t.see(NOTICE, "Connect an AI account to get answers");
});
check("a new Skydocked follows the providers until the user picks a model", async (t) => {
  await t.evaluate(`localStorage.setItem("test:key", "true"); localStorage.setItem("test:signed-out", "true")`);
  await firstLaunch(t);
  await closeWizard(t);
  await t.act("skip-interview");
  await sendsWith(t, "Hello", null);
  await t.evaluate(`localStorage.removeItem("test:key"); localStorage.removeItem("test:signed-out")`);
  await t.open(installed);
  await settledWithoutWizard(t, "wizard after a restart");
  await sendsWith(t, "Hello again", "claude-cli");
  equal(await chosenModel(t), null, "a model that nobody chose");
  await openPicker(t);
  await press(t, '[data-shelf="anthropic"]');
  await press(t, model("claude-cli:sonnet"));
  await t.until(`JSON.parse(localStorage.getItem("shell:skydocked")).value.view.prefs.model?.model === "sonnet"`);
  await t.evaluate(`localStorage.setItem("test:key", "true")`);
  await t.open(installed);
  await settledWithoutWizard(t, "wizard after a choice");
  await sendsWith(t, "And now", "claude-cli");
});
check("a Bot's own model comes before the one that a new Skydocked picks, and after the one that the user picks", async (t) => {
  await firstLaunch(t);
  await closeWizard(t);
  await t.act("skip-interview");
  await sendsWith(t, "Hello", "claude-cli");
  await t.evaluate(`{
    const saved = JSON.parse(localStorage.getItem("shell:skydocked"));
    saved.value.world.bots[0].selection = { provider: "gemini", model: "gemini-sample" };
    localStorage.setItem("shell:skydocked", JSON.stringify(saved));
  }`);
  await t.open(installed);
  await settledWithoutWizard(t, "wizard after a restart");
  await sendsWith(t, "Hello again", "gemini");
  await openPicker(t);
  await press(t, '[data-shelf="anthropic"]');
  await press(t, model("claude-cli:sonnet"));
  await sendsWith(t, "And now", "claude-cli");
});
check("Start over in a Skydocked from before the Chief of Staff lets the Chief use a signed-in CLI", async (t) => {
  await useSkydocked(t);
  await t.evaluate(`localStorage.setItem("shell:skydocked", localStorage.getItem("skydocked"))`);
  await firstLaunch(t);
  await settledWithoutWizard(t, "wizard for a known user");
  await sendsWith(t, "Hello", null);
  await askForReset(t, "Start over", "Start over?");
  await t.click('.dialog-small [type="submit"]');
  await t.gone(".dialog-small");
  await t.key("Escape");
  await t.gone("dialog[open]");
  equal(await listedBots(t), ["chief-of-staff"], "the Bots");
  await sendsWith(t, "Hello again", "claude-cli");
});
check("Quick Chat sends to a CLI that signed in after the notice showed", async (t) => {
  await withoutProvider(t);
  await closeWizard(t);
  await t.act("skip-interview");
  await t.gone(INTERVIEW);
  await t.until(`JSON.parse(localStorage.getItem("shell:skydocked")).value.world`);
  await t.open(`${page}?theme=dark&quick=panel`);
  await t.see(NOTICE, "Connect an AI account to get answers");
  await t.evaluate(`localStorage.removeItem("test:signed-out")`);
  await sendsWith(t, "Hello", "claude-cli");
  await t.gone(NOTICE);
});
check("every Quick Chat window has room for the notice", async (t) => {
  await withoutProvider(t);
  await closeWizard(t);
  await t.see(INTERVIEW, "Question 1 of 2");
  const windows = { palette: [680, 420], panel: [400, 680], card: [380, 460], strip: [920, 220] };
  for (const [layout, [width, height]] of Object.entries(windows)) {
    await t.call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await t.open(`${page}?theme=dark&quick=${layout}`);
    await t.see(`.quick.is-${layout} ${NOTICE}`, "Open Provider settings");
    const hidden = `["#no-provider", "#composer-input"].filter((part) => { const box = document.querySelector(part).getBoundingClientRect(); return box.top < 0 || box.left < 0 || box.right > innerWidth || box.bottom > innerHeight; })`;
    equal(await t.evaluate(hidden), [], `parts outside ${layout}`);
  }
});
check("a message from another window ends the interview, and the next text goes to the Bot", async (t) => {
  await beforeLoad(t, `(${standInShell})(); (${freshInstall})(); (${chiefChat})();`);
  await t.open(installed);
  await closeWizard(t);
  await t.see(INTERVIEW, "Question 1 of 2");
  await t.evaluate(`chiefHears("Hello from Quick Chat")`);
  await t.see(".msg", "Hello from Quick Chat");
  await t.gone(INTERVIEW);
  await t.send("What is on today?");
  await t.until("sent.length === 1");
  await t.open(installed);
  await settledWithoutWizard(t, "wizard after a restart");
  equal([await has(t, INTERVIEW), await remembered(t)], [false, []], "after a restart");
});
check("the interview goes on after Skydocked lost and found its connection", async (t) => {
  await beforeLoad(t, `(${standInShell})(); (${freshInstall})(); (${agentdSwitch})();`);
  await t.open(installed);
  await closeWizard(t);
  await t.see(INTERVIEW, "Question 1 of 2");
  await t.evaluate(`setAgentd({ state: "unavailable", reason: "agentd stopped." })`);
  await t.see("#chat", "Skydocked is not connected");
  await t.evaluate(`setAgentd({ state: "connected", url: "http://127.0.0.1" })`);
  await t.send("Ada Example");
  await t.see(INTERVIEW, "Question 2 of 2");
  equal(await remembered(t), [["Name", "Ada Example"]], "the memory");
});
const FIRST = ".msg:has([data-action=reply])";
const SIGN_IN = `localStorage.removeItem("test:signed-out")`;
const HELD = "Not sent. Set up a provider in Provider settings first.";
/** A Chief of Staff who heard "First" and has no provider, so every message waits for a look at the providers. */
async function waitsForProviders(t) {
  await beforeLoad(t, `localStorage.setItem("test:signed-out", "true"); (${standInShell})(); (${freshInstall})(); (${chiefChat})();`);
  await t.open(installed);
  await closeWizard(t);
  await t.see(NOTICE, "Connect an AI account to get answers");
  await t.evaluate(`{ chiefHears("First"); chiefIsDone(); }`);
  await t.see(".msg", "First");
  await t.gone(INTERVIEW);
  await t.evaluate("holdOverview()");
}
check("a message that waits for the providers never takes a reply that was chosen later", async (t) => {
  await waitsForProviders(t);
  await t.send("Hello");
  await t.evaluate(`document.querySelector('${FIRST} [data-action="reply"]').click()`);
  await t.until(`document.querySelector('[data-action="reply-cancel"]')`);
  await t.evaluate("releaseOverview()");
  await t.wait(300);
  equal([await t.evaluate("sent.length"), await composer(t)], [0, "Hello"], "while the message changed");
  await t.evaluate(SIGN_IN);
  await t.key("Enter");
  await t.until("sent.length === 1");
});
check("Send again twice while Skydocked looks at the providers sends once", async (t) => {
  await waitsForProviders(t);
  for (let times = 0; times < 2; times++) {
    await t.click(FIRST, "right");
    await t.pick("Send again");
  }
  await t.evaluate(SIGN_IN);
  await t.evaluate("releaseOverview()");
  await t.until("sent.length > 0");
  await t.wait(300);
  equal(await t.evaluate("sent.length"), 1, "messages that reached agentd");
});
check("a message that is sent at once replaces the one that waited for the providers", async (t) => {
  await waitsForProviders(t);
  await t.click(FIRST, "right");
  await t.pick("Send again");
  await t.act("model-picker");
  await press(t, '[data-shelf="anthropic"]');
  await press(t, model("claude-cli:sonnet"));
  await t.click(FIRST, "right");
  await t.pick("Send again");
  await t.until("sent.length === 1");
  await t.evaluate("releaseOverview()");
  await t.wait(300);
  equal(await t.evaluate("sent.length"), 1, "messages that reached agentd");
});
check("a message without a provider stays in the composer until a provider is set up", async (t) => {
  await withoutProvider(t);
  await closeWizard(t);
  await t.act("skip-interview");
  await t.gone(INTERVIEW);
  await t.see(NOTICE, "Connect an AI account to get answers");
  await t.send("Hello");
  await seesToast(t, HELD);
  equal([await t.evaluate("sent"), await composer(t)], [[], "Hello"], "messages that reached agentd, and the composer");
  await t.evaluate(SIGN_IN);
  await t.key("Enter");
  await t.until("sent.length === 1");
  equal([await t.evaluate("sent[0].selection.provider"), await composer(t)], ["claude-cli", ""], "the provider, and the composer");
});
check("Send again without a provider sends nothing", async (t) => {
  await waitsForProviders(t);
  await t.evaluate("releaseOverview()");
  await t.click(FIRST, "right");
  await t.pick("Send again");
  await seesToast(t, HELD);
  equal(await t.evaluate("sent"), [], "messages that reached agentd");
});
check("a message goes out when Skydocked can no longer look at the providers", async (t) => {
  await waitsForProviders(t);
  await t.evaluate("releaseOverview()");
  await t.evaluate("failsOverview = true");
  await t.send("Hello");
  await t.until("sent.length === 1");
  equal(await composer(t), "", "the composer");
});
check("every Quick Chat window keeps a message that has no provider", async (t) => {
  await withoutProvider(t);
  await closeWizard(t);
  await t.act("skip-interview");
  await t.gone(INTERVIEW);
  await t.until(`JSON.parse(localStorage.getItem("shell:skydocked")).value.world`);
  for (const layout of ["palette", "panel", "card", "strip"]) {
    await t.open(`${page}?theme=dark&quick=${layout}`);
    await t.see(NOTICE, "Connect an AI account to get answers");
    await t.send("Hello");
    await seesToast(t, HELD);
    equal([await t.evaluate("sent"), await composer(t)], [[], "Hello"], `messages that reached agentd, and the composer of ${layout}`);
    await t.evaluate(`document.getElementById("composer-input").select()`);
  }
});
check("a new Skydocked in a browser gives no simulated reply without a provider", async (t) => {
  await t.evaluate(`localStorage.clear()`);
  await t.open(new URL("/", t.url).href);
  await t.see(NOTICE, "Connect an AI account to get answers");
  await t.act("skip-interview");
  await t.gone(INTERVIEW);
  await t.send("Hello");
  await seesToast(t, HELD);
  await t.wait(1500);
  equal([await composer(t), await has(t, FIRST)], ["Hello", false], "the composer, and messages in the chat");
});
/** Runs after freshInstall. The captured screen is one pixel, and every question about it is recorded. */
function capturedScreen() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  globalThis.asked = [];
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (command === "captured_picture") return Uint8Array.from(atob(pixel), (byte) => byte.charCodeAt(0)).buffer;
    if (command === "ask_about_screen") return void globalThis.asked.push(args.question);
    return invoke(command, args);
  };
}
check("Point & Chat asks nothing until a provider is set up", async (t) => {
  await withoutProvider(t);
  await closeWizard(t);
  await t.until(`JSON.parse(localStorage.getItem("shell:skydocked")).value.view.prefs.picksModel`);
  await beforeLoad(t, `(${capturedScreen})();`);
  await t.open(`${page}?theme=dark&point=screen`);
  await t.see(".pac", "");
  await t.type("Where do I export?");
  await t.key("Enter");
  await t.see(".pac-trouble", HELD);
  equal(await t.evaluate("asked"), [], "questions that reached agentd");
  await t.evaluate(SIGN_IN);
  await t.click('[aria-label="Question about your screen"]');
  await t.key("Enter");
  await t.until("asked.length > 0");
  equal(await t.evaluate("asked[0].selection.provider"), "claude-cli", "the provider");
});
check("coming back to Skydocked looks at the providers again after the first look failed", async (t) => {
  await t.evaluate(`localStorage.setItem("test:fails-overview", "true")`);
  await withoutProvider(t);
  await closeWizard(t);
  equal(await has(t, NOTICE), false, "notice before anything is known");
  await t.evaluate(`failsOverview = false; window.dispatchEvent(new Event("focus"))`);
  await t.see(NOTICE, "Connect an AI account to get answers");
});
function quickSwitch() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => {
    const tell = () => shellCallbacks.get(args.handler)({ event: args.event, id: 1, payload: null });
    if (command === "plugin:event|listen" && args.event === "quick-chat-opened") globalThis.openQuickChat = tell;
    if (command === "plugin:event|listen" && args.event === "provider-settings-opened") globalThis.openProviderSettings = tell;
    if (command === "open_provider_settings") return void (globalThis.askedForSettings = true);
    return invoke(command, args);
  };
}
check("Quick Chat looks at the providers each time it opens", async (t) => {
  await beforeLoad(t, `(${standInShell})(); (${freshInstall})(); (${quickSwitch})();`);
  await t.open(installed);
  await closeWizard(t);
  await t.act("skip-interview");
  await t.until(`JSON.parse(localStorage.getItem("shell:skydocked")).value.world`);
  await t.open(`${page}?theme=dark&quick=panel`);
  await t.until(`document.querySelector("#composer-input") && globalThis.openQuickChat`);
  await t.wait(300);
  equal(await has(t, NOTICE), false, "notice with a signed-in CLI");
  await t.evaluate(`{ localStorage.setItem("test:signed-out", "true"); openQuickChat(); }`);
  await t.see(NOTICE, "Connect an AI account to get answers");
});
check("the notice in Quick Chat leads to the Provider settings of the main window", async (t) => {
  await withoutProvider(t);
  await closeWizard(t);
  await t.until(`JSON.parse(localStorage.getItem("shell:skydocked")).value.world`);
  await beforeLoad(t, `(${quickSwitch})();`);
  await t.open(`${page}?theme=dark&quick=panel`);
  await t.act("open-providers");
  await t.until("globalThis.askedForSettings");
  await t.open(installed);
  await t.see(NOTICE, "Connect an AI account to get answers");
  await t.until("globalThis.openProviderSettings");
  for (let times = 0; times < 2; times++) {
    await t.evaluate("openProviderSettings()");
    await t.see(`${OPEN_DIALOG} h2`, "Providers");
  }
  equal(await t.evaluate(`document.querySelectorAll("dialog[open]").length`), 1, "open dialogs");
});
check("the setup wizard connects a signed-in CLI, and the next message uses it", async (t) => {
  await firstLaunch(t);
  await openAccounts(t);
  await t.see(`${WIZARD} .onboarding-status`, "Ready to chat");
  await t.see(`${WIZARD} .onboarding-status`, "Opus");
  await t.see(`${WIZARD} [data-provider="claude-cli"] .provider-chip`, "In use");
  await t.act("onboarding-done");
  await t.gone(WIZARD);
  equal(await t.evaluate("document.activeElement.id"), "composer-input", "focus");
  await t.type("Hello");
  await t.key("Enter");
  await t.until("sent.length === 1");
  equal(await t.evaluate("sent[0].selection"), { provider: "claude-cli", model: "opus", effort: "medium" }, "the choice sent");
});
check("the setup wizard saves an API key, uses it and never keeps it", async (t) => {
  await firstLaunch(t);
  await openAccounts(t);
  await press(t, `${WIZARD} .onboarding-more:has(input[name="key"]) > summary`);
  await press(t, `${WIZARD} input[name="key"]`);
  await t.type("fake-key-for-tests-only");
  await t.key("Enter");
  await t.see(`${WIZARD} .onboarding-status`, "Ready to chat");
  await t.see(`${WIZARD} .onboarding-status`, "gpt-sample");
  equal(await t.evaluate("savedKeys"), [{ provider: "openai", value: "fake-key-for-tests-only" }], "the saved key");
  equal(await t.evaluate(`JSON.stringify({ ...localStorage }).includes("fake-key") || document.documentElement.innerHTML.includes("fake-key-for-tests-only")`), false, "the key is still here");
});
check("the setup wizard says so when no model is ready", async (t) => {
  await withoutProvider(t);
  await openAccounts(t);
  await t.see(WIZARD, "Use an API key instead");
  await t.see(`${WIZARD} .onboarding-status[data-setup="needed"]`, "Sign in to use it");
  await t.see(`${WIZARD} [data-action="onboarding-done"]`, "Set up later");
});
check("one click opens the offline demo, which answers without agentd and leads back to setup", async (t) => {
  await firstLaunch(t);
  await t.open(`${installed}&account=3`);
  await t.see(WIZARD, "Welcome to Skydocked");
  await goes(t, "start-demo", ".demo-bar");
  equal(await has(t, WIZARD), false, "wizard over the demo");
  const saved = await stored(t, "shell:skydocked");
  await t.send("Hello there");
  await t.until(`Skydocked.messages().at(-1).from === "bot" && Skydocked.messages().at(-2).md === "Hello there"`, 6000);
  equal(await t.evaluate("sent"), [], "messages that reached agentd");
  equal(await stored(t, "shell:skydocked"), saved, "the conversations outside the demo");
  await goes(t, "leave-demo", WIZARD);
  await t.see(WIZARD, "Welcome to Skydocked");
  equal(await has(t, ".demo-bar"), false, "demo after leaving it");
  equal(await t.evaluate(`new URLSearchParams(location.search).get("account")`), "3", "the account after the demo");
  equal(JSON.parse(await stored(t, FLAG)).value, false, "whether a look at the demo finished the setup");
});
/** Runs after freshInstall. It answers with a report or a failure, keeps the login entry over a reload, and records the clipboard and every request that leaves the page. */
function desktopSettings() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  const openAtLogin = () => JSON.parse(localStorage.getItem("login-entry") ?? "false");
  Object.assign(globalThis, { report: '{ "daemon": { "state": "stopped" } }', trouble: null, clipboard: [], left: [] });
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (command === "desktop_status") return { ...(await invoke(command, args)), openAtLogin: openAtLogin() };
    if (command === "set_open_at_login") {
      if (globalThis.trouble) throw { kind: "storage", message: globalThis.trouble };
      return localStorage.setItem("login-entry", JSON.stringify(args.on));
    }
    if (command !== "collect_diagnostics") return invoke(command, args);
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (globalThis.trouble) throw { kind: "refused", message: globalThis.trouble };
    return globalThis.report;
  };
  navigator.clipboard.write = async ([item]) => {
    if (!navigator.userActivation.isActive || globalThis.blocked) throw new Error("blocked");
    globalThis.clipboard.push(await (await item.getType("text/plain")).text());
  };
  for (const name of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource"]) {
    globalThis[name] = function (...request) {
      globalThis.left.push([name, String(request[0])]);
      throw new Error("offline");
    };
  }
  navigator.sendBeacon = (url) => globalThis.left.push(["sendBeacon", String(url)]) > 0;
}
const TELEMETRY = `${OPEN_DIALOG} [data-toggle="telemetry"]`;
const savedTelemetry = async (t) => JSON.parse((await stored(t, "shell:skydocked")) ?? "null")?.value.view.prefs.telemetryId ?? null;
async function openDesktopSettings(t) {
  await t.open(installed);
  await t.until(`document.querySelector("#sidebar [data-bot]")`);
  await t.key(",", { ctrl: true });
  await t.until(`document.querySelector(${js(TELEMETRY)})`);
}
async function desktopApp(t) {
  await beforeLoad(t, `localStorage.setItem("shell:onboarding_completed", '{"version":1,"value":true}'); (${standInShell})(); (${freshInstall})(); (${desktopSettings})();`);
  await openDesktopSettings(t);
}

check("Copy Redacted Diagnostics copies the report of agentd and nothing else", async (t) => {
  await desktopApp(t);
  await t.act("copy-diagnostics");
  await t.until(`document.querySelector('[data-action="copy-diagnostics"]').disabled`);
  await seesToast(t, "Copied redacted diagnostics");
  equal(await t.evaluate("clipboard"), [await t.evaluate("report")], "the clipboard");
  await t.until(`!document.querySelector('[data-action="copy-diagnostics"]').disabled`);
});
check("a report that cannot be collected or copied says why and claims no success", async (t) => {
  await desktopApp(t);
  await t.evaluate(`trouble = "agentd gave no report"`);
  await t.act("copy-diagnostics");
  await seesToast(t, "Diagnostics could not be collected: agentd gave no report");
  await t.until(`!document.querySelector('[data-action="copy-diagnostics"]').disabled`);
  await t.evaluate(`trouble = null; blocked = true`);
  await t.act("copy-diagnostics");
  await seesToast(t, "The clipboard isn't available here");
  equal(await t.evaluate("clipboard"), [], "the clipboard");
});
check("crash and health reports are off until the user turns them on, and the choice survives a reload", async (t) => {
  await desktopApp(t);
  const position = () => t.evaluate(`document.querySelector(${js(TELEMETRY)}).ariaChecked`);
  equal([await position(), await savedTelemetry(t)], ["false", null], "the first launch");
  await press(t, TELEMETRY);
  await t.until(`JSON.parse(localStorage.getItem("shell:skydocked"))?.value.view.prefs.telemetryId`);
  const id = await savedTelemetry(t);
  equal(await t.evaluate("left"), [], "requests that left the page while reports are on");
  await openDesktopSettings(t);
  equal([await position(), await savedTelemetry(t)], ["true", id], "after turning them on");
  await press(t, TELEMETRY);
  await t.until(`!localStorage.getItem("shell:skydocked").includes("telemetryId")`);
  await openDesktopSettings(t);
  equal(await position(), "false", "after turning them off");
  equal(await t.evaluate("left"), [], "requests that left the page while reports are off");
});

/** Runs after freshInstall. check_for_update answers with `release` or throws `refusal`. install_update reports half the download, then waits for finishInstall() and throws `installTrouble`. */
function updaterShell() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  Object.assign(globalThis, { release: null, refusal: null, installTrouble: null, checked: [], installs: [] });
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (command === "installed_version") return "0.2.0";
    if (command === "check_for_update") {
      globalThis.checked.push(args.channel);
      if (globalThis.refusal) throw globalThis.refusal;
      return globalThis.release;
    }
    if (command !== "install_update") return invoke(command, args);
    globalThis.installs.push([args.channel, args.version]);
    globalThis.shellCallbacks.get(args.progress.id)({ index: 0, message: { done: 512, total: 1024 } });
    await new Promise((resolve) => (globalThis.finishInstall = resolve));
    throw globalThis.installTrouble;
  };
}
const RELEASE = { version: "0.3.0", date: "2026-12-20T10:00:00Z", notes: "Faster start.\n\n- The tray remembers its place\n- <img src=x onerror=alert(1)> stays text" };
async function openUpdates(t) {
  await t.open(installed);
  await t.until(`document.querySelector("#sidebar [data-bot]")`);
  await t.key(",", { ctrl: true });
  await t.see(OPEN_DIALOG, "Installed version");
}
async function updatesApp(t) {
  await beforeLoad(t, `localStorage.setItem("shell:onboarding_completed", '{"version":1,"value":true}'); (${standInShell})(); (${freshInstall})(); (${updaterShell})();`);
  await openUpdates(t);
}
const channelShown = (t) => t.evaluate(`document.querySelector('[data-pick="update-channel"]').innerText.trim()`);

check("the sidebar offers only an available desktop update and opens its details without installing", async (t) => {
  const button = '[data-action="open-update"]';
  equal(await has(t, '[aria-label="Update ready"]'), false, "no release in the demo");
  await updatesApp(t);
  equal(await has(t, button), false, "before checking");
  await t.act("check-for-update");
  await t.see(OPEN_DIALOG, "Skydocked is up to date");
  equal(await has(t, button), false, "already current");
  await t.evaluate(`release = ${js(RELEASE)}`);
  await t.act("check-for-update");
  await t.see(OPEN_DIALOG, "Skydocked 0.3.0 is available");
  await t.key("Escape");
  await dialogsGone(t);
  await t.act("open-update");
  await t.see(OPEN_DIALOG, "Skydocked 0.3.0 is available");
  equal(await t.evaluate("installs"), [], "review before install");
  await t.select("Channel", "Nightly");
  equal(await has(t, button), false, "the offer belonged to another channel");
});

check("the desktop Updates section shows the installed version and keeps the chosen channel", async (t) => {
  await updatesApp(t);
  await t.see(OPEN_DIALOG, "0.2.0");
  equal(await channelShown(t), "Stable", "the first channel");
  await t.select("Channel", "Nightly");
  await t.until(`localStorage.getItem("shell:update_channel")?.includes("nightly")`);
  await openUpdates(t);
  equal(await channelShown(t), "Nightly", "the channel after a restart");
  await t.evaluate(`release = ${js(RELEASE)}`);
  await t.act("check-for-update");
  await t.see(OPEN_DIALOG, "Skydocked 0.3.0 is available");
  equal(await t.evaluate("checked"), ["nightly"], "the channels that were checked");
});
check("an available update shows its notes as text and installs with progress, and a refused one says why", async (t) => {
  await updatesApp(t);
  await t.act("check-for-update");
  await t.see(OPEN_DIALOG, "Skydocked is up to date");
  await t.evaluate(`release = ${js(RELEASE)}`);
  await t.act("check-for-update");
  await t.see(OPEN_DIALOG, "Skydocked 0.3.0 is available");
  await t.see(".update-notes", "<img src=x onerror=alert(1)> stays text");
  equal(await has(t, ".update-notes img"), false, "markup in the notes");
  await t.act("install-update");
  await t.see(OPEN_DIALOG, "Downloaded 50%");
  equal(await t.evaluate("installs"), [["stable", "0.3.0"]], "the installs");
  await t.evaluate(`installTrouble = { kind: "signature", message: "InvalidSignature" }; finishInstall()`);
  await t.see('.update-trouble[role="alert"]', "signature did not verify. Nothing was installed.");
});
check("an update check that fails says why", async (t) => {
  await updatesApp(t);
  await t.select("Channel", "Nightly");
  await t.evaluate(`refusal = { kind: "unpublished", message: "Could not fetch a valid release JSON from the remote" }`);
  await t.act("check-for-update");
  await t.see('.update-trouble[role="alert"]', "No nightly release has been published yet.");
  await t.evaluate(`refusal = { kind: "offline", message: "error sending request" }`);
  await t.act("check-for-update");
  await t.see(".update-trouble", "Skydocked cannot reach the release server.");
  await t.evaluate(`refusal = { kind: "unconfigured", message: "this build has no public key for update signatures" }`);
  await t.act("check-for-update");
  await t.see(".update-trouble", "without the key that verifies them");
  equal(await has(t, '[data-action="open-update"]'), false, "a failed check has no offer");
});
check("the browser build says that updates apply only to the desktop app", async (t) => {
  await t.key(",", { ctrl: true });
  await t.see(OPEN_DIALOG, "Updates apply only to the desktop app.");
  equal(await has(t, '[data-action="check-for-update"]'), false, "a check button in the browser");
});

const COMPUTER = ".dialog-computer[open]";
const runningReport = () => ({
  skydockedVersion: "0.2.0", nodeVersion: "v24.24.0",
  os: { platform: "linux", name: "Debian GNU/Linux 13 (trixie)", kernel: "6.6.87.2-microsoft-standard-WSL2", arch: "x64" },
  bwrap: { available: true, version: "0.11.0" },
  daemon: { home: "~/.agentd", state: "running", url: "http://127.0.0.1:7717", workspace: "~/.agentd/workspace", config: "readable", provider: "claude-cli" },
  log: { entries: [{ time: new Date(Date.now() - 3_900_000).toISOString(), level: "info", message: "daemon started" }] },
});
/** Runs after standInShell. It answers desktop_status with the link in `agentd`, collect_diagnostics with `report` or `trouble`, and desktopChanged() tells the page that the link changed. */
function computerShell(report, agentd) {
  const { invoke, transformCallback } = globalThis.__TAURI_INTERNALS__;
  const handlers = new Map();
  Object.assign(globalThis, { report, agentd, trouble: null, collected: 0, clipboard: [], desktopChanged: () => {} });
  globalThis.__TAURI_INTERNALS__.transformCallback = (run) => {
    const id = transformCallback(run);
    handlers.set(id, run);
    return id;
  };
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (command === "plugin:event|listen" && args.event === "desktop-changed") globalThis.desktopChanged = () => handlers.get(args.handler)({ event: args.event, id: 0, payload: null });
    if (command === "desktop_status") return { ...(await invoke(command, args)), agentd: globalThis.agentd };
    if (command !== "collect_diagnostics") return invoke(command, args);
    globalThis.collected += 1;
    if (globalThis.trouble) throw { kind: "refused", message: globalThis.trouble };
    return JSON.stringify(globalThis.report);
  };
  navigator.clipboard.write = async ([item]) => globalThis.clipboard.push(await (await item.getType("text/plain")).text());
}
const CONNECTED = { state: "connected", url: "http://127.0.0.1:7717" };
const UNAVAILABLE = { state: "unavailable", reason: "agentd stopped" };
const textOf = (t, selector) => t.evaluate(`document.querySelector(${js(selector)}).innerText`);
function reportShell(enabled, slow, unavailable) {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  globalThis.reports = [];
  globalThis.lookups = [];
  globalThis.outcome = { status: "sent", number: 42 };
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (slow && command === "collect_diagnostics") await new Promise((resolve) => { globalThis.finishChecks = resolve; });
    if (command === "bug_reporting_enabled") return enabled;
    if (command === "problem_report") return "System\nSkydocked: 0.2.0\n\nLog\nmeeting failed step=opening\n";
    if (command === "debug_logging") return globalThis.debugMode ?? false;
    if (command === "set_debug_logging") {
      if (globalThis.refusesDebug) throw "the disk is full";
      globalThis.debugMode = args.on;
      return null;
    }
    if (command === "installed_version") return unavailable ? "" : "0.2.0";
    if (command === "collect_diagnostics" && unavailable) throw { kind: "refused", message: "private path" };
    if (command === "submit_bug_report") {
      globalThis.reports.push(args.report);
      return globalThis.outcome;
    }
    if (command === "bug_report_status") {
      globalThis.lookups.push(args.number);
      return "closed";
    }
    return invoke(command, args);
  };
}

async function openAbout(t) {
  await t.act("account-menu");
  await t.pick("More");
  await t.pick("About Skydocked");
  await t.see(".dialog-about", "Report a bug");
}

async function openReport(t, { enabled = true, slow = false, unavailable = false } = {}) {
  const report = runningReport();
  report.log.entries.push({ level: "error", message: "personal conversation", error: "token=private" });
  await beforeLoad(t, `
    localStorage.setItem("shell:onboarding_completed", '{"version":1,"value":true}');
    (${standInShell})(); (${freshInstall})(); (${computerShell})(${js(report)}, ${js(CONNECTED)}); (${reportShell})(${enabled}, ${slow}, ${unavailable});
  `);
  await t.open(installed);
  await openAbout(t);
  await t.act("report-bug");
  await t.see(".dialog-report", slow ? "Checking this device" : unavailable ? "Diagnostics are unavailable" : "Recent errors: 1");
}

async function reopenReport(t) {
  await t.until('!document.querySelector(".dialog-report")');
  await t.act("report-bug");
}

const postReport = (t) => t.click('.dialog-report [type="submit"]');
check("bug report previews safe details, posts once and keeps only an issue number through a reload", async (t) => {
  await openReport(t);
  equal(await t.evaluate("reports.length"), 0, "posts before consent");
  equal(await has(t, '.dialog-report [type="submit"]:disabled'), true, "empty report blocked");
  await fill(t, "description", "The tray icon disappears after waking my computer.");
  await postReport(t);
  await t.see(".dialog-report", "Issue #42");
  const posted = await t.evaluate("reports");
  equal(posted.length, 1, "posts");
  if (!/^[a-f0-9-]{36}$/.test(posted[0].id)) throw new Error("Missing retry id");
  equal(posted[0], {
    id: posted[0].id, description: "The tray icon disappears after waking my computer.",
    diagnostics: { version: "0.2.0", node: "24.24.0", platform: "linux", arch: "x64", daemon: "running", config: "readable", sandbox: true, errors: 1 },
  }, "only visible diagnostics");
  equal(await t.evaluate('JSON.parse(localStorage.getItem("shell:bug-reports"))'), { version: 1, value: [42] }, "stored receipt");
  await t.open(installed);
  await openAbout(t);
  await t.act("my-reports");
  await t.see(".dialog-report", "Issue #42");
  equal(await t.evaluate('document.querySelector(".dialog-report a").href'), "https://github.com/l0cky12/Skydocked/issues/42", "issue link");
  equal(await t.evaluate("lookups"), [], "no background lookups");
  await t.click(".dialog-report li button");
  await t.see(".dialog-report", "Closed");
  equal(await t.evaluate("lookups"), [42], "check requested issue");
});

check("bug report omits diagnostics, blocks a pasted secret and reuses the id on retry", async (t) => {
  await openReport(t);
  await t.click('.dialog-report [role="switch"]');
  await fill(t, "description", "token=private");
  await t.see(".dialog-report [role=alert]", "Remove passwords");
  equal(await has(t, '.dialog-report [type="submit"]:disabled'), true, "credential blocked");
  await fill(t, "description", "The window went blank");
  await t.evaluate('outcome = { status: "offline" }');
  await postReport(t);
  await t.see(".dialog-report [role=alert]", "Check your connection");
  await t.evaluate('outcome = { status: "sent", number: 42 }');
  await postReport(t);
  await t.see(".dialog-report", "Issue #42");
  const posted = await t.evaluate("reports");
  equal(posted, Array(2).fill({ id: posted[0].id, description: "The window went blank" }), "identical retries without diagnostics");
});

check("bug report survives closing after an uncertain post and keeps the same id and opt-out", async (t) => {
  await openReport(t);
  await fill(t, "description", "Start\u200f over");
  await t.see(".dialog-report [role=alert]", "direction marks");
  equal(await has(t, '.dialog-report [type="submit"]:disabled'), true, "hidden text blocked");
  await fill(t, "description", "Basic functionality is broken");
  await t.click('.dialog-report [role="switch"]');
  await t.evaluate('outcome = {status: "uncertain"}');
  await postReport(t);
  await t.see(".dialog-report [role=alert]", "Find this report");
  const original = await t.evaluate("reports[0]");
  await t.key("Escape");
  await reopenReport(t);
  await t.see(".dialog-report", "Discard report");
  await t.until('document.querySelector(".dialog-report [role=switch]")');
  equal(await t.evaluate('document.querySelector(".dialog-report [role=switch]").getAttribute("aria-checked")'), "false", "still opted out");
  equal(await t.evaluate('document.querySelector(".dialog-report [role=alert] a").href.endsWith(reports[0].id)'), true, "search by original id");
  await t.evaluate('outcome = {status: "sent", number: 42}');
  await postReport(t);
  await t.see(".dialog-report", "Issue #42");
  equal(await t.evaluate("reports"), [original, original], "retry is unchanged");
});

check("bug report can be discarded after an error and a new report starts empty", async (t) => {
  await openReport(t);
  await fill(t, "description", "The screen flickers");
  await t.evaluate('outcome = {status: "offline"}');
  await postReport(t);
  await t.see(".dialog-report", "Discard report");
  await t.click('.dialog-report .dialog-actions [type="button"]');
  await reopenReport(t);
  await t.see(".dialog-report", "Recent errors: 1");
  equal(await t.evaluate('document.querySelector(".dialog-report textarea").value'), "", "discarded text");
  equal(await t.evaluate("reports.length"), 1, "no automatic retry");
});

check("bug report sent before diagnostics finish never attaches them on retry", async (t) => {
  await openReport(t, { slow: true });
  await fill(t, "description", "The window went blank");
  await t.evaluate('outcome = { status: "offline" }');
  await postReport(t);
  await t.see(".dialog-report [role=alert]", "Check your connection");
  await t.evaluate('finishChecks(); outcome = { status: "sent", number: 42 }');
  await t.until("collected === 1");
  await postReport(t);
  await t.see(".dialog-report", "Issue #42");
  const posted = await t.evaluate("reports");
  equal(posted, Array(2).fill({ id: posted[0].id, description: "The window went blank" }), "consent and id across retries");
});

check("bug report pending during a dialog close can only be posted once", async (t) => {
  await openReport(t);
  await fill(t, "description", "The sidebar freezes");
  await t.evaluate('outcome = new Promise((resolve) => { globalThis.finishPost = resolve; }); void 0');
  await postReport(t);
  await t.see(".dialog-report", "Posting…");
  await t.key("Escape");
  await reopenReport(t);
  await t.see(".dialog-report", "Posting…");
  equal(await has(t, '.dialog-report [type="submit"]:disabled'), true, "pending post blocked");
  await t.evaluate('finishPost({ status: "sent", number: 42 })');
  await t.see(".dialog-report", "Issue #42");
  equal(await t.evaluate("reports.length"), 1, "only one post");
});

check("bug report can be filed when diagnostics fail and a full disk cannot store the receipt", async (t) => {
  await openReport(t, { unavailable: true });
  equal(await has(t, '.dialog-report [role="switch"]'), false, "no details to include");
  await t.evaluate('globalThis.refusesDocument = "bug-reports"');
  await fill(t, "description", "My disk is full.");
  await postReport(t);
  await t.see(".dialog-report", "Save this link");
  await t.see(".dialog-report", "Issue #42");
  const posted = await t.evaluate("reports");
  equal(posted, [{ id: posted[0].id, description: "My disk is full." }], "description only");
  equal(await t.evaluate('localStorage.getItem("shell:bug-reports")'), null, "no saved receipt");
  equal(await has(t, '.dialog-report [type="submit"]'), false, "no second submission");
});

check("bug report in an unconfigured build offers a manual copy without sending anything", async (t) => {
  await openReport(t, { enabled: false });
  await t.see(".dialog-report", "Copy report");
  equal(await has(t, '.dialog-report [type="submit"]'), false, "no direct submission");
  await t.evaluate('navigator.clipboard.writeText = async (text) => clipboard.push(text)');
  await fill(t, "description", "The window went blank");
  await t.click(".dialog-report .dialog-actions button");
  await t.until('clipboard[0]?.includes("The window went blank")');
  equal(await t.evaluate("reports"), [], "manual copy never posts");
  equal(await t.evaluate('clipboard[0].includes("private")'), false, "no private log data");
});

check("bug report saves the description and the log in one file without posting anything", async (t) => {
  await openReport(t);
  await t.evaluate(`URL.createObjectURL = (blob) => { globalThis.savedFile = blob; return "blob:saved"; };
    HTMLAnchorElement.prototype.click = function () { globalThis.savedName = this.download; }; void 0`);
  await t.until(`!document.querySelector('[data-action="save-report"]').disabled`);
  await fill(t, "description", "My reminder never came.");
  await t.click(".report-file summary");
  await t.see(".report-file pre", "My reminder never came.");
  await t.see(".report-file pre", "meeting failed step=opening");
  await t.act("save-report");
  await t.until("globalThis.savedFile");
  const text = await t.evaluate("savedFile.text()");
  equal(text, "Skydocked problem report\n\nWhat went wrong\nMy reminder never came.\n\nSystem\nSkydocked: 0.2.0\n\nLog\nmeeting failed step=opening\n", "saved text");
  equal(await t.evaluate("/^skydocked-report-\\d{4}-\\d\\d-\\d\\d\\.txt$/.test(savedName)"), true, "file name");
  equal(await t.evaluate("reports"), [], "nothing posted");
});

check("Debug mode turns on without a restart, and goes back when it cannot be saved", async (t) => {
  await openReport(t);
  await openDesktopSettings(t);
  const on = `document.querySelector('[data-toggle="debug"]').getAttribute("aria-checked")`;
  await t.until(`!document.querySelector('[data-toggle="debug"]').disabled`);
  equal(await t.evaluate(on), "false", "off at first");
  await t.click('[data-toggle="debug"]');
  await t.until("globalThis.debugMode === true");
  equal(await t.evaluate(on), "true", "on");
  await t.evaluate("globalThis.refusesDebug = true");
  await t.click('[data-toggle="debug"]');
  await seesToast(t, "Debug mode was not changed");
  equal(await t.evaluate(on), "true", "still on");
});

async function openComputerView(t, report, agentd) {
  await beforeLoad(t, `localStorage.setItem("shell:onboarding_completed", '{"version":1,"value":true}'); (${standInShell})(); (${freshInstall})(); (${computerShell})(${js(report)}, ${js(agentd)});`);
  await t.open(installed);
  await t.reveal('[data-action="open-computer"]');
  await t.act("open-computer");
}
check("the computer view shows this computer and a running agentd, and Refresh checks again", async (t) => {
  await openComputerView(t, runningReport(), CONNECTED);
  await t.see(COMPUTER, "agentd is running");
  for (const fact of ["Debian GNU/Linux 13 (trixie)", "x64", "v24.24.0", "1 h 5 min", "~/.agentd/workspace", "claude-cli", "bubblewrap 0.11.0", "Checked at"]) await t.see(COMPUTER, fact);
  equal(await has(t, `${COMPUTER} [data-wake], ${COMPUTER} [data-control]`), false, "simulated controls");
  await t.evaluate(`report.os.kernel = "6.12.0"`);
  await t.act("refresh-computer");
  await t.see(COMPUTER, "6.12.0");
  equal(await t.evaluate("collected"), 2, "reports collected");
  await t.act("copy-diagnostics");
  await seesToast(t, "Copied redacted diagnostics");
  equal(await t.evaluate("clipboard"), [await t.evaluate("JSON.stringify(report)")], "the clipboard");
});
check("the computer view checks again when agentd stops while it is open", async (t) => {
  await openComputerView(t, runningReport(), CONNECTED);
  await t.see(COMPUTER, "1 h 5 min");
  await t.evaluate(`report.daemon.state = "stopped"; agentd = ${js(UNAVAILABLE)}; desktopChanged()`);
  await t.see(`${COMPUTER} [role=status]`, "agentd is stopped");
  equal(await t.evaluate("collected"), 2, "reports collected");
  equal((await textOf(t, COMPUTER)).includes("Uptime"), false, "uptime of a stopped agentd");
});
check("the computer view says when agentd is stopped, and when diagnostics fail", async (t) => {
  const running = runningReport();
  const stopped = { ...running, daemon: { ...running.daemon, state: "stopped" }, log: { entries: [{ level: "error", message: "provider failed" }] } };
  await openComputerView(t, stopped, UNAVAILABLE);
  await t.see(`${COMPUTER} [role=status]`, "agentd is stopped");
  await t.see(COMPUTER, "provider failed");
  equal((await textOf(t, COMPUTER)).includes("Uptime"), false, "uptime of a stopped agentd");
  await t.evaluate(`trouble = "agentd was not found on this computer"`);
  await t.act("refresh-computer");
  await t.see(`${COMPUTER} [role=alert]`, "Diagnostics could not be collected: agentd was not found on this computer");
  await t.see(`${COMPUTER} [role=status]`, "Skydocked cannot tell whether agentd is running");
  equal(await has(t, `${COMPUTER} h3`), false, "facts without a report");
});
check("the computer view in the browser preview says that live status needs the desktop app", async (t) => {
  await reload(t);
  await t.reveal('[data-action="open-computer"]');
  await t.act("open-computer");
  await t.see(COMPUTER, "Live status needs the desktop app");
  equal(await has(t, `${COMPUTER} [data-action="refresh-computer"], ${COMPUTER} [data-action="copy-diagnostics"]`), false, "live actions in the preview");
});

/** Runs after freshInstall. The shell of a computer with one microphone and no speech model. */
function localVoice() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  const pause = () => new Promise((resolve) => setTimeout(resolve, 20));
  const refuse = (message) => { throw { kind: "refused", message }; };
  const key = (name, configured) => ({ name, configured, source: configured ? "provider-keys.enc" : null, shadowedBy: null });
  const provider = (id, model, name) => ({ id, model, key: key(name, false) });
  const voice = {
    installed: [], spoken: "Hello from my microphone", refused: null, held: false, checking: false, crash: null, lost: null,
    hardware: { cpu: "AMD Ryzen 7 5800U", cores: 8, memory: 16_000, offlineVoices: true },
    microphones: [{ id: "laptop", name: "Built-in Audio" }],
    providers: [
      provider("deepgram", "nova-3", "DEEPGRAM_API_KEY"), provider("elevenlabs", "scribe_v2", "ELEVENLABS_API_KEY"),
      provider("openai", "gpt-transcribe", "OPENAI_API_KEY"), provider("xai", "grok-voice-transcribe-2.0", "XAI_API_KEY"),
    ],
  };
  Object.assign(globalThis, { voice, voiceCalls: [] });
  const providerOf = (id) => voice.providers.find((provider) => provider.id === id);
  const setKey = (id, configured) => {
    const provider = providerOf(id);
    return Object.assign(provider, { key: key(provider.key.name, configured) });
  };
  const missingOf = ({ runtime, id, provider }) => {
    if (runtime === "cloud") return providerOf(provider).key.configured ? null : "The provider needs an API key. Add it in Voice settings.";
    if (runtime !== "model" || voice.installed.includes(id)) return null;
    return id ? "The model is not downloaded" : "Choose a speech model in Voice settings first.";
  };
  const silence = () => {
    const wav = new DataView(new ArrayBuffer(44 + 32_000));
    const text = (at, letters) => [...letters].forEach((letter, index) => wav.setUint8(at + index, letter.charCodeAt(0)));
    text(0, "RIFF");
    wav.setUint32(4, 36 + 32_000, true);
    text(8, "WAVEfmt ");
    for (const [at, value] of [[16, 16], [24, 16_000], [28, 32_000], [40, 32_000]]) wav.setUint32(at, value, true);
    for (const [at, value] of [[20, 1], [22, 1], [32, 2], [34, 16]]) wav.setUint16(at, value, true);
    text(36, "data");
    return wav.buffer;
  };
  let download = null;
  const answers = {
    voice_status: async ({ engine }) => {
      while (voice.checking) await pause();
      const missing = missingOf(engine);
      return { engine: { state: missing ? "missing" : "ready", detail: missing ?? "Ready" }, installed: voice.installed };
    },
    kokoro_installed: ({ pack }) => !!localStorage.getItem("pack:" + pack),
    install_kokoro: ({ pack, progress }) => new Promise((resolve, reject) => {
      let index = 0;
      globalThis.packDownload = {
        tell: (done, total) => globalThis.shellCallbacks.get(progress.id)({ index: index++, message: { done, total } }),
        finish: () => { localStorage.setItem("pack:" + pack, "installed"); resolve(); },
        cancel: () => reject({ kind: "refused", message: "Download cancelled" }),
      };
    }),
    prepare_kokoro: () => globalThis.voiceLoading,
    cancel_kokoro: () => globalThis.packDownload.cancel(),
    remove_kokoro: ({ pack }) => localStorage.removeItem("pack:" + pack),
    speak_kokoro: ({ text, pack, voice: speaker, speed }) => {
      voice.spokenLocally = { text, pack, voice: speaker, speed };
      const data = new ArrayBuffer(4 + 4_800);
      new DataView(data).setUint32(0, pack === "piper" ? 22_050 : 24_000, true);
      return data;
    },
    detect_hardware: () => voice.hardware ?? refuse("The processor could not be read"),
    download_model: ({ id, progress }) => new Promise((resolve, reject) => {
      if (voice.installed.includes(id)) return void resolve();
      let index = 0;
      download = {
        tell: (done, total) => globalThis.shellCallbacks.get(progress.id)({ index: index++, message: { done, total } }),
        finish: () => { voice.installed = [...voice.installed, id]; resolve(); },
        fail: (message) => reject({ kind: "refused", message }),
      };
      globalThis.download = download;
    }),
    cancel_download: () => download.fail("The download was cancelled"),
    adopt_model: ({ path }) => {
      if (path.endsWith(".bin")) return { file: path };
      if (!path.includes("moonshine-base")) refuse("No speech model that Skydocked knows is in this folder");
      voice.installed = [...voice.installed, "moonshine-base"];
      return { model: "moonshine-base" };
    },
    speech_providers: () => structuredClone(voice.providers),
    save_speech_key: ({ provider, value }) => (value === "wrong" ? refuse("The key was not saved") : setKey(provider, true)),
    delete_speech_key: ({ provider }) => setKey(provider, false),
    list_microphones: () => (voice.lost ? refuse(voice.lost) : voice.microphones),
    start_microphone_test: () => voice.refused && refuse(voice.refused),
    finish_microphone_test: silence,
    start_dictation: () => voice.refused && refuse(voice.refused),
    finish_dictation: async () => {
      while (voice.held) await pause();
      return voice.crash ? refuse(voice.crash) : voice.spoken;
    },
    cancel_dictation: () => {},
  };
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (!(command in answers)) return invoke(command, args);
    globalThis.voiceCalls.push([command, args]);
    return answers[command](args);
  };
}
const DRAFT = `document.getElementById("composer-input")?.value`;
const HIDE_MAIN = `shellEvents.get("main-hidden")({ payload: null })`;
const RECORDING = /_(dictation|microphone_test)$/;
const hearsVoice = (t, place = "on this computer") => t.see(".composer-note", `Listening ${place}`);
const voiceCalls = (t) => t.evaluate("voiceCalls.map(([command]) => command)");
const recordings = async (t) => (await voiceCalls(t)).filter((command) => RECORDING.test(command));
const useModel = (id) => `[data-use-model="${id}"]`;
const usesModel = (t, id) => t.until(`document.querySelector('${useModel(id)}[aria-pressed="true"]')`);
const voiceIs = (t, text) => t.see('[data-check="voice"]', text);
const microphones = (t) => t.evaluate(`[...document.querySelectorAll("[data-microphone]")].map((state) => [state.dataset.microphone, state.innerText].join(" ").trim())`);
const listedModels = (t) => t.evaluate(`[...document.querySelectorAll("[data-use-model]")].map(({ dataset }) => dataset.useModel)`);
async function openVoice(t) {
  await t.until(`document.querySelector("#sidebar [data-bot]")`);
  await t.key(",", { ctrl: true });
  await press(t, '.settings-nav [data-page="voice"]');
  await t.see(`${OPEN_DIALOG} h2`, "Voice");
}
const voiceTab = (t, tab) => press(t, `[data-voice-tab="${tab}"]`);
const openAdvanced = (t) => press(t, ".voice-advanced > summary");
async function saveVoiceKey(t, id, value = "example-key") {
  await press(t, `#setup-${id} [name=key]`);
  await t.type(value);
  await t.key("Enter");
}
async function pickVoice(t, name, label) {
  await press(t, `[data-pick="${name}"]`);
  await t.pick(label);
}
async function desktopVoice(t) {
  await beforeLoad(t, `localStorage.setItem("shell:onboarding_completed", '{"version":1,"value":true}'); (${standInShell})(); (${freshInstall})(); (${localVoice})();`);
  await t.open(installed);
  await openVoice(t);
}
async function closeSettings(t) {
  await t.key("Escape");
  await t.gone("dialog[open]");
}
async function useLocalVoice(t) {
  await desktopVoice(t);
  await t.evaluate(`voice.installed = ["parakeet-v3"]; window.dispatchEvent(new Event("focus"))`);
  await t.see(OPEN_DIALOG, "downloaded");
  await press(t, useModel("parakeet-v3"));
  await voiceIs(t, "Ready");
  await closeSettings(t);
}

check("the Voice page opens on Local with the best model for this computer first", async (t) => {
  await desktopVoice(t);
  await t.see('[data-voice-tab="models"][aria-selected="true"]', "Models");
  await voiceIs(t, "Not ready");
  await t.see(OPEN_DIALOG, "Press Use on a model below");
  await t.see(OPEN_DIALOG, "AMD Ryzen 7 5800U, 8 cores, 16 GB of memory");
  equal((await listedModels(t))[0], "parakeet-v3", "the first model");
  equal(await t.evaluate(`[...document.querySelectorAll(".setting-row:has([data-use-model])")].filter((row) => row.innerText.includes("Recommended for this device")).map((row) => row.querySelector("[data-use-model]").dataset.useModel)`), ["parakeet-v3"], "the recommended model");
  for (const old of ["Hardware", "Setup Moonshine Tiny", "Set up"]) equal((await textOf(t, OPEN_DIALOG)).includes(old), false, old);
  await shoot(t, "voice-local");
});
check("Use downloads a model with its progress, then Dictate uses it, also after a reload", async (t) => {
  await desktopVoice(t);
  await press(t, useModel("parakeet-v3"));
  await t.until("globalThis.download");
  await t.evaluate("download.tell(420, 1000)");
  await t.until(`document.querySelector('[role="progressbar"][aria-label="Download"]')?.ariaValueNow === "42"`);
  equal(await t.evaluate(`document.querySelector('${useModel("base")}').disabled`), true, "a second download");
  await shoot(t, "voice-downloading");
  await pickVoice(t, "voice-filter", "Downloaded");
  await t.until(`!document.querySelector('${useModel("base")}')`);
  await t.see(OPEN_DIALOG, "42%");
  await closeSettings(t);
  await openVoice(t);
  await t.see(OPEN_DIALOG, "42%");
  await t.evaluate("download.finish()");
  await seesToast(t, "Dictate now uses Parakeet v3");
  await usesModel(t, "parakeet-v3");
  await voiceIs(t, "Ready");
  await closeSettings(t);
  await t.act("dictate");
  await hearsVoice(t);
  equal(await t.evaluate(`voiceCalls.findLast(([command]) => command === "start_dictation")[1].engine`), { runtime: "model", id: "parakeet-v3", language: "" }, "the engine");
  await t.act("dictate-done");
  await t.until(`${DRAFT} === "Hello from my microphone"`);
  await t.until(`JSON.parse(localStorage.getItem("shell:skydocked"))?.value.view.prefs.voice?.model === "parakeet-v3"`);
  await t.open(installed);
  await openVoice(t);
  await t.see(OPEN_DIALOG, "Parakeet v3");
  await voiceIs(t, "Not ready");
  await t.evaluate(`voice.installed = ["parakeet-v3"]; window.dispatchEvent(new Event("focus"))`);
  await usesModel(t, "parakeet-v3");
  await voiceIs(t, "Ready");
});
check("a download can be cancelled, and one that fails says why", async (t) => {
  await desktopVoice(t);
  await press(t, useModel("moonshine-tiny"));
  await t.act("cancel-download");
  await t.gone('[data-action="cancel-download"]');
  equal((await textOf(t, OPEN_DIALOG)).includes("The download was cancelled"), false, "a trouble after a cancel");
  await press(t, useModel("moonshine-tiny"));
  await t.until(`voiceCalls.filter(([command]) => command === "download_model").length === 2`);
  await t.evaluate(`download.fail("The disk is full")`);
  await t.see(`${OPEN_DIALOG} [role="alert"]`, "The disk is full");
  await voiceIs(t, "Not ready");
});
check("the model list can be searched and filtered, and says what does not fit", async (t) => {
  await desktopVoice(t);
  await t.evaluate(`voice.hardware = { ...voice.hardware, cores: 4, memory: 4_000 }; window.dispatchEvent(new Event("focus"))`);
  await t.see(OPEN_DIALOG, "Needs a computer with 5 GB of memory");
  equal(await t.evaluate(`document.querySelector('${useModel("turbo")}').disabled`), true, "a model that does not fit");
  await press(t, '[aria-label="Search models"]');
  await t.type("moonshine");
  await t.until(`document.querySelectorAll("[data-use-model^=moonshine]").length === 2 && !document.querySelector('${useModel("base")}')`);
  await t.type(" nothing");
  await t.see(OPEN_DIALOG, "No model matches");
  await t.evaluate(`document.querySelector('[aria-label="Search models"]').select()`);
  await t.type("whisper");
  await pickVoice(t, "voice-filter", "Downloaded");
  await t.see(OPEN_DIALOG, "No model matches");
  await t.evaluate(`voice.installed = ["base"]; window.dispatchEvent(new Event("focus"))`);
  await t.until(`document.querySelector('${useModel("base")}')`);
});
check("a custom model file or folder is added from its path and stands in the list", async (t) => {
  await desktopVoice(t);
  const adopt = async (path) => {
    await t.until(`document.activeElement.name === "path"`);
    await t.evaluate("document.activeElement.select()");
    await t.type(path);
    await t.key("Enter");
  };
  await t.act("add-custom-model");
  await adopt("/tmp/holiday");
  await t.see(".dialog-custom-model [role=alert]", "No speech model that Skydocked knows is in this folder");
  await adopt("/models/moonshine-base");
  await t.gone(".dialog-custom-model");
  await usesModel(t, "moonshine-base");
  await voiceIs(t, "Ready");
  await t.act("add-custom-model");
  await adopt("/models/ggml-mine.bin");
  await t.gone(".dialog-custom-model");
  await usesModel(t, "file");
  await t.see(".setting-row:has([data-use-model=file])", "Custom");
  await t.until(`voiceCalls.findLast(([command]) => command === "voice_status")[1].engine.path === "/models/ggml-mine.bin"`);
  await press(t, '[aria-label="Search models"]');
  await t.type("ggml-mine");
  await t.until(`document.querySelectorAll("[data-use-model]").length === 1 && document.querySelector('${useModel("file")}')`);
});
check("a custom speech server is added by its address, and can be edited", async (t) => {
  await desktopVoice(t);
  await t.act("add-custom-model");
  await press(t, ".dialog-custom-model [value=server]");
  await press(t, '[name="serverUrl"]');
  await t.type("http://127.0.0.1:9/inference");
  await t.key("Enter");
  await t.gone(".dialog-custom-model");
  await usesModel(t, "server");
  await voiceIs(t, "Ready");
  await t.until(`voiceCalls.findLast(([command]) => command === "voice_status")[1].engine.address === "http://127.0.0.1:9/inference"`);
  await press(t, '[aria-label="Edit Your speech server"]');
  equal(await t.evaluate(`document.activeElement.value`), "http://127.0.0.1:9/inference", "the saved address");
});
check("the Voice page still lists the models when the hardware cannot be read", async (t) => {
  await desktopVoice(t);
  await t.evaluate(`voice.hardware = null; window.dispatchEvent(new Event("focus"))`);
  await t.see(OPEN_DIALOG, "The processor could not be read");
  equal(await t.evaluate(`document.querySelector('${useModel("turbo")}').disabled`), false, "a model that may fit");
  equal((await textOf(t, OPEN_DIALOG)).includes("Recommended for this device"), false, "a guess");
});
check("a cloud provider needs its key, and Dictate then sends the recording there", async (t) => {
  await desktopVoice(t);
  for (const id of ["elevenlabs", "openai", "xai", "deepgram"]) equal(await t.evaluate(`document.querySelector('${useModel(id)}').disabled`), true, `${id} without a key`);
  await press(t, "[data-cloud-key=deepgram]");
  await t.see(OPEN_DIALOG, "Sends each recording to Deepgram");
  await shoot(t, "voice-cloud");
  await saveVoiceKey(t, "deepgram", "wrong");
  await t.see(`${OPEN_DIALOG} [role="alert"]`, "The key was not saved");
  await saveVoiceKey(t, "deepgram", "dg-example");
  await seesToast(t, "Saved the Deepgram key");
  await t.until(`document.querySelector('${useModel("deepgram")}:enabled')`);
  await press(t, useModel("deepgram"));
  await voiceIs(t, "Key saved");
  equal(await t.evaluate(`JSON.stringify(localStorage).includes("dg-example")`), false, "the key in the page's storage");
  await shoot(t, "voice-cloud-ready");
  await closeSettings(t);
  await t.act("dictate");
  await hearsVoice(t, "for Deepgram");
  equal(await t.evaluate(`voiceCalls.findLast(([command]) => command === "start_dictation")[1].engine`), { runtime: "cloud", provider: "deepgram" }, "the engine");
  await t.act("dictate-done");
  await t.until(`${DRAFT} === "Hello from my microphone"`);
  await t.act("dictate");
  await hearsVoice(t, "for Deepgram");
  await t.evaluate(`voice.installed = ["base"]`);
  await openVoice(t);
  await press(t, useModel("base"));
  await t.until(`voiceCalls.some(([command]) => command === "cancel_dictation")`);
  await t.gone(".composer-note");
});
check("the microphones keep their order, also one that is not connected", async (t) => {
  await desktopVoice(t);
  await t.evaluate(`voice.microphones = [{ id: "laptop", name: "Built-in Audio" }, { id: "desk", name: "Desk Microphone" }]`);
  await voiceTab(t, "microphone");
  await t.act("refresh-microphones");
  await t.see(OPEN_DIALOG, "2. Desk Microphone");
  await t.click('[aria-label="Move Desk Microphone up"]');
  await t.see(OPEN_DIALOG, "1. Desk Microphone");
  equal(await microphones(t), ["desk In use", "laptop"], "the order");
  await t.evaluate("voice.microphones = voice.microphones.slice(0, 1)");
  await t.act("refresh-microphones");
  await t.see(OPEN_DIALOG, "Not connected");
  equal(await microphones(t), ["desk Not connected", "laptop In use"], "the order without the first one");
  await t.evaluate(`document.querySelector('[data-action="test-microphone"]').scrollIntoView({ block: "end" })`);
  await shoot(t, "voice-microphones");
  await t.act("test-microphone");
  await t.see('[data-action="test-microphone"]', "Stop");
  equal(await t.evaluate("voiceCalls.at(-1)[1].microphones"), ["desk", "laptop"], "the wanted microphones");
  await t.evaluate(`voice.lost = "PipeWire does not answer"`);
  await t.act("refresh-microphones");
  await t.see(`${OPEN_DIALOG} [role="alert"]`, "PipeWire does not answer");
  await t.see(OPEN_DIALOG, "The system chooses the microphone for now");
});
check("the microphone test plays the recording back, or says why it cannot record", async (t) => {
  await desktopVoice(t);
  await voiceTab(t, "microphone");
  await t.act("test-microphone");
  await t.see(OPEN_DIALOG, "Say something. 10 seconds left.");
  await t.act("test-microphone");
  await t.see(OPEN_DIALOG, "This is how you sound");
  await t.see('[data-action="test-microphone"]', "Test");
  equal(await recordings(t), ["start_microphone_test", "finish_microphone_test"], "the calls");
  await t.evaluate(`voice.refused = "The microphone could not be opened"`);
  await t.act("test-microphone");
  await t.see(`${OPEN_DIALOG} [role="alert"]`, "The microphone could not be opened");
  await t.see('[data-action="test-microphone"]', "Test");
});
check("the microphone test ends the dictation of the composer, and closing or hiding the window ends the test", async (t) => {
  await useLocalVoice(t);
  await t.act("dictate");
  await hearsVoice(t);
  await openVoice(t);
  await voiceTab(t, "microphone");
  await t.see('[data-action="test-microphone"]:enabled', "Test");
  await t.act("test-microphone");
  await t.see('[data-action="test-microphone"]', "Stop");
  await t.gone(".composer-note");
  await t.evaluate(HIDE_MAIN);
  await dialogsGone(t);
  await openVoice(t);
  await voiceTab(t, "microphone");
  await t.see('[data-action="test-microphone"]', "Test");
  await t.act("test-microphone");
  await t.see('[data-action="test-microphone"]', "Stop");
  await closeSettings(t);
  await t.until(`voiceCalls.at(-1)[0] === "cancel_dictation"`);
  equal(await recordings(t), ["start_dictation", "cancel_dictation", "start_microphone_test", "cancel_dictation", "start_microphone_test", "cancel_dictation"], "the calls");
  equal(await t.evaluate(DRAFT), "", "the draft");
});
check("the dictation waveform tracks speech and ignores a cancelled recording", async (t) => {
  await useLocalVoice(t);
  await t.act("dictate");
  await hearsVoice(t);
  const heights = `[...document.querySelectorAll(".dictation-status .wave i")].map(bar => bar.getBoundingClientRect().height)`;
  const last = `(${heights}).at(-1)`;
  const dot = await t.evaluate(last);
  await t.evaluate(`window.level = shellCallbacks.get(voiceCalls.findLast(([cmd]) => cmd === "start_dictation")[1].levels.id)`);
  await t.evaluate("level({ index: 0, message: 0.01 })");
  await t.until(`${last} > ${dot} + 3`);
  await t.evaluate("level({ index: 1, message: 0.25 })");
  await t.until(`${last} > 20 && (${heights}).at(-2) < 12`);
  await t.evaluate("level({ index: 2, message: 0 })");
  await t.until(`${last} === ${dot} && (${heights}).at(-2) > 20`);
  await t.act("dictate-cancel");
  await t.gone(".dictation-status");
  await t.act("dictate");
  await hearsVoice(t);
  await t.evaluate("level({ index: 3, message: 1 })");
  await t.settle();
  equal(await t.evaluate(`Math.max(...${heights})`), dot, "new recording starts silent");
  await t.act("dictate-done");
  await t.gone(".dictation-status");
});
check("a local dictation lands after the words that are already in the composer", async (t) => {
  await useLocalVoice(t);
  await t.click("#composer-input");
  await t.type("Note:");
  await t.act("dictate");
  await hearsVoice(t);
  await t.act("dictate-done");
  await t.until(`${DRAFT} === "Note: Hello from my microphone"`);
  equal(await t.evaluate("document.activeElement.id"), "composer-input", "focus");
  await t.type(". Thanks");
  equal(await t.evaluate(DRAFT), "Note: Hello from my microphone. Thanks", "what is typed after a dictation");
  await t.type(" ");
  await t.act("dictate");
  await hearsVoice(t);
  await t.act("dictate-done");
  await t.until(`${DRAFT} === "Note: Hello from my microphone. Thanks Hello from my microphone"`);
});
check("a cancelled local dictation leaves the draft alone, also while it is written", async (t) => {
  await useSkydocked(t);
  await t.evaluate(`localStorage.setItem("shell:skydocked", localStorage.getItem("skydocked"))`);
  await useLocalVoice(t);
  await t.act("dictate");
  await hearsVoice(t);
  await t.act("dictate-cancel");
  await t.until(`voiceCalls.at(-1)[0] === "cancel_dictation"`);
  await t.evaluate("voice.held = true; voiceCalls.length = 0");
  await t.act("dictate");
  await hearsVoice(t);
  await t.act("dictate-done");
  await t.see(".composer-note", "Writing the text");
  const first = await t.evaluate(`document.querySelector("#sidebar [aria-current]").dataset.bot`);
  await t.click("#sidebar [data-bot]:not([aria-current])");
  await t.until(`voiceCalls.at(-1)[0] === "cancel_dictation"`);
  await t.evaluate("voice.held = false");
  await t.wait(200);
  equal(await voiceCalls(t), ["start_dictation", "finish_dictation", "cancel_dictation"], "the calls");
  equal(await t.evaluate(DRAFT), "", "the draft of the next Bot");
  await t.click(`#sidebar [data-bot="${first}"]`);
  await t.until(`document.querySelector("#sidebar [aria-current]").dataset.bot === "${first}"`);
  equal(await t.evaluate(DRAFT), "", "the draft of the Bot that listened");
});
check("a local dictation that cannot start or crashes says why and gives the composer back", async (t) => {
  await useLocalVoice(t);
  await t.evaluate(`voice.refused = "whisper-cli was not found"`);
  await t.act("dictate");
  await seesToast(t, "whisper-cli was not found");
  await t.gone(".composer-note");
  await t.evaluate(`Object.assign(voice, { refused: null, crash: "The transcription failed" })`);
  await t.act("dictate");
  await hearsVoice(t);
  await t.act("dictate-done");
  await seesToast(t, "The transcription failed");
  equal(await t.evaluate(DRAFT), "", "the draft");
});
check("Dictate asks for a model until one is chosen", async (t) => {
  await desktopVoice(t);
  await closeSettings(t);
  await t.evaluate(`voice.refused = "Choose a speech model in Voice settings first."`);
  await t.act("dictate");
  await seesToast(t, "Choose a speech model in Voice settings first.");
  await t.gone(".composer-note");
});
check("the browser says that voice needs the desktop app and keeps its simulated dictation", async (t) => {
  await openVoice(t);
  await t.see(OPEN_DIALOG, "Needs the desktop app");
  equal(await has(t, '[data-action="test-microphone"], [data-use-model]'), false, "choices that cannot work");
  await closeSettings(t);
  await t.act("dictate");
  await t.see(".composer-note", "Simulated dictation");
  await t.act("dictate-done");
  await t.until(`${DRAFT} === "Could you put together a short plan for the launch week?"`);
});

function spokenWords() {
  // Start with only the voices the test installs, even on hosts with system voices.
  if (window.speechSynthesis) speechSynthesis.getVoices = () => [];
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  Object.assign(globalThis, { shared: ["agentd"], dictionaryTrouble: null, cleaned: "Hello, from my microphone.", cleanupTrouble: null, cleanupHeld: false, cleanups: [], asked: [], firstSpeech: null, speechHeld: false, speechTrouble: null });
  const trouble = (message) => ({ kind: "refused", message });
  const answers = {
    list_dictionary: () => {
      if (globalThis.dictionaryTrouble) throw trouble(globalThis.dictionaryTrouble);
      return globalThis.shared;
    },
    add_dictionary_words: ({ words }) => (globalThis.shared = [...words, ...globalThis.shared]),
    remove_dictionary_word: ({ word }) => void (globalThis.shared = globalThis.shared.filter((each) => each !== word)),
    clean_transcript: async ({ spoken }) => {
      globalThis.cleanups.push(spoken);
      while (globalThis.cleanupHeld) await new Promise((resolve) => setTimeout(resolve, 20));
      if (globalThis.cleanupTrouble) throw trouble(globalThis.cleanupTrouble);
      return globalThis.cleaned;
    },
    synthesize_speech: async ({ provider, voice, text }) => {
      globalThis.asked.push([provider, voice, text]);
      await globalThis.firstSpeech;
      while (globalThis.speechHeld && globalThis.asked.length > 1) await new Promise((resolve) => setTimeout(resolve, 20));
      if (globalThis.speechTrouble) throw trouble(globalThis.speechTrouble);
      return new Int16Array(4_800).buffer;
    },
  };
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (command === "follow") {
      globalThis.replyHere = (text) => ["turn_started", "assistant_message", "turn_ended"].forEach((kind, at) => shellCallbacks.get(args.updates.id)({
        index: at + 1,
        message: { kind: "events", events: [{ seq: at + 1, at: new Date().toISOString(), turnId: "turn-1", kind, text: "hello", content: [{ type: "text", text }], status: "completed", reason: "" }] },
      }));
    }
    return command in answers ? answers[command](args) : invoke(command, args);
  };
}
async function useSpokenWords(t) {
  await beforeLoad(t, `localStorage.setItem("shell:onboarding_completed", '{"version":1,"value":true}'); (${standInShell})(); (${freshInstall})(); (${localVoice})(); (${spokenWords})();`);
  await t.open(installed);
  await openVoice(t);
}
async function addWords(t, name, words) {
  await press(t, `[data-words="${name}"] input`);
  await t.type(words);
  await t.key("Enter");
}
const wordsIn = (label) => `[...document.querySelectorAll('ul[aria-label="${label}"] li')].map((el) => el.innerText.trim())`;
const hasWords = (t, label, words) => t.until(`JSON.stringify(${wordsIn(label)}) === ${js(JSON.stringify(words))}`);
async function dictateHere(t, place) {
  await t.act("dictate");
  await hearsVoice(t, place);
  await t.act("dictate-done");
}

check("both dictionaries take words and drop them, and a dictation is written with their spelling", async (t) => {
  await useSpokenWords(t);
  await openAdvanced(t);
  await hasWords(t, "Shared dictionary", ["agentd"]);
  await addWords(t, "personal", "TypeScript, Kubernetes, ");
  await hasWords(t, "Your dictionary", ["Kubernetes", "TypeScript"]);
  equal(await t.evaluate(`document.querySelector('[data-words="personal"] input').value`), "", "the field after an add");
  await addWords(t, "shared", "Skydocked");
  await hasWords(t, "Shared dictionary", ["Skydocked", "agentd"]);
  await press(t, '[aria-label="Remove Kubernetes"]');
  await hasWords(t, "Your dictionary", ["TypeScript"]);
  equal(await t.evaluate("shared"), ["Skydocked", "agentd"], "personal words stay on this device");
  await addWords(t, "personal", "x".repeat(61));
  await t.see(`${OPEN_DIALOG} [role=alert]`, "is longer than 60 characters");
  await t.evaluate(`dictionaryTrouble = "agentd is stopped"`);
  await press(t, '[aria-label="Remove Skydocked"]');
  await t.see(`${OPEN_DIALOG} [role=alert]`, "agentd is stopped");
  await t.evaluate("dictionaryTrouble = null");
  await closeSettings(t);
  await t.evaluate(`voice.spoken = "Type script talks to Agentd"`);
  await dictateHere(t);
  await t.until(`${DRAFT} === "TypeScript talks to agentd"`);
  equal(await t.evaluate("cleanups"), [], "cleanup is off until it is switched on");
  await t.open(installed);
  await openVoice(t);
  await openAdvanced(t);
  await hasWords(t, "Your dictionary", ["TypeScript"]);
});
check("cleanup picks a provider, model and effort independently of chat", async (t) => {
  await useSpokenWords(t);
  await openAdvanced(t);
  await press(t, '[data-toggle="cleanup"]');
  const trigger = '[data-pick="cleanup-model"]';
  await t.evaluate(`document.querySelector('${trigger}').scrollIntoView({block: "center"})`);
  const chat = await t.evaluate(`document.querySelector('[data-action="model-picker"]').ariaLabel`);
  await press(t, trigger);
  await press(t, '[data-shelf="anthropic"]');
  await shoot(t, "cleanup-picker");
  await t.type("opu");
  await t.key("Enter");
  await t.gone(".cleanup-picker");
  await t.see(trigger, "Opus");
  await pickVoice(t, "cleanup-effort", "Low");
  await shoot(t, "cleanup-selected");
  await closeSettings(t);
  equal(await t.evaluate(`document.querySelector('[data-action="model-picker"]').ariaLabel`), chat, "chat model and effort");
  await t.open(installed);
  await dictateHere(t);
  await t.until("cleanups.length === 1");
  equal(await t.evaluate("cleanups[0].selection"), { provider: "claude-cli", model: "opus", effort: "low" }, "saved cleanup choice");
  await openVoice(t);
  await openAdvanced(t);
  await press(t, trigger);
  await press(t, ".picker-inherit");
  await t.see(trigger, "Same as the chat");
  equal(await has(t, '[data-pick="cleanup-effort"]'), false, "inherited effort");
});
check("the cleanup picker fits a narrow window and Escape keeps the current choice", async (t) => {
  await useSpokenWords(t);
  await openAdvanced(t);
  await press(t, '[data-toggle="cleanup"]');
  const trigger = '[data-pick="cleanup-model"]';
  await press(t, trigger);
  await t.until('document.activeElement.matches(".cleanup-picker input")');
  equal(await t.evaluate(OUTSIDE), 0, "parts outside the window");
  await t.key("Escape");
  await t.gone(".cleanup-picker");
  await t.see(trigger, "Same as the chat");
}, { width: 380, height: 620 });
check("cleanup sends the text and the nearby draft, and writes the answer", async (t) => {
  await useSpokenWords(t);
  await press(t, "[data-cloud-key=deepgram]");
  await saveVoiceKey(t, "deepgram");
  await t.until(`document.querySelector('${useModel("deepgram")}:enabled')`);
  await press(t, useModel("deepgram"));
  await openAdvanced(t);
  await addWords(t, "personal", "TypeScript, microphone");
  equal(await has(t, '[data-pick="cleanup-model"]'), false, "cleanup choices while it is off");
  await press(t, '[data-toggle="cleanup"]');
  await pickVoice(t, "cleanup-instructions", "Your own");
  await press(t, '[name="cleanup-custom"]');
  await t.type("Use British spelling.");
  await press(t, '[name="cleanup-cue"]');
  await t.type(", sorry");
  await closeSettings(t);
  await t.click("#composer-input");
  await t.type("Note:");
  await t.evaluate("cleanupHeld = true");
  await dictateHere(t, "for Deepgram");
  await t.see(".composer-note", "Cleaning up the text");
  await t.evaluate("cleanupHeld = false");
  await t.until(`${DRAFT} === "Note: Hello, from my microphone."`);
  const [{ selection, ...sent }] = await t.evaluate("cleanups");
  equal(sent, { transcript: "Hello from my microphone", draft: "Note:", words: ["microphone"], cue: "scratch that, sorry", instructions: "Use British spelling." }, "what is sent");
  await t.evaluate(`cleanupTrouble = "The model refused"`);
  await dictateHere(t, "for Deepgram");
  await seesToast(t, "Added without cleanup. The model refused");
  await t.until(`${DRAFT} === "Note: Hello, from my microphone. Hello from my microphone"`);
});
check("a cleanup that is cancelled leaves the draft alone", async (t) => {
  await useSpokenWords(t);
  await openAdvanced(t);
  await press(t, '[data-toggle="cleanup"]');
  await closeSettings(t);
  await t.evaluate("cleanupHeld = true");
  await dictateHere(t);
  await t.see(".composer-note", "Cleaning up the text");
  await t.act("dictate-cancel");
  await t.gone(".composer-note");
  await t.evaluate("cleanupHeld = false");
  await t.wait(200);
  equal(await t.evaluate(DRAFT), "", "the draft");
});
check("Copy and Play sit on a reply, and Play turns into Stop until the reply is read", async (t) => {
  await t.evaluate(`${standInSpeech}; navigator.clipboard.writeText = async (text) => { globalThis.copied = text; }`);
  const reply = '.msg.from-bot[data-kind="text"]';
  equal(await has(t, '.msg.from-user [data-action="read-aloud"]'), false, "Play on a message of the user");
  await press(t, `${reply} [data-action="copy-message"]`);
  await seesToast(t, "Copied message");
  equal(await t.evaluate("copied.length > 0"), true, "the copied text");
  await t.evaluate("voiceOf.held = true");
  await press(t, `${reply} [data-action="read-aloud"]`);
  await t.until(`document.querySelector('${reply} [aria-label="Stop reading"]')`);
  await t.evaluate("voiceOf.held = false");
  await t.until(`!Skydocked.state.reading`);
  const squash = (text) => text.replace(/\s+/g, "");
  const shown = await t.evaluate(`document.querySelector('${reply} .bubble').innerText`);
  equal(squash((await t.evaluate("voiceOf.said")).join("")), squash(shown), "what is said");
  await t.evaluate("voiceOf.voices = []");
  await press(t, `${reply} [data-action="read-aloud"]`);
  await seesToast(t, "Skydocked found no voice on this computer");
  await openVoice(t);
  await voiceTab(t, "read-aloud");
  await press(t, '[data-toggle="readAloud"]');
  await t.see(OPEN_DIALOG, "Replies have no Play button.");
  await closeSettings(t);
  equal(await has(t, '[data-action="read-aloud"]'), false, "Play while reading aloud is off");
  equal(await has(t, `${reply} [data-action="copy-message"]`), true, "Copy");
});
const PLAY = '.msg.from-bot [data-action="read-aloud"]';
const pickCard = (t, key) => press(t, `[data-voice="${key}"] .voice-pick`);
const chosenCard = (t, key) => t.until(`document.querySelector('[data-voice="${key}"].is-chosen')`);
async function readReply(t, text) {
  await t.until("globalThis.replyHere");
  await t.evaluate(`replyHere(${js(text)})`);
  await press(t, PLAY);
}
check("a Bot without a voice that works asks for one, and settings download it", async (t) => {
  await useSpokenWords(t);
  await closeSettings(t);
  await readReply(t, "What a relief!");
  await t.see(OPEN_DIALOG, "No voice is ready yet");
  await t.act("voice-settings");
  await t.until('document.querySelector("[data-download-pack=kokoro]:enabled")');
  await shoot(t, "missing");
  await press(t, "[data-download-pack=kokoro]");
  await t.until("globalThis.packDownload");
  await t.evaluate("packDownload.finish()");
  await pressed(t, "[data-use-voices=kokoro]");
  await closeSettings(t);
  await press(t, PLAY);
  await t.until("voice.spokenLocally");
  equal(await t.evaluate("voice.spokenLocally.voice"), "af_heart", "local voice");
  equal(await t.evaluate("asked"), [], "cloud requests");
});
check("voice models install, cancel, retry and are removed, and a Bot that loses its voice asks again", async (t) => {
  await useSpokenWords(t);
  await voiceTab(t, "read-aloud");
  await t.until('document.querySelector("[data-download-pack=kokoro]:enabled")');
  await shoot(t, "library");
  await press(t, "[data-download-pack=piper]");
  await t.until("globalThis.packDownload");
  await t.evaluate("packDownload.tell(25, 100)");
  await t.see('[role="progressbar"][aria-label="Piper"]', "25%");
  await t.evaluate("packDownload.tell(100, 100)");
  await t.see('[role="progressbar"][aria-label="Piper"]', "Installing");
  await press(t, '[aria-label="Cancel Piper"]');
  await t.see("[data-download-pack=piper]", "Retry");
  for (const pack of ["piper", "kokoro", "kitten"]) {
    await press(t, `[data-download-pack=${pack}]`);
    await t.evaluate("packDownload.finish()");
    await t.until(`document.querySelector("[data-use-voices=${pack}]")`);
  }
  await pressed(t, "[data-use-voices=piper]");
  await t.evaluate("voiceLoading = new Promise((resolve) => { globalThis.voiceLoaded = resolve; }); 0");
  await press(t, '[data-action="preview-voice"]');
  await t.see(OPEN_DIALOG, "Preparing the voice");
  await press(t, '[data-action="preview-voice"]');
  await t.see('[data-action="preview-voice"]', "Play");
  await t.evaluate("voiceLoaded(), voiceLoading = undefined");
  equal(await t.evaluate("voice.spokenLocally ?? null"), null, "speech after Stop while the model loads");
  await press(t, '[data-action="preview-voice"]');
  await t.until('document.body.innerText.includes("Ready in")');
  equal(await t.evaluate("voice.spokenLocally.voice"), "kristin", "the first voice of the model in use");
  await closeSettings(t);
  await t.reveal('[data-action="voice-menu"]');
  await t.act("voice-menu");
  await pickCard(t, "kitten/Luna");
  await chosenCard(t, "kitten/Luna");
  await t.key("Escape");
  await t.see('[data-action="voice-menu"]', "Luna");
  await t.open(installed);
  await t.until(`document.querySelector('[data-action="voice-menu"]')`);
  await t.reveal('[data-action="voice-menu"]');
  await t.see('[data-action="voice-menu"]', "Luna");
  await readReply(t, "Nice to meet you.");
  await t.until("voice.spokenLocally");
  equal(await t.evaluate("voice.spokenLocally"), { text: "Nice to meet you.", pack: "kitten", voice: "Luna", speed: 1 }, "Read aloud after a restart");
  await openVoice(t);
  await voiceTab(t, "read-aloud");
  await press(t, '[aria-label="Remove KittenTTS"]');
  await t.see(OPEN_DIALOG, "You will have to choose another voice");
  await press(t, ".dialog-small[open] .is-danger");
  await seesToast(t, "Chief of Staff needs a new voice");
  await closeSettings(t);
  await t.see(".voice-lost", "Luna needs KittenTTS, which is not downloaded. Choose another voice.");
  await t.evaluate("delete voice.spokenLocally");
  await press(t, PLAY);
  await t.see(".voice-reason", "Luna needs KittenTTS");
  equal(await t.evaluate("voice.spokenLocally ?? null"), null, "another voice without a question");
  await pickCard(t, "kokoro/bf_emma");
  await t.see(OPEN_DIALOG, "Done");
  await closeSettings(t);
  await press(t, PLAY);
  await t.until(`voice.spokenLocally?.voice === "bf_emma"`);
});
check("Conversation shows only the nine local picks and keeps Paradee Puck distinct from Kokoro Puck", async (t) => {
  await useSpokenWords(t);
  await t.evaluate(`for (const pack of ["kokoro", "paradee", "pico", "northern", "supertonic"]) localStorage.setItem("pack:" + pack, "installed");
    window.dispatchEvent(new Event("focus"))`);
  await closeSettings(t);
  await t.reveal('[data-action="voice-menu"]');
  await t.act("voice-menu");
  await t.until('document.querySelectorAll(".voice-card").length === 33');
  await t.evaluate('[...document.querySelectorAll(".voice-filters button")].find(b => b.textContent === "Conversation").click()');
  await t.until('document.querySelectorAll(".voice-card").length === 9');
  const picks = [
    "kokoro/bf_emma", "kokoro/bm_george", "northern/northern_english_male", "paradee/am_puck", "paradee/bm_fable",
    "pico/Otis", "supertonic/F1", "supertonic/F5", "supertonic/M4",
  ];
  equal(await t.evaluate('Array.from(document.querySelectorAll(".voice-card"), el => el.dataset.voice).sort()'), picks, "conversation voices");
  for (const key of picks) {
    const [pack, voice] = key.split("/");
    await press(t, `[data-voice="${key}"] .voice-play`);
    await t.until(`voice.spokenLocally?.voice === "${voice}"`);
    equal(await t.evaluate("voice.spokenLocally"), { text: "Hello, how are you today? How may I help you?", pack, voice, speed: 1 }, key);
  }
  await t.evaluate("delete voice.spokenLocally");
  await pickCard(t, "paradee/am_puck");
  await chosenCard(t, "paradee/am_puck");
  await t.key("Escape");
  await readReply(t, "Nice to meet you.");
  await t.until("voice.spokenLocally");
  equal(await t.evaluate("voice.spokenLocally"), { text: "Nice to meet you.", pack: "paradee", voice: "am_puck", speed: 1 }, "Puck model");
});
check("a sample plays without a choice, one at a time, and Tab reaches one card with two buttons", async (t) => {
  await useSpokenWords(t);
  await t.evaluate(`localStorage.setItem("pack:kokoro", "installed"); window.dispatchEvent(new Event("focus"))`);
  await closeSettings(t);
  await t.reveal('[data-action="voice-menu"]');
  await t.act("voice-menu");
  await t.until(`document.querySelectorAll(".voice-card").length === 26`);
  equal(await t.evaluate("document.activeElement.type"), "range", "focus when the picker opens");
  equal(await has(t, '[data-action="language-menu"]'), false, "the Language row");
  const active = `[document.activeElement.closest("[data-voice]")?.dataset.voice, document.activeElement.className]`;
  await t.key("Tab");
  equal(await t.evaluate(active), ["kokoro/af_heart", "voice-pick"], "the first Tab");
  await t.key("Tab");
  equal(await t.evaluate(active), ["kokoro/af_heart", "voice-play"], "the second Tab");
  await t.key("ArrowRight");
  await t.key("ArrowDown");
  equal(await t.evaluate(active), ["kokoro/af_bella", "voice-play"], "after two arrows");
  equal(await t.evaluate("document.activeElement.ariaLabel"), "Play a sample of Bella", "the label of Play");
  equal(await t.evaluate(`document.querySelector('[data-voice="kokoro/af_heart"] .voice-pick').ariaLabel`), "Heart, Bright, lively, Kokoro · US, used by Chief of Staff", "the label of a card");
  await t.key("Enter");
  await t.until(`voice.spokenLocally?.voice === "af_bella"`);
  equal(await t.evaluate("voice.spokenLocally.text"), "Hello, how are you today? How may I help you?", "the line");
  await press(t, '[data-voice="kokoro/af_kore"] .voice-play');
  await t.until(`voice.spokenLocally.voice === "af_kore"`);
  equal(await t.evaluate(`document.querySelectorAll('.voice-play[aria-label^="Stop"]').length <= 1`), true, "samples at once");
  await chosenCard(t, "kokoro/af_heart");
  await t.key("Escape");
  await t.gone(".menu");
  equal(await t.evaluate("document.activeElement.dataset.action"), "voice-menu", "focus after Escape");
});
/** Runs after spokenWords. The first xAI key is missing, and a named account is the default. */
function xaiAccount() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  const account = (id, label) => ({ provider: "xai", id, label, isDefault: id === "work", login: null, key: null });
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => {
    const answer = await invoke(command, args);
    return command === "provider_overview" ? { ...answer, accounts: [account("primary", "Main"), account("work", "Work")] } : answer;
  };
}
check("the voices of xAI are there when only a named default account has a key", async (t) => {
  await useSpokenWords(t);
  await beforeLoad(t, `(${xaiAccount})();`);
  await t.open(installed);
  await t.reveal('[data-action="voice-menu"]');
  await t.act("voice-menu");
  await pickCard(t, "xai/rex");
  await chosenCard(t, "xai/rex");
});
check("a hosted voice gets the text of the reply only, and says why it fails", async (t) => {
  await useSpokenWords(t);
  await press(t, "[data-cloud-key=xai]");
  await saveVoiceKey(t, "xai");
  await seesToast(t, "Saved the xAI Grok key");
  await closeSettings(t);
  await t.reveal('[data-action="voice-menu"]');
  await t.act("voice-menu");
  await pickCard(t, "xai/rex");
  await t.key("Escape");
  await t.until("globalThis.replyHere");
  await t.evaluate(`replyHere("The build is **green**.\\n\\n\`\`\`sh\\nnpm test\\n\`\`\`\\n\\nShip it today.")`);
  const reply = '.msg.from-bot:has([data-action="read-aloud"])';
  const approvePlayback = async () => {
    await press(t, `${reply} [data-action="read-aloud"]`);
    await t.see(OPEN_DIALOG, "Send this reply to xAI?");
    await submit(t);
  };
  await press(t, `${reply} [data-action="read-aloud"]`);
  await t.see(OPEN_DIALOG, "Google");
  await cancel(t);
  equal(await t.evaluate("asked"), [], "hosted speech after declining");
  await t.evaluate("speechHeld = true");
  await approvePlayback();
  await t.see("#status", "Reading aloud");
  await t.until("CSS.highlights.has('reading')");
  await t.evaluate("speechHeld = false");
  await t.gone('[data-action="read-stop"]');
  equal(await t.evaluate("asked"), [["xai", "rex", "The build is green."], ["xai", "rex", "Ship it today."]], "what is sent, without the code");
  await t.evaluate(`speechTrouble = "xai has no API key"`);
  await approvePlayback();
  await seesToast(t, "xai has no API key");
  await t.gone('[data-action="read-stop"]');
  await t.evaluate("speechTrouble = null; speechHeld = true; asked.length = 0");
  await approvePlayback();
  await t.until("CSS.highlights.has('reading')");
  await t.evaluate(HIDE_MAIN);
  await t.until("!CSS.highlights.has('reading')");
  for (let turns = 0; turns < 12; turns += 1) {
    await t.evaluate("asked.length = 0; firstSpeech = new Promise((resolve) => (globalThis.answerSpeech = resolve)); undefined");
    await approvePlayback();
    await t.until("asked.length === 1");
    const sent = await t.evaluate(`(async () => {
      answerSpeech();
      for (let turn = 0; turn < ${turns}; turn += 1) await null;
      ${HIDE_MAIN};
      return asked.length;
    })()`);
    await t.gone('[data-action="read-stop"]');
    equal(await t.evaluate("asked.length"), sent, `passages sent after the window hides, ${turns} turns after the first answer`);
  }
  await t.evaluate("asked.length = 0; firstSpeech = null");
  await approvePlayback();
  await t.until("CSS.highlights.has('reading')");
  await openVoice(t);
  await press(t, "[data-cloud-key=xai]");
  await press(t, "#setup-xai .pill.is-quiet");
  await seesToast(t, "Chief of Staff needs a new voice");
});

const LOGIN = `${OPEN_DIALOG} [data-toggle="login"]`;
const loginIs = (t, on) => t.until(`document.querySelector(${js(LOGIN)})?.ariaChecked === "${on}"`);
check("Open at login shows the entry of the desktop, also when it changes outside Skydocked", async (t) => {
  await desktopApp(t);
  await loginIs(t, false);
  await press(t, LOGIN);
  await loginIs(t, true);
  await openDesktopSettings(t);
  await loginIs(t, true);
  await t.key("Escape");
  await t.gone("dialog[open]");
  await t.evaluate(`localStorage.setItem("login-entry", "false")`);
  await t.key(",", { ctrl: true });
  await loginIs(t, false);
  await press(t, LOGIN);
  await loginIs(t, true);
  await press(t, LOGIN);
  await loginIs(t, false);
  equal(await t.evaluate(`localStorage.getItem("login-entry")`), "false", "the entry");
  await t.evaluate(`localStorage.setItem("login-entry", "true"); dispatchEvent(new Event("focus"))`);
  await loginIs(t, true);
});
check("Open at login keeps its position and says why when the entry cannot be changed", async (t) => {
  await desktopApp(t);
  for (const on of [false, true]) {
    await t.evaluate(`localStorage.setItem("login-entry", "${on}")`);
    await openDesktopSettings(t);
    await loginIs(t, on);
    await t.evaluate(`trouble = "Skydocked cannot change the entry while it is ${on}"`);
    await press(t, LOGIN);
    await seesToast(t, `Skydocked cannot change the entry while it is ${on}`);
    await loginIs(t, on);
  }
  await t.evaluate(`localStorage.setItem("login-entry", "null")`);
  await openDesktopSettings(t);
  await t.see(`${OPEN_DIALOG} .setting-row:has([data-toggle="login"])`, "The login entry could not be read");
});

check("the browser preview shows the setup wizard only when the address asks for it", async (t) => {
  await settledWithoutWizard(t, "wizard in the preview");
  await t.open(`${page}?onboarding`);
  await openAccounts(t);
  await t.see(WIZARD, "Claude Code");
  await t.act("start-demo");
  await t.gone(WIZARD);
  equal(await t.evaluate("document.activeElement.id"), "composer-input", "focus");
});

const POINT = { query: "theme=dark&demo&point=screen" };
const askAboutScreen = async (t) => {
  await t.type("Where do I export?");
  await t.key("Enter");
  await t.see(".pac-status", "Looking at your screen");
  await t.see(".pac-answer", "Press Export");
};

check("a question about the screen is answered with drawings on it", async (t) => {
  await askAboutScreen(t);
  const kinds = await t.evaluate(`[...new Set([...document.querySelectorAll(".pac-annotations [data-kind]")].map((el) => el.dataset.kind))].sort()`);
  equal(kinds, ["arrow", "box", "card", "circle", "freehand", "model3d", "pointer"], "the drawings");
  for (const [width, height] of [[1920, 1080], [1000, 900], [1366, 768]]) {
    await t.resize(width, height, 1.5);
    await t.settle();
    const [x, y] = await t.evaluate(`(() => {
      const screen = document.querySelector(".pac-screen").getBoundingClientRect();
      const tip = document.querySelector(".pac-pointer").getBoundingClientRect();
      return [(tip.x - screen.x) / screen.width, (tip.y - screen.y) / screen.height].map((part) => Math.round(part * 100) / 100);
    })()`);
    equal([x, y], [0.84, 0.19], `where the pointer is at ${width} by ${height}`);
  }
}, POINT);
check("Clear removes the drawings and keeps the screen", async (t) => {
  await askAboutScreen(t);
  await t.mark(`[...document.querySelectorAll(".pac-pill footer button")].find((el) => el.innerText === "Clear")`);
  await t.until(`!document.querySelector(".pac-annotations, .pac-answer")`);
  equal(await t.evaluate(`[document.querySelectorAll(".pac-screen canvas").length, document.activeElement.tagName]`), [1, "INPUT"], "the screen and the focus");
}, POINT);
check("Escape dismisses Point & Chat at once, also while it answers", async (t) => {
  await t.type("Where do I export?");
  await t.key("Enter");
  await t.key("Escape", { navigates: true });
  await t.until(`!document.querySelector(".pac") && document.querySelector("#composer-input")`);
}, POINT);
check("a 3D model turns with the mouse and the arrow keys", async (t) => {
  await askAboutScreen(t);
  await t.wait(1500);
  const model = `document.querySelector(".pac-model")`;
  const seen = () => t.evaluate(`${model}.toDataURL()`);
  const still = await seen();
  equal((await seen()) === still, true, "the model rests");
  const [x, y] = await t.evaluate(`(() => { const box = ${model}.getBoundingClientRect(); return [box.x + box.width / 2, box.y + box.height / 2]; })()`);
  await t.mouse("mouseMoved", x, y);
  await t.mouse("mousePressed", x, y, "left");
  await t.mouse("mouseMoved", x + 40, y, "left");
  await t.mouse("mouseReleased", x + 40, y, "left");
  await t.settle();
  const dragged = await seen();
  equal(dragged === still, false, "the model stayed as it was after a drag");
  await t.evaluate(`${model}.focus()`);
  await t.key("ArrowLeft");
  equal((await seen()) === dragged, false, "the model stayed as it was after a key");
}, POINT);
check("Point & Chat asks for typing when there is no voice input", async (t) => {
  await t.call("Page.addScriptToEvaluateOnNewDocument", { source: "window.SpeechRecognition = window.webkitSpeechRecognition = undefined" });
  await t.open(t.url);
  await t.click('[aria-label="Hold to talk"]');
  await t.see(".pac-status", "Voice is not available here. Type your question.");
  await t.click('[aria-label="Question about your screen"]');
  await askAboutScreen(t);
  await t.gone(".pac-status");
}, POINT);

const IMPORTS = "skydocked-imports";
/** Keeps the text of the last file the page offers for download in `window.saved`. */
const keepLastFile = (t) => t.evaluate(`{
  const createObjectURL = URL.createObjectURL;
  URL.createObjectURL = (blob) => { window.saved = blob.text(); return createObjectURL.call(URL, blob); };
}`);
const currentWorld = async (t) => JSON.parse(await stored(t, "skydocked")).value.world.conversations;
const savedFile = (t) => t.evaluate(`window.saved`);
async function openBackup(t) {
  await t.key(",", { ctrl: true });
  await t.act("backup");
  await t.see(".dialog-backup", "Backup and import");
}
async function chooseFile(t, name, content) {
  await t.evaluate(`{
    const files = new DataTransfer();
    files.items.add(new File([${js(typeof content === "string" ? content : js(content))}], ${js(name)}));
    const input = document.querySelector("[data-import-file]");
    input.files = files.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }`);
}
const previewStates = (t) => t.evaluate(`[...document.querySelectorAll(".import-preview .setting-row")].map((el) => el.innerText.split("\\n").at(-1).trim())`);
const conversationFile = (name, ...texts) => ({
  format: "skydocked-conversation", version: 1, exportedAt: "2026-12-01T09:00:00.000Z", bot: { id: "from-elsewhere", name },
  items: texts.map((md, i) => ({ id: `m${i}`, kind: "text", from: "bot", md })),
});

check("a backup of this Skydocked is all duplicates, and importing a changed one replaces nothing", async (t) => {
  await t.send("Hello there");
  await t.until(`Skydocked.messages().at(-1).from === "bot"`, 6000);
  await keepLastFile(t);
  await openBackup(t);
  await t.act("save-workspace");
  await seesToast(t, "Downloading skydocked-backup-");
  const backup = JSON.parse(await savedFile(t));
  await chooseFile(t, "backup.json", backup);
  await t.see(".import-preview", "There is nothing new to add.");
  const states = await previewStates(t);
  equal([states.length, states.filter((state) => !["Already in Skydocked", "No messages"].includes(state))], [backup.conversations.length, []], "states");
  equal(await has(t, '[data-action="confirm-import"]:disabled'), true, "import is disabled");

  const world = await currentWorld(t);
  const { bot, items } = backup.conversations.find(({ items }) => items.some(({ kind }) => kind === "text"));
  items.find(({ kind }) => kind === "text").md = "Changed on another computer";
  await chooseFile(t, "backup.json", backup);
  await t.see(".import-preview", "1 will be added.");
  await t.act("confirm-import");
  await seesToast(t, "Imported 1 conversation");
  equal(await currentWorld(t), world, "the current conversations");

  await reload(t);
  equal(await currentWorld(t), world, "the current conversations after a reload");
  await openBackup(t);
  await t.see('.dialog-backup [data-action="view-copy"]', "View");
  await chooseFile(t, "backup.json", backup);
  await t.see(".import-preview", "Already imported");
  equal(await has(t, '[data-action="confirm-import"]:disabled'), true, "import is disabled");
  await t.act("view-copy");
  await t.see(".dialog-file", `${bot.name}`);
  await t.see(".imported-transcript", "Changed on another computer");
}, SAVED_THEME);
check("a conversation is saved as a web page, as Markdown and as JSON", async (t) => {
  await keepLastFile(t);
  await openBackup(t);
  const starts = { HTML: "<!doctype html>", Markdown: "# ", JSON: `{\n  "format": "skydocked-conversation"` };
  for (const [format, start] of Object.entries(starts)) {
    await t.click('[data-pick="backup-format"]');
    await t.pick(format);
    await t.act("save-conversation");
    equal((await savedFile(t)).slice(0, start.length), start, format);
  }
}, SAVED_THEME);
check("an imported copy cannot run what it holds, and is removed on its own", async (t) => {
  await openBackup(t);
  await chooseFile(t, "pip.json", conversationFile("Pip", `<img src=x onerror="window.ran = true"><script>window.ran = true</script>`));
  await t.see(".import-preview", "1 will be added.");
  await t.act("confirm-import");
  await t.see('.dialog-backup [data-action="view-copy"]', "View");
  await t.act("view-copy");
  await t.see(".imported-transcript", "<img src=x");
  equal(await t.evaluate(`[window.ran ?? false, document.querySelectorAll(".imported-transcript :is(img, script)").length]`), [false, 0], "what ran");
  await t.key("Escape");
  await t.gone(".dialog-file");
  await chooseFile(t, "again.json", { ...conversationFile("Pip", "Hi"), items: JSON.parse(await stored(t, IMPORTS)).value[0].items });
  await t.see(".import-preview", "Already imported");
  await t.act("remove-copy");
  await t.click(`${OPEN_DIALOG}:not(.dialog-backup, .dialog-settings) [type="submit"]`);
  await t.gone('[data-action="view-copy"]');
  await t.see(".import-preview", "1 will be added.");
  equal(JSON.parse(await stored(t, IMPORTS)).value, [], "copies");
}, SAVED_THEME);
check("a file can be imported over plain HTTP from another computer", async (t) => {
  await t.open(t.url.replace("127.0.0.1", "skydocked.test"));
  equal(await t.evaluate("isSecureContext"), false, "secure page");
  await openBackup(t);
  await chooseFile(t, "pip.json", conversationFile("Pip", "Hi"));
  await t.see(".import-preview", "1 will be added.");
  await t.act("confirm-import");
  await t.see('.dialog-backup [data-action="view-copy"]', "View");
}, SAVED_THEME);
check("a file that is not a good export is refused and says why", async (t) => {
  await openBackup(t);
  for (const [content, reason] of [
    ["{", "not complete JSON"],
    [{ hello: 1 }, "not a Skydocked conversation or backup"],
    [{ ...conversationFile("Pip", "Hi"), version: 9 }, "version 9"],
    [conversationFile("Pip", 4), "file.items[0].md is not"],
    ["x".repeat(2 * 1024 * 1024 + 1), "larger than 2 MB"],
  ]) {
    await chooseFile(t, "wrong.json", content);
    await t.see('.backup-note[role="alert"]', reason);
    equal(await has(t, ".import-preview"), false, "a preview");
  }
  equal(await stored(t, IMPORTS), null, "copies");
}, SAVED_THEME);
check("an import that cannot be saved adds nothing and says so", async (t) => {
  await openBackup(t);
  await chooseFile(t, "pip.json", conversationFile("Pip", "Hi"));
  await t.see(".import-preview", "1 will be added.");
  await t.evaluate(`Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); }`);
  await t.act("confirm-import");
  await t.see('.backup-note[role="alert"]', "pip.json was not imported. The copies could not be saved.");
  equal(await has(t, '[data-action="view-copy"]'), false, "a copy");
}, SAVED_THEME);
check("imported copies cannot fill the storage the conversations use", async (t) => {
  await openBackup(t);
  for (const name of ["One", "Two"]) {
    await chooseFile(t, `${name}.json`, conversationFile(name, name + "é".repeat(600_000)));
    await t.see(".import-preview", "1 will be added.");
    await t.act("confirm-import");
    if (name === "One") await t.see('.dialog-backup [data-action="view-copy"]', "View");
  }
  await t.see('.backup-note[role="alert"]', "up to 2 MB together");
  equal(JSON.parse(await stored(t, IMPORTS)).value.map(({ bot }) => bot.name), ["One"], "copies");
}, SAVED_THEME);
check("an import keeps the copy that another tab saves at the same time", async (t) => {
  await openBackup(t);
  await chooseFile(t, "one.json", conversationFile("One", "Hi"));
  await t.see(".import-preview", "1 will be added.");
  await t.act("confirm-import");
  await t.see('.dialog-backup [data-action="view-copy"]', "View");
  await t.evaluate(`new Promise((held) => {
    navigator.locks.request(${js(IMPORTS)}, () => new Promise((release) => { window.releaseLock = release; held(); }));
  })`);
  await chooseFile(t, "two.json", conversationFile("Two", "Hello"));
  await t.see(".import-preview", "1 will be added.");
  await t.act("confirm-import");
  await t.see('[data-action="confirm-import"]:disabled', "Import 1 conversation");
  const saved = JSON.parse(await stored(t, IMPORTS));
  equal(saved.value.map(({ bot }) => bot.name), ["One"], "copies while the other tab saves");
  const [one] = saved.value;
  await t.evaluate(`localStorage.setItem(${js(IMPORTS)}, ${js(js({ ...saved, value: [one, { ...one, id: "other", bot: { id: "third", name: "Three" } }] }))})`);
  await t.evaluate("releaseLock()");
  await t.see('.dialog-backup [aria-label="View the copy of Two"]', "View");
  await seesToast(t, "Imported 1 conversation");
  equal(JSON.parse(await stored(t, IMPORTS)).value.map(({ bot }) => bot.name), ["One", "Three", "Two"], "copies");
}, SAVED_THEME);
check("the import preview follows a copy that another tab removes", async (t) => {
  await openBackup(t);
  const file = conversationFile("One", "Hi");
  await chooseFile(t, "one.json", file);
  await t.see(".import-preview", "1 will be added.");
  await t.act("confirm-import");
  await t.see('.dialog-backup [data-action="view-copy"]', "View");
  await chooseFile(t, "one.json", file);
  await t.see(".import-preview", "There is nothing new to add.");
  await t.evaluate(`{
    const otherTab = document.body.appendChild(document.createElement("iframe"));
    otherTab.contentWindow.localStorage.removeItem(${js(IMPORTS)});
  }`);
  await t.see(".import-preview", "1 will be added.");
  equal(await has(t, '.dialog-backup [data-action="view-copy"]'), false, "the removed copy is still listed");
}, SAVED_THEME);
check("a file that is read slowly does not replace the one chosen after it", async (t) => {
  await openBackup(t);
  await t.evaluate(`{
    const { arrayBuffer } = Blob.prototype;
    Blob.prototype.arrayBuffer = async function () {
      if (this.name === "slow.json") await new Promise((resolve) => { window.finishSlow = resolve; });
      return arrayBuffer.call(this);
    };
  }`);
  await chooseFile(t, "slow.json", conversationFile("Slow", "Hi"));
  await chooseFile(t, "fast.json", conversationFile("Fast", "Hi"));
  await t.see(".import-preview", "fast.json has 1 conversation.");
  await t.evaluate("finishSlow()");
  await t.wait(200);
  await t.see(".import-preview", "fast.json has 1 conversation.");
}, SAVED_THEME);

/** Runs after freshInstall. Each write of the copies waits until the check answers it. */
function heldCopies() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  globalThis.copyWrites = [];
  globalThis.__TAURI_INTERNALS__.invoke = (command, args) =>
    command === "save_document" && args.key === "skydocked-imports"
      ? new Promise((resolve, reject) => globalThis.copyWrites.push({ resolve, reject }))
      : invoke(command, args);
}
/** Runs after freshInstall. No conversation loads until the check calls `window.loadConversations`. */
function heldConversations() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  const held = (globalThis.heldFollows = []);
  globalThis.loadConversations = () => held.splice(0).forEach((args) => invoke("follow", args));
  globalThis.sayTo = ({ updates }, text) => updates.onmessage({
    kind: "events", events: [{ kind: "assistant_message", seq: 1, at: "2026-12-01T09:00:00.000Z", content: [{ type: "text", text }] }],
  });
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => (command === "follow" ? held.push(args) && null : invoke(command, args));
}
async function openDesktopBackup(t, shell) {
  await beforeLoad(t, `(${standInShell})(); (${freshInstall})(); (${shell})();`);
  await t.open(installed);
  await t.see(WIZARD, "Welcome to Skydocked");
  await t.key("Escape");
  await t.gone("dialog[open]");
  await openBackup(t);
}
const answerCopyWrite = async (t, how) => {
  await t.until("copyWrites.length > 0");
  await t.evaluate(`copyWrites.shift().${how}("disk full")`);
};

check("the desktop app says a copy is imported only when it is on the disk", async (t) => {
  await openDesktopBackup(t, heldCopies);
  await chooseFile(t, "pip.json", conversationFile("Pip", "Hi"));
  await t.see(".import-preview", "1 will be added.");
  await t.act("confirm-import");
  await t.until("copyWrites.length === 1");
  equal(await has(t, '[data-action="view-copy"]'), false, "a copy before it is saved");
  equal(await has(t, '[data-action="cancel-import"]:disabled'), true, "cancel is disabled while it is saved");
  await answerCopyWrite(t, "reject");
  await answerCopyWrite(t, "resolve");
  await t.see('.backup-note[role="alert"]', "pip.json was not imported. The copies could not be saved.");
  equal(await has(t, '[data-action="view-copy"]'), false, "a copy after the disk failed");
  await t.act("confirm-import");
  await answerCopyWrite(t, "resolve");
  await seesToast(t, "Imported 1 conversation");
  await t.see('.dialog-backup [data-action="view-copy"]', "View");
});
check("the desktop app says when the disk may hold a copy that was not imported", async (t) => {
  await openDesktopBackup(t, heldCopies);
  await chooseFile(t, "pip.json", conversationFile("Pip", "Hi"));
  await t.see(".import-preview", "1 will be added.");
  await t.act("confirm-import");
  await answerCopyWrite(t, "reject");
  await t.until("copyWrites.length === 1");
  equal(await has(t, '.backup-note[role="alert"]'), false, "an answer before the undo is saved");
  await answerCopyWrite(t, "reject");
  await t.see('.backup-note[role="alert"]', "pip.json may not be imported.");
  equal(await has(t, '[data-action="view-copy"]'), false, "a copy");
});
check("a backup and an import wait for conversations that have not loaded", async (t) => {
  await openDesktopBackup(t, heldConversations);
  await t.see(".dialog-backup", "A backup needs every conversation. Not loaded yet:");
  equal(await has(t, '[data-action="save-workspace"]:disabled'), true, "the backup is disabled");
  const id = await t.evaluate("heldFollows[0].botId");
  await chooseFile(t, "pip.json", { ...conversationFile("Pip", "Hi"), bot: { id, name: "Pip" } });
  await t.see(".import-preview", "1 cannot be compared until the current conversation has loaded.");
  equal([await previewStates(t), await has(t, '[data-action="confirm-import"]:disabled')], [["Not compared yet"], true], "the preview");
  await t.evaluate("loadConversations()");
  await t.see(".import-preview", "1 will be added.");
  await t.until(`!document.querySelector('[data-action="save-workspace"]').disabled`);
});
check("the import preview follows a conversation that changes while it is open", async (t) => {
  await openDesktopBackup(t, heldConversations);
  const id = await t.evaluate("(window.followed = heldFollows[0]).botId");
  await t.evaluate("loadConversations()");
  const file = conversationFile("Pip", "Hi");
  await chooseFile(t, "pip.json", { ...file, bot: { id, name: "Pip" }, items: [{ ...file.items[0], id: "t1" }] });
  await t.see(".import-preview", "1 will be added.");
  await t.evaluate(`sayTo(followed, "Hi")`);
  await t.see(".import-preview", "Already in Skydocked");
  equal(await has(t, '[data-action="confirm-import"]:disabled'), true, "import is disabled");
});

const sidebarWidth = (width) => `document.getElementById("sidebar").offsetWidth === ${width}`;
const expanded = (t) => t.evaluate(`document.querySelector('[data-action="toggle-sidebar"]').ariaExpanded`);
const sidebarMotion = `document.getElementById("sidebar").getAnimations({ subtree: true }).filter((one) => one instanceof CSSTransition).length`;
async function pressB(t, modifiers) {
  for (const type of ["rawKeyDown", "keyUp"]) await t.call("Input.dispatchKeyEvent", { type, key: "b", modifiers, windowsVirtualKeyCode: 66 });
}
const TOGGLES = { "the button": (t) => t.act("toggle-sidebar"), "Ctrl B": (t) => pressB(t, 2), "Cmd B": (t) => pressB(t, 4) };
for (const [name, toggle] of Object.entries(TOGGLES))
  check(`${name} collapses and expands the sidebar`, async (t) => {
    await t.until(sidebarWidth(280));
    equal(await expanded(t), "true", "aria-expanded at the start");
    await toggle(t);
    await t.until(sidebarWidth(88));
    equal(await expanded(t), "false", "aria-expanded when collapsed");
    await toggle(t);
    await t.until(sidebarWidth(280));
    equal(await expanded(t), "true", "aria-expanded when expanded");
  });
check("the sidebar passes through the widths between collapsed and expanded", async (t) => {
  await t.evaluate(`window.widths = []; new ResizeObserver(([{ target }]) => widths.push(target.offsetWidth)).observe(document.getElementById("sidebar"))`);
  for (const width of [88, 280]) {
    await t.evaluate("widths.length = 0");
    await t.act("toggle-sidebar");
    await t.until(sidebarWidth(width));
    equal(await t.evaluate("widths.some((width) => width > 100 && width < 270)"), true, `a width between on the way to ${width}`);
  }
});
check("a collapsed sidebar stays collapsed after a reload, and an expanded one expanded", async (t) => {
  await beforeLoad(t, `window.motions = []; document.addEventListener("transitionrun", ({ target }) => target.closest("#sidebar") && motions.push(target.className), true)`);
  await reload(t);
  for (const width of [88, 280]) {
    await t.act("toggle-sidebar");
    await t.until(`${sidebarWidth(width)} && motions.length > 0`);
    await reload(t);
    equal(await t.evaluate(sidebarWidth(width)), true, `${width} wide right after the reload`);
    await t.wait(300);
    equal(await t.evaluate("motions"), [], `what moves on a load ${width} wide`);
  }
});
check("focus moves to the toggle when the control that has it leaves the sidebar", async (t) => {
  const focused = "document.activeElement.id";
  const focus = (what) => t.evaluate(`document.querySelector(${js(what)}).focus()`);
  await focus('#sidebar [data-action="open-palette"]');
  await pressB(t, 2);
  await t.until(sidebarWidth(88));
  equal(await t.evaluate(focused), "sidebar-toggle", "focus after a collapse from Search");
  await focus('#sidebar .only-compact[data-action="open-palette"]');
  await pressB(t, 2);
  await t.until(sidebarWidth(280));
  equal(await t.evaluate(focused), "sidebar-toggle", "focus after an expansion from Search");
  await t.resize(800, 912);
  await t.until(sidebarWidth(88));
  await pressB(t, 2);
  await t.until(sidebarWidth(280));
  await focus('#sidebar [data-action="open-palette"]');
  await t.key("Escape");
  await t.until(sidebarWidth(88));
  equal(await t.evaluate(focused), "sidebar-toggle", "focus after Escape closes the open rail");
  await t.resize(500, 912);
  await t.until(`document.getElementById("sidebar").inert`);
  equal(await t.evaluate(focused), "menu-button", "focus in a narrow window");
  await t.resize(800, 912);
  await t.until(`!document.getElementById("sidebar").inert`);
  equal(await t.evaluate(focused), "sidebar-toggle", "focus back in a small window");
});
for (const [width, wide] of [[1000, 88], [800, 280]])
  check(`the sidebar toggle works beside open Bot details at ${width} wide`, async (t) => {
    await t.act("toggle-details");
    await t.until(`!document.getElementById("details").inert`);
    await t.click("#sidebar-toggle");
    await t.until(sidebarWidth(wide));
  }, { width });
check("the sidebar changes at once with reduced motion", async (t) => {
  await t.call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await t.act("toggle-sidebar");
  await t.wait(50);
  equal(await t.evaluate(sidebarWidth(88)), true, "collapsed after 50 ms");
});
check("the sidebar changes at once on a frozen page", async (t) => {
  await t.act("toggle-sidebar");
  equal(await t.evaluate(sidebarMotion), 0, "transitions");
  equal(await t.evaluate(sidebarWidth(88)), true, "collapsed");
}, { query: "freeze" });
check("the rail of a small window opens over the chat and leaves the saved choice alone", async (t) => {
  const chat = `(({ x, width }) => [x, width])(document.getElementById("chat").getBoundingClientRect())`;
  const before = await t.evaluate(chat);
  for (const toggle of Object.values(TOGGLES)) {
    await t.until(sidebarWidth(88));
    await toggle(t);
    await t.until(sidebarWidth(280));
    equal(await expanded(t), "true", "aria-expanded over the chat");
    equal(await t.evaluate(chat), before, "place of the chat");
    await toggle(t);
  }
  await t.act("toggle-sidebar");
  await t.until(sidebarWidth(280));
  await t.click('#sidebar [data-bot="tally"]');
  await t.until(sidebarWidth(88));
  await t.resize(1200, 912);
  await t.until(sidebarWidth(280));
}, { width: 800 });
check("the drawer of a narrow window opens and closes with every toggle and gives focus back", async (t) => {
  const shut = `document.getElementById("sidebar").inert && document.getElementById("sidebar").getBoundingClientRect().right <= 0`;
  const open = `!document.getElementById("sidebar").inert && document.getElementById("sidebar").getBoundingClientRect().x === 0`;
  await t.until(shut);
  for (const close of [...Object.values(TOGGLES), (page) => page.key("Escape")]) {
    await t.act("open-drawer");
    await t.until(open);
    equal(await t.evaluate(`document.activeElement.id`), "sidebar-toggle", "what has focus in the drawer");
    await close(t);
    await t.until(shut);
    equal(await t.evaluate(`document.activeElement.id`), "menu-button", "what has focus");
  }
  for (const toggle of [TOGGLES["Ctrl B"], TOGGLES["Cmd B"]]) {
    await toggle(t);
    await t.until(open);
    await toggle(t);
    await t.until(shut);
  }
}, { width: 500 });
const sidebarFaults = `(() => {
  const side = document.getElementById("sidebar");
  const seen = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const name = (el) => el.dataset.bot || el.dataset.action || el.textContent;
  const edge = side.getBoundingClientRect();
  const buttons = [...side.querySelectorAll("button")].filter(seen).map((el) => ({ el, box: el.getBoundingClientRect() }));
  const texts = [...side.querySelectorAll("*")].filter((el) => seen(el) && [...el.childNodes].some((node) => node.nodeType === 3 && node.data.trim()));
  return [
    ...buttons.filter(({ box }) => box.left < edge.left || box.right > edge.right).map(({ el }) => name(el) + " crosses the edge"),
    ...buttons.filter(({ el, box }) => !el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))).map(({ el }) => name(el) + " is covered"),
    ...buttons.flatMap(({ el, box }, at) => buttons.slice(at + 1)
      .filter(({ box: other }) => box.left < other.right && other.left < box.right && box.top < other.bottom && other.top < box.bottom)
      .map((other) => name(el) + " overlaps " + name(other.el))),
    ...(side.offsetWidth > 100 ? [] : texts.filter((el) => el.scrollWidth > el.clientWidth || el.getBoundingClientRect().right > edge.right).map((el) => el.textContent + " is clipped")),
  ];
})()`;
for (const [name, size] of Object.entries({ "a wide window": {}, "a small window": { width: 800 } }))
  check(`no text is clipped and no button overlaps in the sidebar of ${name}`, async (t) => {
    await botMenu(t, "quill", "Pin");
    await botMenu(t, "tally", "Pin");
    await botMenu(t, "fern", "Move to new section");
    await fill(t, "name", "A section with a very long name indeed");
    await submit(t);
    await botMenu(t, "juno", "Archive");
    await t.click("#archived summary");
    for (let step = 0; step < 2; step++) {
      await t.until(`${sidebarMotion} === 0`);
      equal(await t.evaluate(sidebarFaults), [], `faults at ${await t.evaluate(`document.getElementById("sidebar").offsetWidth`)} wide`);
      await t.act("toggle-sidebar");
    }
  }, size);

const files = await mkdtemp(join(tmpdir(), "skydocked-files-"));
const fileAt = (name) => join(files, name);
await writeFile(fileAt("report.pdf"), "%PDF-1.7\n");
await writeFile(fileAt("main.rs"), "fn main() {}\n");
await writeFile(fileAt("song.mp3"), "ID3\0\0\0");
await writeFile(fileAt("huge.pdf"), "%PDF-1.7\n");
await truncate(fileAt("huge.pdf"), 100_000_001);
await writeFile(fileAt("table.csv"), 'name,notes\r\nAda,"two, three"\r\n'.repeat(50_000));

const drawing = (width, height) => `(() => {
  const canvas = Object.assign(document.createElement("canvas"), { width: ${width}, height: ${height} });
  const pen = canvas.getContext("2d");
  pen.fillStyle = "#3b6ef5";
  pen.fillRect(0, 0, ${width}, ${height});
  pen.fillStyle = "#f5b83b";
  pen.fillRect(${width} / 8, ${height} / 4, ${width} / 2, ${height} / 2);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
})()`;
async function drawFile(t, name) {
  const base64 = await t.evaluate(`${drawing(320, 200)}.then((blob) => blob.bytes()).then((bytes) => bytes.toBase64())`);
  await writeFile(fileAt(name), base64, "base64");
}
async function drag(t, type, names, place = "#chat") {
  const { x, y } = await t.evaluate(`(({ x, y, width, height }) => ({ x: x + width / 2, y: y + height / 2 }))(document.querySelector(${js(place)}).getBoundingClientRect())`);
  await t.call("Input.dispatchDragEvent", { type, x, y, data: { items: [], files: names.map(fileAt), dragOperationsMask: 1 } });
}
async function drop(t, names, place) {
  await drag(t, "dragEnter", names, place);
  await drag(t, "dragOver", names, place);
  await drag(t, "drop", names, place);
}
async function paste(t) {
  await t.click("#composer-input");
  await t.call("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "v", modifiers: 2, windowsVirtualKeyCode: 86, commands: ["paste"] });
}
async function copy(t, items) {
  const { targetInfo: { browserContextId } } = await t.call("Target.getTargetInfo");
  await t.call("Browser.grantPermissions", { browserContextId, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
  await t.evaluate(`navigator.clipboard.write([new ClipboardItem(${items})])`);
}
const waiting = (t) => t.evaluate(`[...document.querySelectorAll(".pending-files li")].map((el) => el.querySelector("img")?.alt ?? el.innerText.replace("\\n", ", "))`);
const waitsFor = (t, count) => t.until(`document.querySelectorAll(".pending-files li").length === ${count}`);
const imageShows = (t, place) => t.until(`document.querySelector(${js(`${place} img`)})?.naturalWidth === 320`);

const savedFiles = `new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("Attachment read timed out")), 2500);
  const fail = (error) => { clearTimeout(timer); reject(error); };
  const opening = indexedDB.open("orbit-attachments");
  opening.onerror = () => fail(opening.error);
  opening.onsuccess = () => {
    const db = opening.result;
    try {
      const tx = db.transaction("files");
      tx.onabort = () => fail(tx.error || new Error("Attachment read aborted"));
      const all = tx.objectStore("files").getAll();
      all.onerror = () => fail(all.error);
      tx.oncomplete = async () => {
        try {
          const files = await Promise.all(all.result.map((blob) => blob.text()));
          clearTimeout(timer);
          resolve(files);
        } catch (error) {
          fail(error);
        }
      };
    } catch (error) {
      fail(error);
    } finally {
      db.close();
    }
  };
})`;

check("files dropped on the chat wait above the composer, and are in the sent message after a reload", async (t) => {
  await drawFile(t, "drawing.png");
  await drag(t, "dragEnter", ["drawing.png"]);
  await drag(t, "dragOver", ["drawing.png"]);
  await t.until(`getComputedStyle(document.getElementById("chat"), "::after").content.includes("Drop files")`);
  await drop(t, ["drawing.png", "report.pdf", "main.rs"]);
  await waitsFor(t, 3);
  equal(await has(t, "[data-dropping]"), false, "the drop area");
  await imageShows(t, ".pending-files");
  equal(await waiting(t), ["drawing.png", "report.pdf, PDF, 9 bytes", "main.rs, RS, 13 bytes"], "the waiting files");
  await t.until(`document.getElementById("messages").lastElementChild.getBoundingClientRect().bottom <= document.querySelector(".pending-files").getBoundingClientRect().top`);
  await t.send("Look at these");
  await waitsFor(t, 0);
  const isSent = async () => {
    await t.see(".msg.from-user .bubble", "Look at these");
    await imageShows(t, ".sent-files");
    equal(await t.evaluate(`[...document.querySelectorAll(".sent-files .attached-file b")].map((el) => el.innerText)`), ["report.pdf", "main.rs"], "the sent files");
    equal(await t.evaluate(`[...document.querySelectorAll(".bubble")].some((el) => el.innerText.includes("Attached file"))`), false, "a reference in a bubble");
  };
  await isSent();
  await t.until(`document.querySelector("#composer[data-mode=idle]")`);
  await t.wait(400);
  await reload(t);
  await isSent();
  const kept = await t.evaluate(savedFiles);
  equal(kept.filter((content) => content.length < 100).sort(), ["%PDF-1.7\n", "fn main() {}\n"], "the content of the sent files");
});
const holdSaving = (t) => t.evaluate(`(() => {
  const open = indexedDB.open.bind(indexedDB);
  indexedDB.open = (...asked) => {
    const opening = {};
    window.letSave = (fails) => {
      const real = open(...asked);
      real.onupgradeneeded = () => { opening.result = real.result; opening.onupgradeneeded(); };
      real.onsuccess = () => {
        if (fails) { opening.error = new Error("The disk is full."); opening.onerror(); }
        else { opening.result = real.result; opening.onsuccess(); }
      };
      indexedDB.open = open;
    };
    return opening;
  };
})()`);
const draftIs = (t, text) => t.until(`document.getElementById("composer-input").value === ${js(text)}`);
const otherBot = (t) => t.evaluate(`[...document.querySelectorAll("#sidebar [data-bot]")].map((el) => el.dataset.bot).find((id) => id !== Skydocked.state.selected)`);
const holdReading = (t) => t.evaluate(`(() => {
  const read = Blob.prototype.arrayBuffer;
  const held = new Promise((resolve) => { window.letRead = resolve; });
  Blob.prototype.arrayBuffer = async function () { await held; return read.call(this); };
})()`);
check("a file that cannot be saved is refused by name, and the draft stays", async (t) => {
  await writeDraft(t, "Look at this");
  await holdSaving(t);
  await drop(t, ["main.rs"]);
  await t.until("window.letSave");
  await t.evaluate("letSave(true)");
  await seesToast(t, "main.rs could not be saved. The disk is full.");
  await waitsFor(t, 0);
  await draftIs(t, "Look at this");
});
check("Send does nothing while a file is still being added", async (t) => {
  await holdReading(t);
  await drop(t, ["main.rs"]);
  await t.send("Look at this");
  await seesToast(t, "A file is still being added.");
  await draftIs(t, "Look at this");
  equal(await t.evaluate(`[...document.querySelectorAll(".msg.from-user")].some((el) => el.innerText.includes("Look at this"))`), false, "a message without its file");
  await t.evaluate("letRead()");
  await waitsFor(t, 1);
  await t.click(".send-button");
  await t.see(".sent-files", "main.rs");
  await draftIs(t, "");
  await waitsFor(t, 0);
});
check("Reset drops the waiting files, and a file that is still being added", async (t) => {
  await drop(t, ["main.rs"]);
  await waitsFor(t, 1);
  await holdReading(t);
  await drop(t, ["report.pdf", "main.rs"]);
  await askForReset(t);
  await t.click('.dialog-small [type="submit"]');
  await waitsFor(t, 0);
  await t.send("After the reset");
  await t.until(`[...document.querySelectorAll(".msg.from-user")].some((el) => el.innerText.includes("After the reset"))`);
  await t.evaluate("letRead()");
  await t.wait(300);
  equal(await waiting(t), [], "the waiting files");
  await t.until(`${savedFiles}.then((saved) => saved.length === 0)`);
});
const pasteCopied = (t, name, type) => t.evaluate(`(() => {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", "copied words");
  clipboardData.setData("text/html", "<b>copied words</b>");
  clipboardData.items.add(new File(["fn main() {}"], ${js(name)}, { type: ${js(type)} }));
  return document.getElementById("composer-input").dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
})()`);
check("a picture that comes with copied text is left out, and a real file is not", async (t) => {
  equal(await pasteCopied(t, "image.png", "image/png"), true, "the text is pasted");
  equal(await pasteCopied(t, "photo.png", "image/png"), false, "the text is pasted");
  await waitsFor(t, 1);
  equal(await waiting(t), ["photo.png, PNG, 12 bytes"], "the waiting files");
});
check("a pasted screenshot can be sent without text, and pasted text stays text", async (t) => {
  await copy(t, `{ "image/png": ${drawing(320, 200)} }`);
  await paste(t);
  await waitsFor(t, 1);
  await imageShows(t, ".pending-files");
  equal(await waiting(t), ["image.png"], "the waiting files");
  await copy(t, `{ "text/plain": "plain words" }`);
  await paste(t);
  await t.until(`document.getElementById("composer-input").value === "plain words"`);
  equal((await waiting(t)).length, 1, "the waiting files");
  await t.evaluate(`document.getElementById("composer-input").select()`);
  await t.key("Backspace");
  await t.click(".send-button");
  await imageShows(t, ".sent-files");
  equal(await t.evaluate(`document.querySelector(".sent-files").previousElementSibling?.className ?? null`), null, "a bubble without text");
});
check("binary files and whole CSVs attach alongside an oversized file", async (t) => {
  await drop(t, ["song.mp3", "huge.pdf", "table.csv"]);
  await seesToast(t, "huge.pdf is too large");
  await seesToast(t, "100 MB");
  await waitsFor(t, 2);
  equal(await waiting(t), ["song.mp3, MP3, 6 bytes", "table.csv, CSV, 1.5 MB"], "the waiting files");
  await t.send("Check these files");
  await t.see(".sent-files", "table.csv");
  await t.see(".sent-files", "song.mp3");
});
check("a waiting file can be removed, stays with its Bot, and is not added outside the chat", async (t) => {
  await drop(t, ["report.pdf", "main.rs"]);
  await waitsFor(t, 2);
  await t.click('[aria-label="Remove report.pdf"]');
  await waitsFor(t, 1);
  equal(await waiting(t), ["main.rs, RS, 13 bytes"], "the waiting files");
  equal(await t.evaluate("document.activeElement.id"), "composer-input", "focus");
  await t.until(`${savedFiles}.then((saved) => saved.length === 1 && saved[0].startsWith("fn main"))`);
  const other = await otherBot(t);
  const first = await t.evaluate("Skydocked.state.selected");
  await t.select_bot(other);
  await waitsFor(t, 0);
  await t.select_bot(first);
  await waitsFor(t, 1);
  await drop(t, ["report.pdf"], "#sidebar");
  await t.wait(200);
  equal((await waiting(t)).length, 1, "the waiting files");
});
async function readDrop(t, id, name, ...parts) {
  for (const part of parts) await tell(t, "file-chunk", { id, data: Buffer.from(part).toString("base64") });
  await tell(t, "file-read", { id, name, size: Buffer.byteLength(parts.join("")), ok: true });
}

const tell = (t, event, payload) => t.evaluate(`shellEvents.get(${js(event)})?.({ event: ${js(event)}, id: 1, payload: ${js(payload)} })`);
const middleOf = (t, place) => t.evaluate(`(({ x, y, width, height }) => ({ x: x + width / 2, y: y + height / 2 }))(document.querySelector(${js(place)}).getBoundingClientRect())`);

check("the desktop app takes the files that its shell read, and only over the chat", async (t) => {
  await openDesktop(t, keepSaved);
  const [chat, sidebar] = [await middleOf(t, "#chat"), await middleOf(t, "#sidebar")];
  const isMarked = () => has(t, "#chat[data-dropping]");
  await tell(t, "tauri://drag-enter", { paths: ["https://example.com/"], position: chat });
  await tell(t, "tauri://drag-over", { position: chat });
  equal(await isMarked(), false, "the drop area under a link");
  await tell(t, "tauri://drag-enter", { paths: ["/tmp/main.rs"], position: sidebar });
  equal(await isMarked(), false, "the drop area under a file over the sidebar");
  await tell(t, "tauri://drag-over", { position: chat });
  equal(await isMarked(), true, "the drop area under a file");
  await tell(t, "files-dropped", { ...sidebar, ids: [0] });
  await readDrop(t, 0, "ignored.txt", "ignored");
  await tell(t, "files-dropped", { ...chat, ids: [1, 2, 3] });
  await readDrop(t, 1, "main.rs", "// ", "é\r\n");
  await tell(t, "file-read", { id: 2, name: "folder", size: 1, ok: false });
  await tell(t, "file-read", { id: 3, name: "huge.pdf", size: 125_000_000, ok: false });
  await seesToast(t, "folder could not be read. huge.pdf is too large");
  await seesToast(t, "100 MB");
  equal([await isMarked(), await waiting(t)], [false, ["main.rs, RS, 7 bytes"]], "the drop area and the waiting files");
  equal(await t.evaluate("saved"), [{ name: "main.rs", data: Buffer.from("// \u00e9\r\n").toString("base64") }], "the saved files");
});
check("a file that the shell still reads goes to the Bot it was dropped on, and that Bot's message waits for it", async (t) => {
  await openUsedDesktop(t, keepSaved);
  const [first, other] = await t.evaluate(`["[aria-current]", ":not([aria-current])"].map((which) => document.querySelector("#sidebar [data-bot]" + which).dataset.bot)`);
  const choose = (id) => t.click(`#sidebar [data-bot="${id}"]`);
  await tell(t, "files-dropped", { ...await middleOf(t, "#chat"), ids: [7] });
  await t.send("Look at this");
  await seesToast(t, "A file is still being added.");
  equal(await t.evaluate("sent"), [], "the sent messages");
  await choose(other);
  await readDrop(t, 7, "main.rs", "// ");
  await t.until("saved.length === 1");
  await t.wait(200);
  equal(await waiting(t), [], "the waiting files of the other Bot");
  await choose(first);
  await waitsFor(t, 1);
  equal(await waiting(t), ["main.rs, RS, 3 bytes"], "the waiting files");
});
check("the desktop app says that it cannot read copied files", async (t) => {
  await openDesktop(t);
  await t.evaluate(`(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/uri-list", "");
    document.getElementById("composer-input").dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  })()`);
  await seesToast(t, "Skydocked can't read copied files here. Drop them on the chat instead.");
});
check("Quick Chat refuses a file and says where to attach it", async (t) => {
  await beforeLoad(t, `(${standInShell})()`);
  await t.open(`${page}?quick=panel`);
  await t.until(`document.querySelector(".quick.is-panel")`);
  await drop(t, ["main.rs"]);
  await seesToast(t, "Attach them in the main Skydocked window.");
  await t.until(`shellEvents.has("files-dropped")`);
  equal(await t.evaluate(`shellEvents.has("file-read")`), false, "Quick Chat gets the content of files that were dropped on the main window");
  equal(await waiting(t), [], "the waiting files");
});
check("Enter picks a skill after a slash and keeps the waiting file, then sends both", async (t) => {
  const before = await sentTexts(t);
  await drop(t, ["main.rs"]);
  await waitsFor(t, 1);
  await retypeWithSlash(t, "/meet");
  await slashMarks(t, "meeting-notes");
  await t.key("Enter");
  await t.gone(".slash-menu");
  equal([(await sentTexts(t)).length, await waiting(t)], [before.length, ["main.rs, RS, 13 bytes"]], "the messages and the waiting files after a pick");
  await t.type("what shipped?");
  await t.key("Enter");
  await waitsFor(t, 0);
  await t.until(`document.querySelectorAll(".msg.from-user").length === ${before.length + 1}`);
  const sent = (await sentTexts(t)).at(-1);
  equal(["main.rs", "what shipped?"].every((part) => sent.includes(part)), true, `the file and the text in ${js(sent)}`);
});
async function attachInDesktop(t) {
  await t.until(`shellEvents.has("files-dropped") && shellEvents.has("file-read")`);
  await tell(t, "files-dropped", { ...await middleOf(t, "#chat"), ids: [1] });
  await readDrop(t, 1, "main.rs", "// ");
  await waitsFor(t, 1);
}
check("a waiting file stays with its message until a provider is set up", async (t) => {
  await withoutProvider(t);
  await t.evaluate(`(${keepSaved})()`);
  await closeWizard(t);
  await t.act("skip-interview");
  await t.gone(INTERVIEW);
  await attachInDesktop(t);
  await t.send("Look at this");
  await seesToast(t, HELD);
  equal([await composer(t), await waiting(t), await t.evaluate("sent.length")], ["Look at this", ["main.rs, RS, 3 bytes"], 0], "the composer, the waiting files and the sent messages");
  await t.evaluate(SIGN_IN);
  await t.key("Enter");
  await t.until("sent.length === 1");
  await waitsFor(t, 0);
  equal(await t.evaluate(`["Look at this", "main.rs"].every((part) => sent[0].text.includes(part))`), true, "the text and the file in the message");
});
check("an answer to the interview leaves the waiting file out of the memory", async (t) => {
  await firstLaunch(t);
  await t.evaluate(`(${keepSaved})()`);
  await closeWizard(t);
  await t.see(INTERVIEW, "Question 1 of 2");
  await attachInDesktop(t);
  await t.click(".send-button");
  await seesToast(t, "Type an answer first.");
  await t.send("Ada Example");
  await t.see(INTERVIEW, "Question 2 of 2");
  equal([await remembered(t), await waiting(t)], [[["Name", "Ada Example"]], ["main.rs, RS, 3 bytes"]], "the memory and the waiting files");
});
check("Attach files in the plus menu opens the file picker", async (t) => {
  await t.call("Page.setInterceptFileChooserDialog", { enabled: true });
  await t.act("composer-menu");
  const [{ backendNodeId, mode }] = await Promise.all([t.once("Page.fileChooserOpened"), t.pick("Attach files")]);
  equal(mode, "selectMultiple", "the picker");
  await t.call("DOM.setFileInputFiles", { backendNodeId, files: [fileAt("main.rs")] });
  await waitsFor(t, 1);
  equal(await waiting(t), ["main.rs, RS, 13 bytes"], "the waiting files");
});

/** Runs after standInShell. The browser of each Bot shows what the check passes to showBrowser. */
function heldBrowser() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  const canvas = Object.assign(document.createElement("canvas"), { width: 1280, height: 900 });
  const paint = Object.assign(canvas.getContext("2d"), { fillStyle: "#fff" });
  paint.fillRect(0, 0, 1280, 900);
  Object.assign(paint, { fillStyle: "#222", font: "48px sans-serif" }).fillText("Example page", 80, 120);
  const page = { kind: "page", page: "tab-1", url: "https://example.com/", title: "Example page", canGoBack: true, canGoForward: false, image: canvas.toDataURL("image/jpeg").split(",")[1], width: 1280, height: 900 };
  const logins = new Map();
  let views = null;
  globalThis.followedBots = [];
  globalThis.browserActions = [];
  globalThis.browserTrouble = null;
  globalThis.showBrowser = (view) => {
    const { callback, index } = views;
    views.index += 1;
    callback({ index, message: view.kind ? view : { ...page, ...view } });
  };
  const answers = {
    follow_browser: ({ botId, views: channel }) => {
      globalThis.followedBots.push(botId);
      views = { callback: globalThis.shellCallbacks.get(channel.id), index: 0 };
    },
    browser_setup: ({ install }) => (install ? { state: "installing", received: 50e6, total: 150e6 } : { state: "missing" }),
    act_in_browser: (request) => {
      globalThis.browserActions.push(request);
      if (globalThis.browserTrouble) throw globalThis.browserTrouble;
    },
    vault_overview: () => ({ locked: false, entries: [], presets: [] }),
    list_site_logins: () => ({ store: "secret-service", logins: [...logins].map(([site, username]) => ({ site, username })) }),
    save_site_login: ({ site, username, password }) => {
      if (!site.includes(".")) throw `${site} is not a website`;
      globalThis.savedPassword = password;
      logins.set(site, username);
    },
    delete_site_login: ({ site }) => logins.delete(site),
  };
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => (command in answers ? answers[command](args) ?? null : invoke(command, args));
}
const PAGE = '#details [data-input="browser-page"]';
async function openBrowser(t) {
  await openUsedDesktop(t, heldBrowser);
  await t.click('#sidebar [data-bot="pip"]');
  await t.click('[data-tab="browser"]');
  await t.see("#details", "Waiting for agentd");
  await t.until("followedBots.length");
}
async function openPage(t) {
  await openBrowser(t);
  await t.evaluate("showBrowser({})");
  await t.until(`document.querySelector(".browser-screen img")?.naturalWidth === 1280`);
}
const browserActions = (t, count) => t.until(`browserActions.length === ${count}`).then(() => t.evaluate("browserActions"));

check("the Browser tab says what is missing, and opens an address when no page is open", async (t) => {
  await openBrowser(t);
  await t.evaluate(`showBrowser({ kind: "missing" })`);
  await t.see("#details", "Pip has no browser yet");
  await t.click('#details [data-action="browser-setup"]');
  await t.see("#details", "50 of 150 MB");
  await t.evaluate(`showBrowser({ kind: "closed" })`);
  await t.see("#details", "No page is open");
  await t.click('#details [data-input="browser-address"]');
  await t.type("example.com/a");
  await t.key("Enter");
  equal(await browserActions(t, 1), [{ botId: "pip", page: null, action: { kind: "open", url: "https://example.com/a" } }], "the actions");
});
check("the user clicks, types, scrolls and goes back in the page of a Bot", async (t) => {
  await openPage(t);
  await t.click(PAGE);
  const [{ botId, page: tab, action }] = await browserActions(t, 1);
  equal([botId, tab, action.kind, action.count, Math.abs(action.x - 640) < 4, Math.abs(action.y - 450) < 4], ["pip", "tab-1", "click", 1, true, true], `the click ${js(action)}`);
  await t.type("héllo");
  await browserActions(t, 2);
  for (const key of ["Enter", "Tab", "Escape"]) await t.key(key);
  equal((await browserActions(t, 5)).slice(1).map((sent) => sent.action), [{ kind: "text", text: "héllo" }, ...["Enter", "Tab", "Escape"].map((key) => ({ kind: "key", key }))], "the keys");
  equal(await t.evaluate(`document.querySelector(${js(PAGE)}).value`), "", "the text that stays in the field");
  const { x, y } = await middleOf(t, PAGE);
  await t.call("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: 120 });
  const scroll = (await browserActions(t, 6)).at(-1).action;
  equal([scroll.kind, scroll.deltaX, scroll.deltaY], ["scroll", 0, 120], "the wheel");
  await t.act("browser-back");
  equal((await browserActions(t, 7)).at(-1).action, { kind: "back" }, "the Back button");
  equal(await t.evaluate(`document.querySelector('[data-action="browser-forward"]').disabled`), true, "Forward without a next page");
});
check("Shift+Tab leaves the page of a Bot, and an action that fails says why", async (t) => {
  await openPage(t);
  await t.click(PAGE);
  await t.key("Tab", { shift: true });
  await t.until(`!document.activeElement.matches(${js(PAGE)})`);
  equal((await browserActions(t, 1)).length, 1, "the actions");
  await t.evaluate(`browserTrouble = "the browser shows another page now, so nothing was done"`);
  await t.act("browser-reload");
  await t.see("#details .browser-trouble", "browser shows another page now");
});
check("a larger view of the page works like the small one and closes", async (t) => {
  await openPage(t);
  await t.act("browser-enlarge");
  const large = `.dialog-browser[open] [data-input="browser-page"]`;
  await t.until(`document.querySelector(${js(large)})?.getBoundingClientRect().width > 600`);
  equal(await t.evaluate(`(({ scrollHeight, clientHeight }) => scrollHeight <= clientHeight)(document.querySelector(".dialog-browser"))`), true, "the whole page in the dialog");
  await t.click(large);
  await t.key("Escape");
  const [click, key] = await browserActions(t, 2);
  equal([Math.abs(click.action.x - 640) < 4, key.action], [true, { kind: "key", key: "Escape" }], "the actions");
  equal(await has(t, ".dialog-browser[open]"), true, "the dialog after Escape in the page");
  await t.key("Tab", { shift: true });
  await t.key("Escape");
  await t.gone("dialog[open]");
});
check("a hidden window does not follow the browser of a Bot until it is back", async (t) => {
  await openPage(t);
  const hide = (hidden) => t.evaluate(`Object.defineProperty(document, "hidden", { value: ${hidden}, configurable: true }), document.dispatchEvent(new Event("visibilitychange")), 0`);
  await hide(true);
  await t.until("followedBots.at(-1) === null");
  await hide(false);
  await t.until(`followedBots.at(-1) === "pip"`);
});
check("nothing follows the browser of a Bot that nobody looks at", async (t) => {
  await openPage(t);
  await t.act("toggle-details");
  await t.until("followedBots.at(-1) === null");
  await t.until(`document.getElementById("details").getBoundingClientRect().width === 0`);
  await t.act("toggle-details");
  await t.until(`followedBots.at(-1) === "pip"`);
  await t.click('#sidebar [data-bot="juno"]');
  await t.until(`followedBots.at(-1) === "juno"`);
  await t.see("#details", "Waiting for agentd");
  await t.click('[data-tab="activity"]');
  await t.until("followedBots.at(-1) === null");
});
check("the Vault saves and deletes a website login and never shows its password", async (t) => {
  await openUsedDesktop(t, heldBrowser);
  await t.key(",", { ctrl: true });
  await t.click('.settings-nav [data-page="vault"]');
  await t.until(`document.querySelector(".vault-tools summary") !== null`);
  await t.click('.vault-tools summary');
  await t.see(".site-logins", "No logins saved");
  await fill(t, "site", "example");
  await fill(t, "username", "ada");
  await fill(t, "password", "fake-password-1");
  await t.click(".site-logins form button");
  await t.see(".site-logins-trouble", "is not a website");
  await fill(t, "site", "example.com");
  await t.click(".site-logins form button");
  await t.see(".site-logins", "example.com");
  await t.until(`document.querySelector('.site-logins [name="password"]').value === ""`);
  equal([await t.evaluate("savedPassword"), await t.evaluate(`document.body.innerText.includes("fake-password-1")`)], ["fake-password-1", false], "the password");
  await t.click('[data-delete-login="example.com"]');
  await t.see(".site-logins", "No logins saved");
});
/** Keeps draft cards like agentd, and counts the messages that a connector would send. */
function draftCards() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  const at = "2026-11-01T09:00:00.000Z";
  const mail = { service: "gmail", account: "", to: "kim@example.com", cc: "", bcc: "", subject: "Friday", body: "See you at nine.", threadId: "" };
  const drafts = [mail, { service: "slack", target: "#team", threadTs: "1.2", body: "Standup moved to ten." }];
  const workspace = { id: "T123", name: "Example Team", host: "example.slack.com" };
  const connected = sessionStorage.getItem("slackConnected") === "true";
  const saved = JSON.parse(sessionStorage.getItem("cards"));
  const cards = new Map(saved ?? drafts.map((draft, n) => [`00000000-0000-4000-8000-00000000000${n}`, { draft, state: "pending", revision: 0, error: null, unconfirmed: false, sentAt: null }]));
  const ids = [...cards.keys()];
  const change = (id, next) => {
    cards.set(id, { ...cards.get(id), ...next, revision: cards.get(id).revision + 1 });
    sessionStorage.setItem("cards", JSON.stringify([...cards]));
    return { id, ...cards.get(id) };
  };
  const isOpen = (id) => ["pending", "failed"].includes(cards.get(id).state);
  const read = (id) => ({ id, ...cards.get(id), ...(cards.get(id).draft.service === "slack" && { slackWorkspaces: connected ? [workspace] : [] }) });
  globalThis.connectorCalls = [];
  const events = ids.flatMap((id, n) => [
    { seq: 2 + 2 * n, at, kind: "tool_call", callId: `call-${n}`, tool: "draft_external_message", input: {}, access: "safe" },
    { seq: 3 + 2 * n, at, kind: "tool_result", callId: `call-${n}`, status: "ok", output: JSON.stringify({ draftCard: id, note: "Nothing was sent." }) },
  ]);
  const answers = {
    follow({ botId, updates }) {
      const send = shellCallbacks.get(updates.id);
      const isPip = botId === "pip";
      send({ index: 0, message: { kind: "opening", lastSeq: isPip ? 5 : 0 } });
      if (isPip) send({ index: 1, message: { kind: "events", events: [{ seq: 1, at, kind: "turn_started", turnId: "chat-1", text: "Tell Kim and the team" }, ...events] } });
    },
    draft_card: ({ id }) => read(id),
    save_draft_card({ id, changes }) {
      if (isOpen(id)) change(id, { draft: { ...cards.get(id).draft, ...changes }, slackDelivery: undefined });
      return read(id);
    },
    review_draft_card({ id, draft, revision }) {
      if (!connected || draft.workspace !== workspace.id || cards.get(id).revision !== revision) throw Error("Cannot review this draft.");
      change(id, { draft, slackDelivery: { workspace, channel: { id: "C123", name: draft.target.slice(1) }, messageTs: null, url: "https://example.slack.com/archives/C123" } });
      return read(id);
    },
    discard_draft_card({ id }) {
      if (isOpen(id)) change(id, { state: "discarded", error: null });
      return read(id);
    },
    async send_draft_card({ id, draft, revision }) {
      if (!isOpen(id)) return read(id);
      if (cards.get(id).revision !== revision) throw { kind: "busy", message: "This draft changed on another device. Check it, then send again." };
      const reviewed = cards.get(id).slackDelivery;
      if (draft.service === "slack" && !reviewed) throw Error("Review the Slack draft before sending.");
      change(id, { draft, state: "sending", error: null });
      connectorCalls.push(draft);
      await new Promise((resolve) => setTimeout(resolve, 150));
      change(id, { state: "sent", sentAt: at, ...(reviewed && { slackDelivery: { ...reviewed, messageTs: "1760000000.000100", url: reviewed.url + "/p1760000000000100" } }) });
      return read(id);
    },
  };
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => (command in answers ? answers[command](args) ?? null : invoke(command, args));
}
const draftField = (service, name) => `.draft-send[aria-label="${service} draft"] [data-field="${name}"]`;
const draftButton = (service, name) => `.draft-send[aria-label="${service} draft"] [data-action="draft-send-${name}"]`;
const draftText = (t, service, name) => t.evaluate(`document.querySelector(${js(draftField(service, name))})?.value`);
async function editDraft(t, service, name, text) {
  await t.evaluate(`document.querySelector(${js(draftField(service, name))}).select()`);
  await t.type(text);
}

async function openDraftCards(t) {
  await openUsedDesktop(t, draftCards);
  await openPip(t);
}
async function openPip(t) {
  await t.click('#sidebar [data-bot="pip"]');
  await t.see(".draft-send", "Gmail");
}
async function reloadCards(t) {
  await t.open(installed);
  await t.until(`document.querySelector('#sidebar [data-bot="pip"]')`);
  await openPip(t);
}

check("a draft card sends the edited email once, and stays sent after a reload", async (t) => {
  await openDraftCards(t);
  await editDraft(t, "Email", "To", "lee@example.com");
  await editDraft(t, "Email", "Message", "See you at ten.");
  equal(await t.evaluate("connectorCalls.length"), 0, "messages sent by editing");
  await reloadCards(t);
  equal([await draftText(t, "Email", "To"), await draftText(t, "Email", "Message")], ["lee@example.com", "See you at ten."], "the edits after a reload");

  await editDraft(t, "Email", "Subject", "New time");
  await t.evaluate(`{ const send = document.querySelector(${js(draftButton("Email", "send"))}); send.click(); send.click(); }`);
  await t.see('.draft-send[data-state="sent"]', "Sent · lee@example.com");
  equal(await t.evaluate("connectorCalls.map(({ to, subject, body }) => [to, subject, body])"), [["lee@example.com", "New time", "See you at ten."]], "the messages the connector got");
  await reloadCards(t);
  await t.see('.draft-send[data-state="sent"]', "Sent · lee@example.com");
  equal(await has(t, draftButton("Email", "send")), false, "a Send button on a sent card");
}, SAVED_THEME);

check("a draft card that cannot be sent says why, keeps the edits, and can be discarded", async (t) => {
  await openDraftCards(t);
  await editDraft(t, "Slack", "To", "#launch");
  await t.see('.draft-send[aria-label="Slack draft"]', "Slack posting is unavailable");
  equal(await draftText(t, "Slack", "To"), "#launch", "the edited channel");
  equal(await has(t, draftButton("Slack", "review") + ":enabled"), false, "review without a connection");
  equal(await has(t, draftButton("Slack", "send") + ":enabled"), false, "send without a connection");
  await t.click(draftButton("Slack", "discard"));
  await t.see('.draft-send[data-state="discarded"]', "Discarded · #launch");
  await reloadCards(t);
  await t.see('.draft-send[data-state="discarded"]', "Discarded · #launch");
  equal(await t.evaluate("connectorCalls.length"), 0, "messages sent after the reload");
}, SAVED_THEME);

check("a Slack draft card sends only the reviewed edit and keeps its receipt", async (t) => {
  await t.evaluate('sessionStorage.setItem("slackConnected", "true")');
  await openDraftCards(t);
  const card = '.draft-send[aria-label="Slack draft"]';
  await t.evaluate(`{ const select = document.querySelector(${js(card + " select")}); select.value = "T123"; select.dispatchEvent(new Event("change", { bubbles: true })); }`);
  await editDraft(t, "Slack", "To", "#launch");
  await editDraft(t, "Slack", "Message", "See you at eleven.");
  equal(await has(t, draftButton("Slack", "send") + ":enabled"), false, "send before review");
  await t.click(draftButton("Slack", "review"));
  await t.see(card + " .draft-send-destination", "Example Team (example.slack.com)");
  await t.see(card + " .draft-send-destination", "#launch");
  equal(await t.evaluate("connectorCalls.length"), 0, "messages sent by reviewing");
  await editDraft(t, "Slack", "Message", "See you at noon.");
  equal(await has(t, draftButton("Slack", "send") + ":enabled"), false, "send after a new edit");
  await t.click(draftButton("Slack", "review"));
  await t.until(`document.querySelector(${js(draftButton("Slack", "send") + ":enabled")})`);
  await t.evaluate(`{ const send = document.querySelector(${js(draftButton("Slack", "send"))}); send.click(); send.click(); }`);
  await t.see(card, "Sent · Example Team · #launch");
  equal(await t.evaluate("connectorCalls.map(({ workspace, target, threadTs, body }) => [workspace, target, threadTs, body])"), [["T123", "#launch", "", "See you at noon."]], "the message sent");
  await reloadCards(t);
  await t.see(card, "View message in Slack");
  equal(await t.evaluate(`document.querySelector(${js(card + " a")}).href`), "https://example.slack.com/archives/C123/p1760000000000100", "the receipt link");
}, SAVED_THEME);

/** Runs after usedSkydocked. Juno makes a Page and is in a room, and what the window saves is there at its next launch. */
function junoWorks() {
  const { invoke } = globalThis.__TAURI_INTERNALS__;
  const page = { id: "p1", title: "Trip plan", version: 1, updatedAt: "2026-12-01T09:00:00Z" };
  const at = page.updatedAt;
  const written = [
    { seq: 1, at, kind: "turn_started", turnId: "turn-1", text: "Plan the trip" },
    { seq: 2, at, kind: "tool_call", callId: "c", tool: "write_page", input: { title: page.title }, access: "safe" },
    { seq: 3, at, kind: "tool_result", callId: "c", status: "ok", output: JSON.stringify(page) },
    { seq: 4, at, kind: "turn_ended", status: "completed", reason: "" },
  ];
  const members = ["Juno", "Pip"].map((name) => ({ id: name.toLowerCase(), name, sessionId: name.toLowerCase(), status: "idle" }));
  const room = { id: "r1", title: "Plan", members, lastMessage: null };
  const answers = {
    load_documents: async () => ({ skydocked: localStorage.getItem("test:skydocked") ?? (await invoke("load_documents")).skydocked }),
    follow: async (args) => {
      await invoke("follow", args);
      if (args.botId === "juno") shellCallbacks.get(args.updates.id)({ index: 1, message: { kind: "events", events: written } });
    },
    save_document: ({ key, text }) => key === "skydocked" && localStorage.setItem("test:skydocked", text),
    open_page: () => ({ ...page, latest: 1, html: "<p>Day one</p>", revisions: [page], share: null }),
    multi_agent: ({ action }) => (action.kind === "listRooms" ? { rooms: [room] } : { room: { ...room, messages: [], approvals: [], subagents: [] } }),
  };
  globalThis.__TAURI_INTERNALS__.invoke = async (command, args) => (command in answers ? answers[command](args) ?? null : invoke(command, args));
}
const opensOn = (t, id) => t.until(`document.querySelector('#sidebar [aria-current="true"]')?.dataset.bot === ${js(id)}`);
const openJuno = async (t) => {
  await t.click('#sidebar [data-bot="juno"]');
  await opensOn(t, "juno");
};
const SHOWN_PAGE = '[data-action="close-page"]';
async function openJunosPage(t) {
  await openUsedDesktop(t, junoWorks);
  await openJuno(t);
  await t.click('[data-action="open-page"]');
  await t.until(`document.querySelector(${js(SHOWN_PAGE)})`);
}
const pickDefault = async (t, name) => {
  await t.key(",", { ctrl: true });
  await t.click('.settings-nav [data-page="bots"]');
  await t.click('[data-pick="defaultBot"]');
  await t.pick(name);
};
const primaryBot = (t) => t.evaluate(`[...document.querySelectorAll("#sidebar .badge-primary")].map((el) => el.closest("[data-bot]").dataset.bot)`);

check("closing the desktop window to the tray leaves the Page and goes to the default Bot", async (t) => {
  await openJunosPage(t);
  await writeDraft(t, "Half a thought");
  await t.evaluate(HIDE_MAIN);
  await opensOn(t, "pip");
  await t.gone(SHOWN_PAGE);
  await openJuno(t);
  equal([await composer(t), await has(t, SHOWN_PAGE)], ["Half a thought", false], "the draft and the Page of the other Bot");
});
check("closing the desktop window closes a Page of the default Bot too", async (t) => {
  await openJunosPage(t);
  await t.click(SHOWN_PAGE);
  await pickDefault(t, "Juno");
  await cancel(t);
  await t.click('[data-action="open-page"]');
  await t.until(`document.querySelector(${js(SHOWN_PAGE)})`);
  await t.evaluate(HIDE_MAIN);
  await t.gone(SHOWN_PAGE);
  await opensOn(t, "juno");
});
check("closing the desktop window leaves the room", async (t) => {
  await openUsedDesktop(t, junoWorks);
  await t.click('#sidebar [data-room="r1"]');
  await t.until(`document.querySelector('#sidebar [data-room="r1"][aria-current="true"]')`);
  await t.evaluate(HIDE_MAIN);
  await opensOn(t, "pip");
  equal(await has(t, '#sidebar [data-room="r1"][aria-current="true"]'), false, "the open room");
});
check("closing the desktop window closes Settings, the dialog over it and menus", async (t) => {
  await openUsedDesktop(t, junoWorks);
  await openJuno(t);
  await askForReset(t, "Start over", "Start over?");
  await t.evaluate(HIDE_MAIN);
  await dialogsGone(t);
  await opensOn(t, "pip");
  equal(await t.evaluate("document.activeElement.id"), "composer-input", "the focus");
  await botMenu(t, "juno");
  await t.until(`document.querySelector(".menu")`);
  await t.evaluate(HIDE_MAIN);
  await t.gone(".menu");
  await opensOn(t, "pip");
});
check("closing the desktop window halfway through setup keeps the setup wizard", async (t) => {
  await firstLaunch(t);
  await t.see(WIZARD, "Welcome to Skydocked");
  await t.evaluate(HIDE_MAIN);
  await t.wait(400);
  await t.see(WIZARD, "Welcome to Skydocked");
  equal(JSON.parse(await stored(t, FLAG)).value, false, "whether setup is over");
});
check("a notification opens its Bot after the desktop window was closed", async (t) => {
  await openJunosPage(t);
  await t.evaluate(HIDE_MAIN);
  await tell(t, "bot-opened", "quill");
  await opensOn(t, "quill");
});
check("the desktop app starts on the default Bot, not on the last one", async (t) => {
  await openJunosPage(t);
  await t.until(`JSON.parse(localStorage.getItem("test:skydocked"))?.value.view.selected === "juno"`);
  await t.open(installed);
  await opensOn(t, "pip");
  await t.see(".hero-name", "Pip");
  equal(await has(t, SHOWN_PAGE), false, "an open Page");
});
check("Settings changes the default Bot, and the desktop app starts on it", async (t) => {
  await openUsedDesktop(t, junoWorks);
  await pickDefault(t, "Juno");
  await t.see('[data-pick="defaultBot"]', "Juno");
  await cancel(t);
  equal(await primaryBot(t), ["juno"], "the primary Bot");
  await t.until(`JSON.parse(localStorage.getItem("test:skydocked"))?.value.world.bots.find(({ id }) => id === "juno").primary`);
  await t.open(installed);
  await opensOn(t, "juno");
  equal(await primaryBot(t), ["juno"], "the primary Bot after a restart");
  await botMenu(t, "pip", "Archive");
  await t.gone('#sidebar [data-bot="pip"].pin');
});

await run(process.argv.slice(2));
server.close();
await rm(files, { recursive: true });
