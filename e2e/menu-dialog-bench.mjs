// Reproducible menu, picker, slash-menu, settings dialog, and bot-switch latency benchmark.
// Usage: NODE_PATH=e2e/node_modules node e2e/menu-dialog-bench.mjs BASELINE.html [CANDIDATE.html] [--rounds 5] [--engines chromium,webkit] [--rates 1,4] [--sizes small,large] [--profile DIR]
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "@playwright/test";

const args = process.argv.slice(2);
const files = [];
let rounds = 5;
let engineNames = ["chromium", "webkit"];
let rates = [1, 4];
let sizeNames = ["small", "large"];
let profileDir = null;
let debug = false;

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--rounds") rounds = Number(args[++i]);
  else if (arg === "--engines") engineNames = args[++i].split(",");
  else if (arg === "--rates") rates = args[++i].split(",").map(Number);
  else if (arg === "--sizes") sizeNames = args[++i].split(",");
  else if (arg === "--profile") profileDir = args[++i];
  else if (arg === "--debug") debug = true;
  else files.push(arg);
}

assert.ok(files.length === 1 || files.length === 2, "Pass 1 or 2 production HTML files");
assert.ok(Number.isInteger(rounds) && rounds >= 1, "--rounds must be a positive integer");
if (profileDir) mkdirSync(profileDir, { recursive: true });

const SIZES = {
  small: { bots: 8, messages: 20 },
  large: { bots: 200, messages: 2000 },
};

const ENGINES = { chromium, webkit };

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {
    median: Math.round(median * 10) / 10,
    min: Math.round(sorted[0] * 10) / 10,
    max: Math.round(sorted.at(-1) * 10) / 10,
    n: sorted.length,
  };
}

async function measureOne(browser, engineName, file, sizeName, rate, profileFile) {
  const { bots: botCount, messages: msgCount } = SIZES[sizeName];
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, offline: true });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error" || msg.text().includes("ResizeObserver loop")) {
      errors.push(`console: ${msg.text()}`);
    }
  });

  try {
    await page.goto(pathToFileURL(file).href + "?demo&bot=marlow");
    await page.locator("#composer-input").waitFor();

    await page.evaluate(async ({ botCount, msgCount }) => {
      const base = Skydocked.data.bots[0];
      const bots = Array.from({ length: botCount }, (_, i) => ({
        ...base,
        id: i === 0 ? "marlow" : i === 1 ? "sprocket" : `bench-bot-${i}`,
        name: i === 0 ? "Marlow" : i === 1 ? "Sprocket" : `Helper ${i}`,
        pinned: i < 3,
        primary: i === 0,
        unread: i % 7 === 0,
        hidden: false,
        resting: false,
        routines: [],
        tasks: [],
        suggestions: [],
      }));
      const makeMsgs = (prefix, count) =>
        Array.from({ length: count }, (_, i) => ({
          kind: "text",
          id: `${prefix}-${i}`,
          from: i % 2 ? "bot" : "user",
          md: i % 2
            ? `Status **report** for milestone ${i}. Everything is on track with [notes](https://example.invalid/${i}).`
            : `Please summarize item ${i} and check status.`,
        }));
      Skydocked.data.bots = bots;
      Skydocked.data.conversations = {
        marlow: makeMsgs("m", msgCount),
        sprocket: makeMsgs("s", msgCount),
      };
      Skydocked.set({ selected: "marlow" });
      await document.fonts.ready;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }, { botCount, msgCount });

    await page.waitForFunction(
      (n) => document.querySelectorAll("#sidebar [data-bot]").length === n,
      botCount,
    );
    await page.waitForFunction(
      (n) => document.querySelectorAll("#messages article").length === n,
      msgCount,
    );

    const cdp = engineName === "chromium" ? await context.newCDPSession(page) : null;
    if (cdp) {
      await cdp.send("Performance.enable");
      if (rate > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate });
    }

    const getTaskDurationMs = async () => {
      if (!cdp) return null;
      const { metrics } = await cdp.send("Performance.getMetrics");
      const td = metrics.find((m) => m.name === "TaskDuration");
      return td ? td.value * 1000 : null;
    };

    if (cdp && profileFile) {
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.setSamplingInterval", { interval: 250 });
      await cdp.send("Profiler.start");
    }

    const timed = async (action, selector) => {
      const t0Task = await getTaskDurationMs();
      const result = await page.evaluate(async ({ action, selector }) => {
        const start = performance.now();
        if (action === "composerMenu") {
          document.querySelector('[data-action="composer-menu"]').click();
        } else if (action === "modelPicker") {
          document.querySelector('[data-action="model-picker"]').click();
        } else if (action === "messageMenu") {
          const msg = [...document.querySelectorAll('.msg[data-kind="text"]')].at(-1);
          msg.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 600, clientY: 400 }));
        } else if (action === "settingsBotsTab") {
          document.querySelector('.settings-nav [data-page="bots"]').click();
        } else if (action === "botSwitch") {
          document.querySelector('[data-action="select-bot"][data-bot="sprocket"]').click();
        }
        const deadline = start + 10_000;
        while (performance.now() < deadline) {
          const el = selector === "ROSTER"
            ? [...document.querySelectorAll(".settings-page h3")].find((h) => h.textContent === "Roster")
            : document.querySelector(selector);
          if (el && el.getBoundingClientRect().height > 0) {
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            const live = selector === "ROSTER"
              ? [...document.querySelectorAll(".settings-page h3")].find((h) => h.textContent === "Roster")
              : document.querySelector(selector);
            return { ms: performance.now() - start, painted: Boolean(live && live.getBoundingClientRect().height > 0) };
          }
          await new Promise((r) => requestAnimationFrame(r));
        }
        throw new Error(`Timed out waiting for ${selector} after ${action}`);
      }, { action, selector });
      const t1Task = await getTaskDurationMs();
      assert.equal(result.painted, true, `${action} did not paint`);
      return {
        ms: Math.round(result.ms * 10) / 10,
        taskMs: t0Task !== null && t1Task !== null ? Math.round((t1Task - t0Task) * 10) / 10 : null,
      };
    };

    const stepLog = (msg) => { if (debug) console.error(`[debug ${engineName}/${sizeName}/${rate}x] ${msg}`); };
    const metrics = {};

    stepLog("1. composerMenu");
    metrics.composerMenu = await timed("composerMenu", ".composer-menu");
    await page.keyboard.press("Escape");
    await page.locator(".composer-menu").waitFor({ state: "detached" });

    stepLog("2. modelPicker");
    metrics.modelPicker = await timed("modelPicker", ".picker-menu");
    await page.keyboard.press("Escape");
    await page.locator(".picker-menu").waitFor({ state: "detached" });

    stepLog("3. slashMenu");
    await page.locator("#composer-input").focus();
    const slashT0Task = await getTaskDurationMs();
    await page.evaluate(() => {
      window.__benchSlash = null;
      const input = document.getElementById("composer-input");
      const onInput = () => {
        const start = performance.now();
        input.removeEventListener("input", onInput, true);
        const check = () => {
          const el = document.querySelector(".slash-menu");
          if (el && el.getBoundingClientRect().height > 0) {
            requestAnimationFrame(() => requestAnimationFrame(() => {
              window.__benchSlash = { ms: performance.now() - start, painted: el.getBoundingClientRect().height > 0 };
            }));
          } else if (performance.now() - start < 15_000) {
            requestAnimationFrame(check);
          } else {
            window.__benchSlash = { error: "Slash menu did not paint" };
          }
        };
        requestAnimationFrame(check);
      };
      input.addEventListener("input", onInput, true);
    });
    await page.keyboard.type("/");
    const slashRes = await page.waitForFunction(() => window.__benchSlash, null, { timeout: 15_000 }).then((h) => h.jsonValue());
    if (slashRes.error) throw new Error(slashRes.error);
    const slashT1Task = await getTaskDurationMs();
    assert.equal(slashRes.painted, true);
    metrics.slashMenu = {
      ms: Math.round(slashRes.ms * 10) / 10,
      taskMs: slashT0Task !== null && slashT1Task !== null ? Math.round((slashT1Task - slashT0Task) * 10) / 10 : null,
    };
    await page.keyboard.press("Escape");
    await page.keyboard.press("Backspace");

    stepLog("4. messageMenu");
    metrics.messageMenu = await timed("messageMenu", ".menu .menu-reactions");
    await page.keyboard.press("Escape");
    await page.locator(".menu .menu-reactions").waitFor({ state: "detached" });

    stepLog("5. settingsDialog");
    const setT0Task = await getTaskDurationMs();
    await page.evaluate(() => {
      window.__benchSettings = null;
      const onKey = (e) => {
        if (e.key === ",") {
          const start = performance.now();
          window.removeEventListener("keydown", onKey, true);
          const check = () => {
            const el = document.querySelector(".dialog-settings[open]");
            if (el && el.getBoundingClientRect().height > 0) {
              requestAnimationFrame(() => requestAnimationFrame(() => {
                window.__benchSettings = { ms: performance.now() - start, painted: el.getBoundingClientRect().height > 0 };
              }));
            } else if (performance.now() - start < 15_000) {
              requestAnimationFrame(check);
            } else {
              window.__benchSettings = { error: "Settings dialog did not paint" };
            }
          };
          requestAnimationFrame(check);
        }
      };
      window.addEventListener("keydown", onKey, true);
    });
    await page.keyboard.press("Control+,");
    const setRes = await page.waitForFunction(() => window.__benchSettings, null, { timeout: 15_000 }).then((h) => h.jsonValue());
    if (setRes.error) throw new Error(setRes.error);
    const setT1Task = await getTaskDurationMs();
    assert.equal(setRes.painted, true);
    metrics.settingsDialog = {
      ms: Math.round(setRes.ms * 10) / 10,
      taskMs: setT0Task !== null && setT1Task !== null ? Math.round((setT1Task - setT0Task) * 10) / 10 : null,
    };

    stepLog("6. settingsBotsTab");
    metrics.settingsBotsTab = await timed("settingsBotsTab", "ROSTER");
    await page.keyboard.press("Escape");
    await page.locator(".dialog-settings").waitFor({ state: "detached" });

    stepLog("7. botSwitch");
    metrics.botSwitch = await timed("botSwitch", `[data-id="s-${msgCount - 1}"]`);
    stepLog("done");

    if (cdp && profileFile) {
      const { profile } = await cdp.send("Profiler.stop");
      writeFileSync(profileFile, JSON.stringify(profile));
    }

    assert.deepEqual(errors, [], `Console/page errors: ${errors.join("; ")}`);
    return { metrics, errors: 0 };
  } finally {
    await context.close();
  }
}

const allResults = [];

for (const engineName of engineNames) {
  const engine = ENGINES[engineName];
  assert.ok(engine, `Unknown engine: ${engineName}`);
  const browser = await engine.launch();
  try {
    const activeRates = engineName === "webkit" ? [1] : rates;
    for (const sizeName of sizeNames) {
      for (const rate of activeRates) {
        for (let round = 0; round < rounds; round++) {
          const order = files.length === 2
            ? (round % 2 === 0 ? [0, 1] : [1, 0])
            : [0];
          for (const side of order) {
            const label = files.length === 2 ? (side === 0 ? "baseline" : "candidate") : "baseline";
            const profileFile = profileDir && engineName === "chromium" && sizeName === "large" && rate === 4 && round === 0
              ? join(profileDir, `menu-dialog-${label}-large-4x.cpuprofile`)
              : null;
            const res = await measureOne(browser, engineName, files[side], sizeName, rate, profileFile);
            const row = { engine: engineName, version: browser.version(), size: sizeName, rate, round, side: label, ...res };
            allResults.push(row);
            console.log(JSON.stringify(row));
          }
        }
      }
    }
  } finally {
    await browser.close();
  }
}

const groups = new Map();
for (const row of allResults) {
  const key = `${row.engine}|${row.size}|${row.rate}x|${row.side}`;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(row);
}

console.error("\n=== SUMMARY (median [min..max] ms) ===");
for (const [key, rows] of groups) {
  const summary = {};
  for (const metricName of Object.keys(rows[0].metrics)) {
    const msStats = stats(rows.map((r) => r.metrics[metricName].ms));
    const taskVals = rows.map((r) => r.metrics[metricName].taskMs).filter((v) => v !== null);
    const taskStats = taskVals.length ? stats(taskVals) : null;
    summary[metricName] = taskStats
      ? `${msStats.median} [${msStats.min}..${msStats.max}] (task ${taskStats.median})`
      : `${msStats.median} [${msStats.min}..${msStats.max}]`;
  }
  console.error(key, JSON.stringify(summary));
}
