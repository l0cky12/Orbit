// Run from the repository root with Node 24 and Playwright Chromium installed.
// taskset -c 8 node e2e/palette-typing-bench.mjs BASELINE_HTML CANDIDATE_HTML
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const [baseline, candidate, mode] = process.argv.slice(2);
assert.ok(baseline && candidate, "Pass baseline and candidate production HTML files");
assert.notEqual(pathToFileURL(baseline).href, pathToFileURL(candidate).href, "Pass distinct builds");
assert.ok(!mode || ["--small", "--slow-large", "--heap", "--profile"].includes(mode), "Unknown benchmark mode");
const sizes = [[12, 100], [200, 300]];
const fixtures = mode === "--small" ? sizes.slice(0, 1)
  : mode === "--slow-large" || mode === "--profile" ? sizes.slice(1) : sizes;
const rates = mode === "--slow-large" ? [4] : mode === "--profile" ? [1, 4] : mode ? [1] : [1, 4];
const browser = await chromium.launch();
const term = "plum observatory";
console.log(JSON.stringify({ chromium: browser.version(), node: process.version, mode }));

async function sample(file, chats, messages, rate) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, offline: true });
  try {
    await context.route("**/*", (route) => route.request().url().startsWith("file:") ? route.continue() : route.abort());
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(pathToFileURL(file).href + "?demo");
    await page.waitForSelector("#messages .msg");
    await page.evaluate(({ chats, messages, term }) => {
      const bot = Skydocked.current();
      Skydocked.data.bots = Array.from({ length: chats }, (_, i) => ({
        ...bot, id: "fixture" + i, name: "Fixture Chat " + i, pinned: i < 3,
        primary: i === 0, unread: false, hidden: false, resting: false, routines: [],
      }));
      Skydocked.data.conversations = Object.fromEntries(Array.from({ length: chats }, (_, chat) => [
        "fixture" + chat,
        Array.from({ length: messages }, (_, i) => ({
          kind: "text", id: "fixture-" + chat + "-" + i, from: i % 2 ? "bot" : "user",
          md: (chat > 0 && i % 10 === 0 ? term + (i % 20 ? " " : "\n\n") : "") +
            "Synthetic note from the field. Review **the next observation** and record the reading. " + chat + "/" + i,
        })),
      ]));
      Skydocked.set({ selected: "fixture0" });
    }, { chats, messages, term });
    await page.waitForFunction(() => document.querySelector("#identity")?.textContent.includes("Fixture Chat 0"));
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate });
    const heap = async () => {
      await cdp.send("HeapProfiler.collectGarbage");
      return (await cdp.send("Runtime.getHeapUsage")).usedSize;
    };
    if (mode === "--profile") {
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.setSamplingInterval", { interval: 250 });
    }
    const saveProfile = async (phase) => {
      const { profile } = await cdp.send("Profiler.stop");
      const build = file === baseline ? "baseline" : "candidate";
      for (const { callFrame } of profile.nodes) {
        if (callFrame.url.startsWith("file:")) callFrame.url = build + ".html";
      }
      console.log(JSON.stringify({ profile, build, chats, rate, phase }));
    };
    await page.evaluate(() => {
      window.measurements = [];
      const watch = (check, query) => {
        const start = performance.now();
        const observer = new MutationObserver(() => {
          const checked = check();
          if (!checked) return;
          observer.disconnect();
          const dom = performance.now() - start;
          requestAnimationFrame(() => requestAnimationFrame(() => {
            window.measurements.push({ dom, frame: performance.now() - start, query,
              ...(typeof checked === "object" && checked.id && { selected: checked }) });
          }));
        });
        observer.observe(document.body, {
          subtree: true, childList: true, characterData: true, attributes: true,
          attributeFilter: ["open", "data-jumped"],
        });
      };
      const isSearch = (event) => event.target.matches('[aria-controls="palette-list"]');
      document.addEventListener("keydown", (event) => {
        if (event.ctrlKey && event.key === "k") watch(() => !!document.querySelector(".dialog-palette[open]"));
        if (event.key === "Enter" && isSearch(event)) {
          watch(() => {
            const el = document.querySelector(".msg[data-jumped]");
            if (document.querySelector(".dialog-palette[open]") || !el) return;
            const box = el.getBoundingClientRect();
            const viewport = document.querySelector("#messages").getBoundingClientRect();
            return { id: el.dataset.id, chat: document.querySelector("#identity").textContent.endsWith("Fixture Chat 1"),
              visible: box.top < Math.min(viewport.bottom, innerHeight) && box.bottom > Math.max(0, viewport.top) };
          });
        }
      }, true);
      document.addEventListener("input", (event) => {
        if (!isSearch(event)) return;
        const query = event.target.value;
        watch(() => document.querySelector("#palette-0 mark")?.textContent === query, query);
      }, true);
    });
    const before = mode === "--heap" ? await heap() : undefined;
    const matches = (chats - 1) * messages / 10;
    const expected = Array.from({ length: 20 }, (_, i) => (1 + Math.floor(10 * i / messages)) + "/" + (10 * i % messages));
    const input = page.getByRole("combobox", { name: "Search" });
    const wait = (length) => page.waitForFunction((length) => window.measurements.length === length, length);
    const check = async (query) => {
      assert.equal(await input.getAttribute("aria-activedescendant"), "palette-0");
      assert.equal(await page.locator("#palette-list h3").textContent(), "Messages · first 20 of " + matches);
      const rows = await page.getByRole("option").evaluateAll((rows) => rows.map((row) => [
        row.textContent.match(/reading\. (\d+\/\d+)/)?.[1], row.querySelector("mark")?.textContent,
      ]));
      assert.deepEqual(rows, expected.map((id) => [id, query]));
    };
    await page.keyboard.press("Control+k");
    await wait(1);
    if (mode === "--profile") await cdp.send("Profiler.start");
    await input.fill(term);
    await wait(2);
    if (mode === "--profile") await saveProfile("fresh");
    await check(term);
    for (let i = 0; i < 6; i++) {
      await input.press(i % 2 ? term.at(-1) : "Backspace");
      await wait(3 + i);
      await check(i % 2 ? term : term.slice(0, -1));
    }
    const searched = mode === "--heap" ? await heap() : undefined;
    if (mode === "--profile") await cdp.send("Profiler.start");
    await input.press("Enter");
    await wait(9);
    if (mode === "--profile") await saveProfile("select");
    await page.locator("#palette-list").waitFor({ state: "detached" });
    const closed = mode === "--heap" ? await heap() : undefined;
    assert.deepEqual(errors, []);
    const [open, fresh, ...rest] = await page.evaluate(() => window.measurements);
    const { selected, ...select } = rest.pop();
    assert.deepEqual(selected, { id: "fixture-1-0", chat: true, visible: true });
    return { open, fresh, keys: rest, select, matches, selected, errors,
      heap: before === undefined ? undefined : { before, searched, closed } };
  } finally {
    await context.close();
  }
}

try {
  for (let round = 0; round < (mode === "--profile" ? 1 : 5); round++) {
    for (const rate of rates) {
      for (const [chats, messages] of fixtures) {
        for (const file of round % 2 ? [candidate, baseline] : [baseline, candidate]) {
          const result = await sample(file, chats, messages, rate);
          console.log(JSON.stringify({ round, rate, chats, messages, build: file === baseline ? "baseline" : "candidate", ...result }));
        }
      }
    }
  }
} finally {
  await browser.close();
}
