import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Run from the repo root after building both copies and installing Playwright in e2e.
const [baseline, candidate] = process.argv.slice(2);
assert.ok(baseline && candidate, "Usage: node tools/visual/attachment-selection.mjs BASELINE_HTML CANDIDATE_HTML");
const { chromium } = createRequire(resolve("e2e/package.json"))("playwright");
const rounds = Number(process.env.ROUNDS ?? 5);
const rate = Number(process.env.CPU_RATE ?? 1);
const profileDir = process.env.PROFILE_DIR;
const fallback = process.env.FALLBACK === "1";
const browser = await chromium.launch();
const hash = (value) => createHash("sha256").update(value).digest("hex");

async function storedHashes(page) {
  return page.evaluate(async () => {
    const values = await new Promise((resolve, reject) => {
      const open = indexedDB.open("orbit-attachments", 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const all = db.transaction("files").objectStore("files").getAll();
        all.onsuccess = () => { db.close(); resolve(all.result); };
        all.onerror = () => { db.close(); reject(all.error); };
      };
    });
    return Promise.all(values.map(async (value) => {
      const digest = await crypto.subtle.digest("SHA-256", value instanceof Blob ? await value.arrayBuffer() : Uint8Array.from(atob(value), (c) => c.charCodeAt(0)));
      return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    }));
  });
}

async function run(build, html, kind, round) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, offline: true });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      if (/^https?:/.test(request.url())) errors.push("Unexpected HTTP request");
    });
    if (fallback) await page.addInitScript(() => { delete Uint8Array.prototype.toBase64; });
    const cdp = rate !== 1 || profileDir ? await context.newCDPSession(page) : undefined;
    if (rate !== 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate });
    if (profileDir) await cdp.send("Profiler.enable");
    await page.goto(pathToFileURL(resolve(html)).href + "?demo&bot=marlow");
    const native = await page.evaluate(() => typeof Uint8Array.prototype.toBase64 === "function");
    assert.equal(native, !fallback);
    const count = kind === "large" ? 10 : 1;
    const size = kind === "large" ? 768 * 1024 : 32 * 1024;
    const files = Array.from({ length: count }, (_, index) => ({
      name: "notes-" + index + ".txt", mimeType: "text/plain", buffer: Buffer.alloc(size, 65 + index),
    }));
    const names = files.map(({ name }) => name);
    const expected = files.map(({ buffer }) => hash(buffer)).sort();
    await page.evaluate((names) => {
      window.selectionTimes = [];
      document.addEventListener("change", (event) => {
        if (event.target.id !== "attach-files") return;
        const start = performance.now();
        function measure() {
          const tiles = [...document.querySelectorAll(".pending-files .attached-file")];
          if (tiles.length === names.length && tiles.every((tile, index) => tile.title === names[index])) {
            requestAnimationFrame(() => window.selectionTimes.push(performance.now() - start));
          } else requestAnimationFrame(measure);
        }
        requestAnimationFrame(measure);
      }, true);
    }, names);

    const samples = [];
    for (const temperature of ["cold", "warm"]) {
      const step = samples.length;
      if (profileDir) await cdp.send("Profiler.start");
      await page.locator("#attach-files").setInputFiles(files);
      const ms = await page.waitForFunction((index) => window.selectionTimes[index], step).then((result) => result.jsonValue());
      if (profileDir) {
        const { profile } = await cdp.send("Profiler.stop");
        await writeFile(resolve(profileDir, [build, kind, round, temperature].join("-") + ".cpuprofile"), JSON.stringify(profile));
      }
      assert.deepEqual((await storedHashes(page)).sort(), expected);
      samples.push({ build, kind, round, temperature, count, size, rate, fallback, ms });
      if (temperature === "cold") {
        for (const name of names) await page.getByRole("button", { name: "Remove " + name, exact: true }).click();
        await page.waitForFunction(async () => new Promise((resolve, reject) => {
          const open = indexedDB.open("orbit-attachments", 1);
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const count = db.transaction("files").objectStore("files").count();
            count.onsuccess = () => { db.close(); resolve(count.result === 0); };
            count.onerror = () => { db.close(); reject(count.error); };
          };
        }));
      }
    }
    await page.locator("#composer-input").fill("Check attachment persistence");
    await page.locator("#composer-input").press("Enter");
    await page.waitForFunction(() => localStorage.getItem("skydocked")?.includes("Check attachment persistence") &&
      localStorage.getItem("skydocked")?.includes("Attached file: attachments/"));
    await page.reload();
    await page.waitForFunction((names) => {
      const tiles = [...document.querySelectorAll(".sent-files .attached-file")];
      return tiles.length === names.length && tiles.every((tile, index) => tile.title === names[index]);
    }, names);
    assert.deepEqual((await storedHashes(page)).sort(), expected);
    assert.deepEqual(errors, []);
    for (const sample of samples) console.log(JSON.stringify({ ...sample, chromium: browser.version(), errors: 0 }));
  } finally {
    await context.close();
  }
}

try {
  for (let round = 0; round < rounds; round++) {
    for (const kind of round % 2 ? ["large", "small"] : ["small", "large"]) {
      const pair = [["baseline", baseline], ["candidate", candidate]];
      for (const [build, html] of round % 2 ? pair.reverse() : pair) {
        try {
          await run(build, html, kind, round);
        } catch (error) {
          console.log(JSON.stringify({ build, kind, round, rate, fallback, errors: 1, error: error.message }));
          throw error;
        }
      }
    }
  }
} finally {
  await browser.close();
}
