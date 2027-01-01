// node e2e/typing-bench.mjs 5000 4 /path/to/baseline.html app/dist/index.html
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const [size, slowdown, ...files] = process.argv.slice(2);
const n = Number(size), rate = Number(slowdown);
assert.ok(Number.isInteger(n) && n > 0 && rate >= 1 && files.length, "Pass message count, CPU rate and production HTML files");
const phrase = "hello friends!";
const browser = await chromium.launch();

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length / 2;
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

async function sample(file) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", (e) => { throw e; });
  await page.goto(pathToFileURL(file).href + "?demo");
  const field = page.locator("#composer-input");
  await field.waitFor();
  await page.evaluate(n => {
    const id = Skydocked.state.selected;
    Skydocked.data.conversations = { [id]: Array.from({ length: n }, (_, i) => ({
      kind: "text", id: "msg" + i, from: i % 2 ? "bot" : "user", md: "Short message " + i,
    })) };
    Skydocked.set({ selected: id });
  }, n);
  await page.locator('[data-id="msg' + (n - 1) + '"]').waitFor({ state: "attached" });
  await page.waitForTimeout(500);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate });
  await field.focus();
  await page.evaluate(() => {
    window.samples = [];
    let start;
    document.addEventListener("input", () => { start = performance.now(); }, true);
    document.addEventListener("input", () => {
      const t = start, dispatch = performance.now() - t;
      requestAnimationFrame(() => {
        const first = performance.now() - t;
        requestAnimationFrame(() => window.samples.push([dispatch, first, performance.now() - t]));
      });
    });
  });
  // Avoid Playwright locator queries over the transcript between the input and its frames.
  for (const [i, c] of [...phrase].entries()) {
    await page.keyboard.type(c);
    await page.waitForFunction(i => window.samples.length === i + 1, i);
  }
  const result = await field.evaluate(input => ({
    text: input.value, start: input.selectionStart, end: input.selectionEnd,
    draft: JSON.parse(localStorage.getItem("skydocked")).value.view.drafts[Skydocked.state.selected],
    count: document.querySelectorAll("#messages article").length,
  }));
  assert.deepEqual(result, { text: phrase, start: phrase.length, end: phrase.length, draft: phrase, count: n });
  const samples = await page.evaluate(() => window.samples);
  await page.close();
  const [dispatch, firstFrame, secondFrame] = [0, 1, 2].map((i) => median(samples.map((row) => row[i])));
  console.log(JSON.stringify({ n, rate, file, dispatch, firstFrame, secondFrame, samples }));
}
try {
  for (const file of files) await sample(file);
} finally {
  await browser.close();
}
