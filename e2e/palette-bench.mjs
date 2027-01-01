// node e2e/palette-bench.mjs /path/to/baseline.html app/dist/index.html
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const builds = process.argv.slice(2);
assert.equal(builds.length, 2, "Pass baseline and candidate production HTML files");
const browser = await chromium.launch();
async function sample(file, size, rate) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(pathToFileURL(file).href + "?demo&freeze");
  await page.waitForSelector("#messages .msg");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate });
  await page.evaluate((size) => {
    const id = Skydocked.data.bots.find((bot) => bot.id !== Skydocked.state.selected).id;
    Skydocked.data.conversations = {
      [id]: Array.from({ length: size }, (_, i) => ({
        kind: "text", id: "msg" + i, from: i % 2 ? "bot" : "user",
        md: (i % 2 ? "The **report** is ready for review. We have a few items to discuss today. "
          : "Please check my latest updates from this morning. ") + i,
      })),
    };
    Skydocked.actions["open-palette"]();
  }, size);
  const input = page.getByRole("combobox", { name: "Search" });
  await input.evaluate((input) => {
    window.samples = [];
    input.addEventListener("input", () => {
      const start = performance.now();
      const observer = new MutationObserver(() => {
        observer.disconnect();
        window.fillMs = performance.now() - start;
      });
      observer.observe(document.querySelector("#palette-list"), { childList: true, subtree: true });
    }, true);
    input.addEventListener("keydown", () => {
      const start = performance.now();
      const observer = new MutationObserver(() => {
        observer.disconnect();
        const option = performance.now() - start;
        requestAnimationFrame(() => requestAnimationFrame(() => {
          window.samples.push({ option, frame: performance.now() - start });
        }));
      });
      observer.observe(input, { attributeFilter: ["aria-activedescendant"] });
    }, true);
  });
  await input.fill("report");
  await page.getByText(`Messages · first 20 of ${size / 2}`, { exact: true }).waitFor();
  await page.waitForTimeout(250);
  for (let i = 1; i <= 9; i++) {
    await page.keyboard.press("ArrowDown");
    await page.waitForFunction((i) => window.samples.length === i, i);
    assert.equal(await input.getAttribute("aria-activedescendant"), "palette-" + i);
  }
  const result = await page.evaluate(() => ({ fill: window.fillMs, keys: window.samples }));
  await page.close();
  return result;
}

function stats(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return [sorted[Math.floor(sorted.length / 2)], sorted[0], sorted.at(-1)].map((v) => v.toFixed(1)).join("/");
}

try {
  console.log(browser.version(), "ms median/min/max, 5 fills and 45 keys per build");
  for (const rate of [1, 4]) {
    for (const size of [100, 5000, 50000]) {
      const runs = [[], []];
      for (let round = 0; round < 5; round++) {
        for (const i of [0, 1]) runs[i].push(await sample(builds[i], size, rate));
      }
      for (const [i, run] of runs.entries()) {
        const keys = run.flatMap((r) => r.keys);
        console.log(rate, size, builds[i], "fill", stats(run.map((r) => r.fill)),
          "option", stats(keys.map((k) => k.option)), "double-rAF", stats(keys.map((k) => k.frame)));
      }
    }
  }
} finally {
  await browser.close();
}
