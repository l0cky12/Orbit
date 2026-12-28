import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { chromium } from "playwright";

const [baselinePath, candidatePath, mode = "raw"] = process.argv.slice(2);
assert.ok(baselinePath && candidatePath && ["raw", "count", "behavior", "slow", "profile"].includes(mode),
  "Usage: node e2e/stream-preview-bench.mjs BASELINE.html CANDIDATE.html [raw|count|behavior|slow|profile]");
if (mode === "profile") assert.ok(process.env.ORBIT_PROFILE_DIR, "Set ORBIT_PROFILE_DIR for CPU profiles");
const bundles = {
  baseline: await readFile(baselinePath),
  candidate: await readFile(candidatePath),
};
const server = createServer((request, response) => {
  const bundle = bundles[request.url.slice(1)];
  if (Buffer.isBuffer(bundle)) response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(bundle);
  else response.writeHead(204).end();
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ args: ["--disable-background-networking"] });
console.log(JSON.stringify({
  mode, node: process.version, browser: browser.version(),
  bundles: Object.fromEntries(Object.entries(bundles).map(([name, html]) =>
    [name, createHash("sha256").update(html).digest("hex")])),
}));

function bridge() {
  let id = 0;
  const callbacks = new Map();
  const previews = [];
  const documents = { onboarding_completed: JSON.stringify({ version: 1, value: true }) };
  const followers = new Map();
  const at = "2026-12-26T18:00:00.000Z";
  window.isTauri = true;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    transformCallback(fn) { callbacks.set(++id, fn); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc(path) { return path; },
    async invoke(command, args) {
      if (command === "follow") followers.set(args.botId, { id: args.updates.id, index: 0 });
      if (command === "home_status") return { kind: "local" };
      if (command === "load_documents") return { ...documents };
      if (command === "save_document") documents[args.key] = args.text;
      if (command === "remove_document") delete documents[args.key];
      if (command === "desktop_status") return { agentd: { state: "connected", url: location.origin }, shortcut: { state: "off" }, trayShown: false, notifications: null, hyprland: null, openAtLogin: null };
      if (command === "plugin:event|listen") return ++id;
      if (command.includes("provider")) return { configured: { provider: "synthetic", model: null, effort: null }, api: [], cli: [] };
      if (command === "preview_link") {
        const { url } = args;
        previews.push(url);
        if (fixture.delayPreview) await new Promise(resolve => { fixture.releasePreview = resolve; });
        return { url, preview: { url, domain: new URL(url).hostname, title: "Synthetic source", description: "" } };
      }
      if (["workspace_files", "list_files", "list_bots", "peer_roster", "list_roster"].includes(command)) return [];
      if (command === "library_files" || command === "list_library_files") return { files: [], folders: [] };
      if (command === "follow_routines") {
        callbacks.get(args.updates.id)({ index: 0, message: { routines: [], runs: [] } });
      }
      return null;
    },
  };
  window.fixture = {
    previews, followers, at,
    emit(message, bot = "chief-of-staff") {
      const route = followers.get(bot);
      callbacks.get(route.id)({ index: route.index++, message });
    },
  };
}

function setup(oldReplies) {
  const { at, emit } = fixture;
  const initial = [];
  const event = (events, kind, fields, offset = 0) => {
    events.push({ at, kind, seq: offset + events.length + 1, ...fields });
  };
  event(initial, "session_created", { title: "Synthetic report" });
  for (let i = 0; i < oldReplies; i++) {
    const turnId = "old-turn-" + i;
    const text = i === 0 ? "Read https://known.invalid/report" : "Read the report";
    event(initial, "turn_started", { turnId, text });
    const citations = Array.from({ length: 10 }, (_, j) =>
      `[Source ${j}](https://citation-${j}.invalid/doc-${i}) recorded a synthetic status update.`).join(" ");
    event(initial, "assistant_message", { turnId, model: "synthetic", content: [{ type: "text", text: citations }] });
    event(initial, "turn_ended", { turnId, status: "completed", reason: "" });
  }
  const turnId = "active-turn";
  const text = "End of synthetic report.";
  event(initial, "turn_started", { turnId, text: "Summarize the report" });
  const sent = [];
  event(sent, "assistant_message", { turnId, model: "synthetic", content: [{ type: "text", text }] }, initial.length);
  event(sent, "turn_ended", { turnId, status: "completed", reason: "" }, initial.length);
  const reply = `[data-id="t${sent[0].seq}"] .bubble`;
  const anchors = () => [...document.querySelectorAll("#messages article.from-bot a.cite")];
  fixture.reset = () => {
    emit({ kind: "cleared" });
    emit({ kind: "opening", lastSeq: initial.at(-1).seq });
    emit({ kind: "events", events: initial });
  };
  fixture.measure = async count => {
    const before = anchors().at(-1);
    if (!before) throw Error("Historical citations did not render");
    let historicalUrlParses = 0;
    const parse = URL.parse;
    if (count) URL.parse = function (url, ...args) {
      if (String(url).startsWith("https://citation-")) historicalUrlParses++;
      return parse.call(this, url, ...args);
    };
    const start = performance.now();
    try {
      const frames = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error("Reply did not render")), 7000);
        const frame = () => {
          if (document.querySelector(reply)?.textContent !== text) {
            requestAnimationFrame(frame);
            return;
          }
          const readyFrameMs = performance.now() - start;
          requestAnimationFrame(() => {
            clearTimeout(timeout);
            resolve({ readyFrameMs, nextFrameMs: performance.now() - start });
          });
        };
        requestAnimationFrame(frame);
      });
      emit({ kind: "events", events: sent });
      const callbackMs = performance.now() - start;
      const result = await frames;
      const actual = anchors();
      if (actual.length !== oldReplies * 10 || actual.at(-1) !== before ||
          actual.some((anchor, i) => anchor.href !== `https://citation-${i % 10}.invalid/doc-${Math.floor(i / 10)}` ||
            anchor.textContent !== `Source ${i % 10}`) ||
          document.querySelectorAll("#messages article.from-bot").length !== oldReplies + 1 ||
          fixture.previews.length || document.querySelector(".link-card")) throw Error("Unexpected transcript or preview");
      return { ...result, callbackMs, historicalUrlParses: count ? historicalUrlParses : undefined };
    } finally {
      if (count) URL.parse = parse;
    }
  };
  fixture.reset();
}

async function frames(page) {
  await page.evaluate(async () => {
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
  });
}

async function checkEvidence(page) {
  const a = "https://first.invalid/source";
  const b = "https://second.invalid/source";
  const primary = "chief-of-staff";
  const emit = async (bot, update) => page.evaluate(({ bot, update }) => {
    fixture.emit(update, bot);
  }, { bot, update });
  const part = (seq, kind, fields) => ({
    seq, kind, at: "2026-12-26T18:00:00.000Z", turnId: "main", ...fields,
  });
  const history = text => [
    part(1, "turn_started", { text }),
    part(2, "assistant_message", { model: "synthetic", content: [{ type: "text", text: `[First](${a}) [Second](${b})` }] }),
    part(3, "turn_ended", { status: "completed", reason: "" }),
  ];
  const deliver = (bot, events) => emit(bot, { kind: "events", events });
  const assertRendered = async (urls, requests) => {
    await page.locator("#messages a.cite").last().waitFor({ state: "attached" });
    const results = await page.evaluate(async () => {
      const snapshots = [];
      for (let i = 0; i < 2; i++) {
        await new Promise(requestAnimationFrame);
        snapshots.push({
          cards: [...document.querySelectorAll("#messages a.link-card")].map(link => link.href),
          citations: [...document.querySelectorAll("#messages article.from-bot a.cite")].map(link => link.href),
          requests: [...fixture.previews],
        });
      }
      return snapshots;
    });
    assert.deepEqual(results, Array(2).fill({ cards: urls, citations: [a, b], requests }));
  };

  await emit(primary, { kind: "opening", lastSeq: 3 });
  await deliver(primary, history("No trusted URL"));
  await assertRendered([], []);

  // A resumed stream adds evidence for an existing assistant citation.
  await deliver(primary, [part(4, "turn_started", { turnId: "new", text: a })]);
  await page.locator(`#messages a.link-card[href="${a}"]`).waitFor({ state: "attached" });
  await assertRendered([a], [a]);
  const original = await page.locator("#messages a.link-card").elementHandle();
  // Resume after a delivery gap with the next event on the same channel.
  await frames(page);
  await deliver(primary, [part(5, "turn_ended", { turnId: "new", status: "completed", reason: "" })]);
  await assertRendered([a], [a]);
  assert.equal(await original.evaluate(node => node === document.querySelector("#messages a.link-card")), true);

  // A replacement session can replay in chunks after a gap.
  await emit(primary, { kind: "cleared" });
  await emit(primary, { kind: "opening", lastSeq: 3 });
  await deliver(primary, history(b).slice(0, 1));
  await frames(page);
  assert.equal(await page.locator("#messages a.link-card").count(), 0);
  assert.deepEqual(await page.evaluate(() => fixture.previews), [a]);
  await deliver(primary, history(b).slice(1));
  await page.locator(`#messages a.link-card[href="${b}"]`).waitFor({ state: "attached" });
  await assertRendered([b], [a, b]);

  await page.locator('#sidebar [data-action="create-bot"]:visible').first().click();
  await page.locator('dialog[open] input[name="name"]').fill("Second chat");
  await page.locator('dialog[open] [type="submit"]').click();
  const second = await page.locator('#sidebar [data-bot]').filter({ hasText: "Second chat" }).first().getAttribute("data-bot");
  assert.ok(second);
  await page.waitForFunction(bot => fixture.followers.has(bot), second);
  await emit(second, { kind: "opening", lastSeq: 3 });
  await deliver(second, history("Same citations, no trusted URL"));
  await assertRendered([], [a, b]);
  await page.locator(`#sidebar [data-bot="${primary}"]:visible`).first().click();
  await page.locator(`#messages a.link-card[href="${b}"]`).waitFor({ state: "attached" });
  await assertRendered([b], [a, b, b]);

  await emit(primary, { kind: "cleared" });
  await emit(primary, { kind: "opening", lastSeq: 3 });
  await deliver(primary, history("No trusted URL"));
  await assertRendered([], [a, b, b]);

  const call = seq => part(seq, "tool_call", { callId: `call-${seq}`, tool: "read_file", access: "safe", input: { path: "report.md" } });
  const result = (seq, callId, output) => part(seq, "tool_result", { callId, output, status: "ok" });
  await deliver(primary, [call(4), result(5, "call-4", a)]);
  await page.locator(`#messages a.link-card[href="${a}"]`).waitFor({ state: "attached" });
  await assertRendered([a], [a, b, b, a]);

  // Replace the only trusted URL without changing the evidence set size.
  await deliver(primary, [part(6, "tool_started", { callId: "call-4" }), call(7), result(8, "call-7", b)]);
  await page.locator(`#messages a.link-card[href="${b}"]`).waitFor({ state: "attached" });
  await assertRendered([b], [a, b, b, a, b]);
  await deliver(primary, [part(9, "tool_started", { callId: "call-7" })]);
  await assertRendered([], [a, b, b, a, b]);

  // A slow preview response must not restore evidence that has since been removed.
  await page.evaluate(() => { fixture.delayPreview = true; });
  await deliver(primary, [result(10, "call-4", a)]);
  await page.waitForFunction(() => Boolean(fixture.releasePreview));
  await assertRendered([], [a, b, b, a, b, a]);
  await deliver(primary, [part(11, "tool_started", { callId: "call-4" })]);
  await frames(page);
  await page.evaluate(() => fixture.releasePreview());
  await assertRendered([], [a, b, b, a, b, a]);
}

async function sample(build, oldReplies, round) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  const failures = [];
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === origin || ["data:", "blob:"].includes(url.protocol)) return route.continue();
    failures.push("External request: " + url.origin);
    return route.abort();
  });
  await context.addInitScript(bridge);
  const page = await context.newPage();
  page.on("pageerror", error => failures.push(error.message));
  page.on("console", message => { if (message.type() === "error") failures.push(message.text()); });
  try {
    if (mode === "slow") {
      const cdp = await context.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    }
    await page.goto(`${origin}/${build}`);
    await page.waitForFunction(() => fixture.followers.has("chief-of-staff"));
    if (mode === "behavior") {
      await checkEvidence(page);
      assert.deepEqual(failures, []);
      console.log(JSON.stringify({ build, mode, errors: 0 }));
      return;
    }
    await page.evaluate(setup, oldReplies);
    for (const temperature of ["cold", "warm"]) {
      if (temperature === "warm") await page.evaluate(() => fixture.reset());
      await page.locator("#messages a.cite").last().waitFor({ state: "attached" });
      await frames(page);
      const cdp = mode === "profile" ? await context.newCDPSession(page) : null;
      if (cdp) {
        await cdp.send("Profiler.enable");
        await cdp.send("Profiler.setSamplingInterval", { interval: 250 });
        await cdp.send("Profiler.start");
      }
      const result = await page.evaluate(count => fixture.measure(count), mode === "count");
      if (cdp) {
        const { profile } = await cdp.send("Profiler.stop");
        await cdp.detach();
        await writeFile(join(process.env.ORBIT_PROFILE_DIR, `${build}-${temperature}.cpuprofile`), JSON.stringify(profile));
      }
      assert.deepEqual(failures, []);
      console.log(JSON.stringify({ build, round, oldReplies, temperature, ...result, errors: 0 }));
    }
  } finally {
    await context.close();
  }
}

try {
  const rounds = ["raw", "slow"].includes(mode) ? 6 : 1;
  for (let round = 0; round < rounds; round++) {
    const order = round % 2 ? ["candidate", "baseline"] : ["baseline", "candidate"];
    for (const size of mode === "behavior" ? [0] : mode === "profile" ? [480] : round % 2 ? [480, 24] : [24, 480]) {
      for (const build of order) await sample(build, size, round);
    }
  }
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
