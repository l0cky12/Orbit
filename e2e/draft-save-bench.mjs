// Node 24. Pass two production HTML files, sample pairs, Chromium CPU rate, raw|profile and optionally a fixture name.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { chromium } from "@playwright/test";

const [baseline, candidate, count = "5", rate = "1", mode = "raw", fixtureName] = process.argv.slice(2);
const pairs = Number(count);
assert.ok(baseline && candidate && Number.isInteger(pairs) && pairs > 0 && Number(rate) >= 1);
assert.ok(["raw", "profile"].includes(mode));
assert.ok(fixtureName === undefined || ["ordinary", "large", "native"].includes(fixtureName));
const builds = await Promise.all([baseline, candidate].map((path) => readFile(path)));
const server = createServer((request, response) => {
  const html = builds[Number(request.url.split("?")[0].slice(1))];
  if (!html) return response.writeHead(404).end();
  response.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" }).end(html);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ args: ["--disable-background-networking", "--disable-component-update"] });
const log = (row) => console.log(JSON.stringify(row));
log({ baseline, candidate, pairs, rate: Number(rate), mode, fixtureName, chromium: browser.version(), node: process.version });

async function withPage(run) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    await context.route("**/*", (route) => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const value = await run(page, context);
    assert.deepEqual(errors, []);
    return value;
  } finally {
    await context.close();
  }
}

function fixture(template, size, native) {
  const bot = template.value.world.bots[0];
  const bots = Array.from({ length: 16 }, (_, n) => ({
    ...bot, id: `bench-${n}`, name: `Synthetic bot ${n}`, pinned: false, primary: !n,
    preview: "", unread: false, hidden: false, resting: false, routines: [], tasks: [], suggestions: [],
  }));
  const messages = (id, i, count) => Array.from({ length: count }, (_, n) => ({
    kind: "text", id: native ? "t1" : `${id}-msg-${n}`, from: native || n % 2 ? "bot" : "user",
    md: `Synthetic message ${n} in ${id}. ${Array.from({ length: 14 }, (_, j) => ((j + 37) * (n + 57) * (i + 41)).toString(36)).join(" ")} This message is test data for inactive conversation history.`,
    ...(native && { reaction: "👍" }),
  }));
  const conversations = native
    ? Object.fromEntries(bots.slice(1, 5).map(({ id }, i) => [id, messages(id, i, 1)]))
    : Object.fromEntries(bots.map(({ id }, i) => [id, messages(id, i, i ? size : 24)]));
  if (native) {
    for (const bot of bots) bot.preview = conversations[bot.id]?.[0].md ?? "";
  }
  return {
    ...template, value: {
      world: { ...template.value.world, bots, conversations, library: {}, runs: [] },
      view: { ...template.value.view, selected: bots[0].id, drafts: { [bots[0].id]: "Bench draft " }, details: false },
    },
  };
}

function instrument({ seed, native, profile, delay }) {
  const storageKey = native ? "bench:shell:skydocked" : "skydocked";
  const setItem = Storage.prototype.setItem;
  if (!localStorage.getItem(storageKey)) setItem.call(localStorage, storageKey, seed);
  const bench = window.bench = { active: null };
  const note = (name, text, start, active = bench.active) => {
    if (active?.start !== undefined) {
      active[name].push({ units: text.length, ms: performance.now() - start, end: performance.now() - active.start });
    }
  };
  if (native) {
    const reactions = JSON.parse(seed).value.world.conversations;
    const callbacks = [];
    window.isTauri = true;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" } },
      transformCallback: (run) => callbacks.push(run) - 1,
      unregisterCallback() {},
      async invoke(command, args) {
        switch (command) {
          case "home_status": return { kind: "local" };
          case "load_documents": return { skydocked: localStorage.getItem(storageKey), onboarding_completed: '{"version":1,"value":true}' };
          case "save_document": {
            if (args.key !== "skydocked") return;
            const active = bench.active;
            const start = performance.now();
            if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
            setItem.call(localStorage, storageKey, args.text);
            note("writes", args.text, start, active);
            return;
          }
          case "desktop_status": return { agentd: { state: "connected", url: "http://127.0.0.1" }, shortcut: { state: "off" } };
          case "follow": {
            const reply = callbacks[args.updates.id];
            const reaction = reactions[args.botId]?.[0];
            reply({ index: 0, message: { kind: "opening", lastSeq: reaction ? 1 : 0 } });
            if (reaction) reply({ index: 1, message: { kind: "events", events: [{
              seq: 1, kind: "assistant_message", at: "2026-01-01T00:00:00Z",
              content: [{ type: "text", text: reaction.md }],
            }] } });
            return;
          }
          case "list_dictionary": return [];
          default: return null;
        }
      },
    };
  } else {
    Storage.prototype.setItem = function (key, text) {
      const start = performance.now();
      setItem.call(this, key, text);
      if (key === storageKey) note("writes", text, start);
    };
  }
  if (profile) {
    const stringify = JSON.stringify;
    JSON.stringify = function (value, ...rest) {
      const start = performance.now();
      const result = stringify(value, ...rest);
      if (value?.view || value?.value?.view || (value?.drafts && value?.prefs) ||
          (Array.isArray(value?.bots) && value?.conversations)) {
        note("serialization", result, start);
      }
      return result;
    };
  }
  document.addEventListener("input", ({ target }) => {
    const active = bench.active;
    if (!active || target.id !== "composer-input") return;
    active.start = performance.now();
    requestAnimationFrame(() => {
      active.firstFrame = performance.now() - active.start;
      active.visible = target.value;
      requestAnimationFrame(() => { active.secondFrame = performance.now() - active.start; });
    });
  }, true);
}

async function sample(side, round, name, seed, native, delay) {
  const query = native ? "" : "?demo";
  return withPage(async (page, context) => {
    await page.addInitScript(instrument, { seed: JSON.stringify(seed), native, profile: mode === "profile", delay });
    await page.goto(`${origin}/${side}${query}`);
    const field = page.locator("#composer-input");
    await field.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)))));
    const count = native ? 0 : 24;
    assert.equal(await page.locator("#messages article").count(), count);

    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: Number(rate) });
    const key = native ? "bench:shell:skydocked" : "skydocked";
    const expected = structuredClone(seed);
    const hashes = [];
    let heapBefore, heapAfter;
    if (mode === "profile") {
      await cdp.send("HeapProfiler.collectGarbage");
      heapBefore = (await cdp.send("Runtime.getHeapUsage")).usedSize;
    }
    for (const temperature of ["cold", "warm"]) {
      const before = expected.value.view.drafts["bench-0"];
      assert.equal(await field.inputValue(), before);
      await field.focus();
      await field.evaluate((input) => input.setSelectionRange(input.value.length, input.value.length));
      await page.evaluate(() => { bench.active = { writes: [], serialization: [] }; });
      await page.keyboard.insertText("x");
      await page.waitForFunction(() => bench.active?.secondFrame !== undefined && bench.active.writes.length);
      const { raw, timing } = await page.evaluate((key) => {
        const timing = bench.active;
        bench.active = null;
        return { raw: localStorage.getItem(key), timing };
      }, key);
      const after = expected.value.view.drafts["bench-0"] += "x";
      assert.equal(timing.visible, after);
      assert.equal(timing.writes.length, 1);
      if (!native) assert.ok(timing.writes[0].end <= timing.firstFrame);
      assert.deepEqual(JSON.parse(raw), expected);
      assert.equal(await page.locator("#messages article").count(), count);
      const hash = createHash("sha256").update(raw).digest("hex");
      hashes.push(hash);
      log({ side, round, name, temperature, bytes: Buffer.byteLength(raw), hash, ...timing });
    }
    if (mode === "profile") {
      await cdp.send("HeapProfiler.collectGarbage");
      heapAfter = (await cdp.send("Runtime.getHeapUsage")).usedSize;
    }
    await page.reload();
    await field.waitFor();
    assert.equal(await field.inputValue(), expected.value.view.drafts["bench-0"]);
    assert.deepEqual(JSON.parse(await page.evaluate((key) => localStorage.getItem(key), key)), expected);
    if (mode === "profile") {
      await cdp.send("HeapProfiler.collectGarbage");
      const heapAfterReload = (await cdp.send("Runtime.getHeapUsage")).usedSize;
      log({ side, round, name, heapBefore, heapAfter, heapAfterReload });
    }
    return hashes;
  });
}

let errors = 0;
try {
  const template = await withPage(async (page) => {
    await page.goto(origin + "/0?demo");
    await page.locator('.msg[data-kind="text"]').last().click({ button: "right" });
    await page.locator(".menu-reactions [data-emoji]").first().click();
    await page.locator("#composer-input").fill("seed");
    return page.evaluate(() => JSON.parse(localStorage.getItem("skydocked")));
  });
  const scenarios = [
    ["ordinary", fixture(template, 8, false), false, 0],
    ["large", fixture(template, 600, false), false, 0],
    ["native", fixture(template, 0, true), true, 60],
  ].filter(([name]) => fixtureName === undefined || name === fixtureName);
  for (let round = 1; round <= pairs; round++) {
    for (const scenario of round % 2 ? scenarios : scenarios.toReversed()) {
      let hashes;
      for (const side of round % 2 ? [0, 1] : [1, 0]) {
        try {
          const saved = await sample(side, round, ...scenario);
          if (hashes) assert.deepEqual(saved, hashes, "The two builds saved different bytes");
          hashes = saved;
        } catch (error) {
          errors++;
          log({ side, round, name: scenario[0], error: error.message.slice(0, 1800) });
        }
      }
    }
  }
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
log({ errors });
process.exitCode = errors ? 1 : 0;
