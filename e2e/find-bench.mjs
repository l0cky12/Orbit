// From the repo root: taskset -c 2,3 node e2e/find-bench.mjs BASE.html CANDIDATE.html
// Optional: SKYDOCKED_FIND_CASE=dense:4, SKYDOCKED_FIND_ROUNDS=1 or SKYDOCKED_FIND_PROFILE=/tmp/find-profile
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const files = process.argv.slice(2);
assert.equal(files.length, 2, "Pass baseline and candidate production HTML paths");
const scenario = process.env.SKYDOCKED_FIND_CASE;
const rounds = Number(process.env.SKYDOCKED_FIND_ROUNDS ?? 5);
const profile = process.env.SKYDOCKED_FIND_PROFILE;
const steps = 8;
const fixtures = { ordinary: [100, 1], dense: [4000, 1], sparse: [4000, 10] };
assert(!scenario || /^(ordinary|dense|sparse):[14]$/.test(scenario), "Pass fixture:rate to SKYDOCKED_FIND_CASE");
assert(Number.isInteger(rounds) && rounds > 0, "SKYDOCKED_FIND_ROUNDS must be a positive integer");

async function run(browser, file, size, stride, rate, profilePath) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, offline: true });
  try {
    const page = await context.newPage();
    const requests = [];
    const errors = [];
    page.on("request", (request) => requests.push(request.url()));
    page.on("pageerror", (error) => errors.push(error.message));
    const url = pathToFileURL(file).href + "?demo&bot=marlow";
    await page.goto(url);
    await page.locator("#composer-input").fill("seed the offline conversation");
    await page.keyboard.press("Enter");
    const seed = await page.waitForFunction(() => {
      const saved = localStorage.getItem("skydocked");
      return saved && JSON.parse(saved).value.world?.conversations?.marlow && saved;
    }).then((value) => value.jsonValue());
    await page.addInitScript(({ seed, size, stride }) => {
      const saved = JSON.parse(seed);
      saved.value.world.conversations.marlow = Array.from({ length: size }, (_, i) => {
        const term = i % stride === 0 ? "report" : "update";
        return {
          kind: "text", id: "item" + i, from: i % 2 ? "bot" : "user",
          md: i % 2 ? `The **${term}** is ready for review. I will check the status of item ${i}.`
            : `Please review the new ${term} for item ${i}.`,
        };
      });
      localStorage.setItem("skydocked", JSON.stringify(saved));
    }, { seed, size, stride });
    await page.reload();
    await page.locator(`[data-id="item${size - 1}"]`).waitFor({ state: "attached" });
    await page.keyboard.press("Control+f");
    const input = page.locator("#find-input");
    await input.waitFor();
    await page.evaluate(() => new Promise(requestAnimationFrame));
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate });

    const total = size / stride;
    await page.evaluate(({ total, stride, diagnose }) => {
      const input = document.getElementById("find-input");
      const count = document.getElementById("find-count");
      const scroll = document.getElementById("chat-scroll");
      const head = document.querySelector(".chat-head");
      const dock = document.querySelector(".dock");
      const bar = document.getElementById("find");
      const samples = window.findSamples = [];
      const work = window.findWork = { walks: 0, ranges: 0, registrations: 0, searchAndRegisterMs: [] };
      if (diagnose) {
        const walker = document.createTreeWalker;
        const NativeRange = window.Range;
        const register = CSS.highlights.set;
        let started;
        document.createTreeWalker = function (root, ...args) {
          if (root === scroll) {
            work.walks++;
            started = performance.now();
          }
          return walker.call(this, root, ...args);
        };
        window.Range = class extends NativeRange {
          constructor() {
            super();
            work.ranges++;
          }
        };
        CSS.highlights.set = function (name, highlight) {
          if (name === "find") {
            work.registrations++;
            if (started !== undefined) work.searchAndRegisterMs.push(performance.now() - started);
            started = undefined;
          }
          return register.call(this, name, highlight);
        };
      }
      function start(event) {
        if (event.type === "keydown" && event.key !== "Enter") return;
        const start = performance.now();
        const index = samples.length;
        const expectedCount = `${index + 1}/${total}`;
        const before = { walks: work.walks, ranges: work.ranges, registrations: work.registrations };
        const changed = new MutationObserver(() => {
          if (count.textContent !== expectedCount) return;
          changed.disconnect();
          const dom = performance.now() - start;
          const range = CSS.highlights.get("find-current")?.values().next().value;
          const id = range?.startContainer.parentElement.closest("[data-id]")?.dataset.id;
          if (id !== "item" + index * stride || range.toString() !== "report" ||
              CSS.highlights.get("find")?.size !== total) {
            samples.push({ error: `Unexpected range for ${expectedCount} in ${id}` });
            return;
          }
          function visible() {
            const box = range.getBoundingClientRect();
            const view = scroll.getBoundingClientRect();
            const findBar = bar.getBoundingClientRect();
            const overlapsBar = box.right > findBar.left && box.left < findBar.right &&
              box.bottom > findBar.top && box.top < findBar.bottom;
            return box.height > 0 && box.left >= view.left && box.right <= view.right &&
              box.top >= Math.max(view.top, head.getBoundingClientRect().bottom) &&
              box.bottom <= Math.min(view.bottom, dock.getBoundingClientRect().top) && !overlapsBar;
          }
          function frame() {
            if (visible()) {
              requestAnimationFrame(() => {
                if (!visible()) return frame();
                samples.push({ dom, visible: performance.now() - start, id, count: expectedCount, ...(diagnose && {
                  walks: work.walks - before.walks,
                  ranges: work.ranges - before.ranges,
                  registrations: work.registrations - before.registrations,
                }) });
              });
            } else if (performance.now() - start < 8000) {
              requestAnimationFrame(frame);
            } else {
              samples.push({ error: `${id} did not scroll into view` });
            }
          }
          requestAnimationFrame(frame);
        });
        changed.observe(count, { childList: true, characterData: true, subtree: true });
      }
      input.addEventListener("input", start, true);
      input.addEventListener("keydown", start, true);
    }, { total, stride, diagnose: Boolean(profilePath) });

    const waitForSample = async (count) => {
      await page.waitForFunction((count) => window.findSamples.length === count, count, { timeout: 12_000 });
      const error = await page.evaluate(() => window.findSamples.at(-1).error);
      assert.equal(error, undefined);
    };
    await input.fill("report");
    await waitForSample(1);
    if (profilePath) {
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.start");
    }
    for (let step = 1; step <= steps; step++) {
      await page.keyboard.press("Enter");
      await waitForSample(step + 1);
    }
    if (profilePath) {
      const { profile } = await cdp.send("Profiler.stop");
      writeFileSync(profilePath, JSON.stringify(profile));
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(requests, [url, url]);
    return await page.evaluate((diagnose) => ({
      samples: window.findSamples,
      ...(diagnose && { work: window.findWork }),
    }), Boolean(profilePath));
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch();
try {
  for (const [fixture, [size, stride]] of Object.entries(fixtures)) {
    for (const rate of [1, 4]) {
      if (scenario && scenario !== `${fixture}:${rate}`) continue;
      for (let round = 0; round < rounds; round++) {
        for (const variant of round % 2 ? [1, 0] : [0, 1]) {
          const file = files[variant];
          const metadata = { fixture, rate, round, variant, file, chromium: browser.version() };
          const profilePath = profile && `${profile}-${fixture}-${rate}-${round}-${variant}.cpuprofile`;
          try {
            console.log(JSON.stringify({ ...metadata, errors: 0, ...await run(browser, file, size, stride, rate, profilePath) }));
          } catch (error) {
            console.log(JSON.stringify({ ...metadata, errors: 1, error: error.message }));
            throw error;
          }
        }
      }
    }
  }
} finally {
  await browser.close();
}
