// node e2e/chat-switch-bench.mjs baseline.html app/dist/index.html
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "@playwright/test";

const files = process.argv.slice(2);
assert.ok(files.length, "Pass production HTML files");

async function measure(browser, file, size) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, offline: true });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error" || msg.text().includes("ResizeObserver loop")) errors.push(msg.text());
  });
  try {
    await page.goto(pathToFileURL(file).href + "?demo&bot=marlow");
    await page.locator("#composer-input").waitFor();
    await page.evaluate(async (size) => {
      Skydocked.data.conversations = {
        sprocket: Array.from({ length: size }, (_, i) => ({
          kind: "text", id: "msg" + i, from: i % 2 ? "bot" : "user",
          md: i % 2 ? `New **report** on last week’s review. Check the latest status within team. ${i}?`
            : `Can you pull up the report for ${i}?`,
        })),
      };
      await document.fonts.ready;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, size);

    const result = await page.evaluate(async () => {
      const button = document.querySelector('[data-action="select-bot"][data-bot="sprocket"]');
      const start = performance.now();
      button.click();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const ms = performance.now() - start;
      const scroll = document.getElementById("chat-scroll");
      const rows = document.querySelectorAll("#messages article");
      const last = rows[rows.length - 1];
      const rect = last.getBoundingClientRect();
      return {
        ms, rows: rows.length, last: last.dataset.id,
        controls: document.querySelectorAll('#messages .msg-actions button[aria-label]:not([aria-label=""])').length,
        gap: scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop,
        visible: rect.height > 0 && rect.top > 0 && rect.bottom <= document.getElementById("dock").getBoundingClientRect().top,
      };
    });
    assert.equal(result.rows, size);
    assert.equal(result.controls, 4 * size);
    assert.equal(result.last, "msg" + (size - 1));
    assert.ok(result.visible && Math.abs(result.gap) < 2, JSON.stringify(result));
    const input = page.locator("#composer-input");
    await input.focus();
    await page.evaluate(() => {
      window.typing = [];
      document.getElementById("composer-input").addEventListener("input", () => {
        const start = performance.now();
        requestAnimationFrame(() => requestAnimationFrame(() => window.typing.push(performance.now() - start)));
      });
    });
    for (const [i, char] of [..."draft"].entries()) {
      await page.keyboard.type(char);
      await page.waitForFunction((i) => window.typing.length > i, i);
    }
    assert.equal(await input.inputValue(), "draft");
    const typing = await page.evaluate(() => window.typing);
    const middle = await page.locator("#chat-scroll").evaluate(async (el) => {
      el.scrollTo({ top: el.scrollHeight / 2, behavior: "instant" });
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return el.scrollTop / el.scrollHeight;
    });
    assert.ok(middle > 0.4 && middle < 0.6);
    await page.keyboard.press("Control+,");
    await page.locator(".dialog-settings[open]").waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".dialog-settings").waitFor({ state: "detached" });
    await page.keyboard.press("Control+n");
    await page.getByPlaceholder("Name your Bot").fill("TestBot");
    await page.keyboard.press("Enter");
    await page.locator("#identity").filter({ hasText: "TestBot" }).waitFor();
    assert.deepEqual(errors, []);
    return { ...result, typing, errors };
  } finally {
    await page.close();
  }
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    for (const size of [2000, 100]) {
      for (let round = 0; round < 5; round++) {
        for (const file of files) {
          const result = await measure(browser, file, size);
          console.log(JSON.stringify({ engine: engine.name(), version: browser.version(), round, file, ...result }));
        }
      }
    }
  } finally {
    await browser.close();
  }
}
