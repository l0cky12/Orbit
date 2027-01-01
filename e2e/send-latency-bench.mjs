// Reproducible send-to-first-paint UI latency and local daemon POST-to-first-SSE-chunk benchmark
// using the local FakeProvider (src/fake.ts), with optional Node V8 CPU profiling.
// Usage: NODE_PATH=e2e/node_modules node e2e/send-latency-bench.mjs --html-base BASE.html [--html-cand CAND.html] [--dist-base DIR] [--dist-cand DIR] [--rounds 5] [--history 10,200] [--profile DIR]
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { Session as InspectorSession } from "node:inspector/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const args = process.argv.slice(2);
let htmlBase = null;
let htmlCand = null;
let distBase = resolve("dist");
let distCand = null;
let rounds = 5;
let historySizes = [10, 200];
let profileDir = null;
let uiRates = [1, 4];

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--html-base") htmlBase = resolve(args[++i]);
  else if (arg === "--html-cand") htmlCand = resolve(args[++i]);
  else if (arg === "--dist-base") distBase = resolve(args[++i]);
  else if (arg === "--dist-cand") distCand = resolve(args[++i]);
  else if (arg === "--rounds") rounds = Number(args[++i]);
  else if (arg === "--history") historySizes = args[++i].split(",").map(Number);
  else if (arg === "--profile") profileDir = resolve(args[++i]);
  else if (arg === "--rates") uiRates = args[++i].split(",").map(Number);
}

assert.ok(htmlBase, "Pass --html-base PATH");
if (profileDir) mkdirSync(profileDir, { recursive: true });

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {
    median: Math.round(median * 100) / 100,
    min: Math.round(sorted[0] * 100) / 100,
    max: Math.round(sorted.at(-1) * 100) / 100,
    n: sorted.length,
  };
}

async function startLocalDaemon(distDir) {
  const [{ startDaemon }, { FakeProvider }, { openKeychain }] = await Promise.all([
    import(pathToFileURL(join(distDir, "daemon.js")).href),
    import(pathToFileURL(join(distDir, "fake.js")).href),
    import(pathToFileURL(join(distDir, "keychain.js")).href),
  ]);
  const home = mkdtempSync(join(tmpdir(), "skydocked-send-bench-"));
  const daemon = await startDaemon(home, {
    provider: new FakeProvider(),
    openVault: () => openKeychain({ home, backend: "encrypted-file" }),
  });
  return {
    daemon,
    home,
    async cleanup() {
      await daemon.stop().catch(() => {});
      rmSync(home, { recursive: true, force: true });
    },
  };
}

async function apiJson(daemon, method, path, body) {
  const res = await fetch(`${daemon.url}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${daemon.token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  assert.ok(res.ok, `${method} ${path} failed (${res.status}): ${text}`);
  return JSON.parse(text);
}

class SseReader {
  constructor(url, token) {
    this.url = url;
    this.token = token;
    this.controller = new AbortController();
    this.listeners = new Set();
    this.ready = this.#start();
  }
  async #start() {
    const res = await fetch(this.url, {
      headers: { Authorization: `Bearer ${this.token}`, Accept: "text/event-stream" },
      signal: this.controller.signal,
    });
    assert.equal(res.status, 200, `SSE failed: ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buffer.indexOf("\n\n")) !== -1) {
            const block = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            const dataLines = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim());
            if (!dataLines.length) continue;
            const parsed = JSON.parse(dataLines.join("\n"));
            const now = performance.now();
            for (const fn of this.listeners) fn(parsed, now);
          }
        }
      } catch (err) {
        if (err?.name !== "AbortError") throw err;
      }
    })();
  }
  onEvent(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  close() {
    this.controller.abort();
  }
}

async function seedHistory(daemon, sessionId, count) {
  if (count <= 0) return 0;
  const sse = new SseReader(`${daemon.url}/v1/sessions/${sessionId}/stream`, daemon.token);
  await sse.ready;
  let lastSeq = 0;
  try {
    for (let i = 0; i < count; i++) {
      const turnId = `seed-${i}`;
      const done = new Promise((resolve) => {
        const off = sse.onEvent((ev) => {
          if (ev.seq) lastSeq = Math.max(lastSeq, ev.seq);
          if (ev.kind === "turn_ended" && ev.turnId === turnId) {
            off();
            resolve();
          }
        });
      });
      await apiJson(daemon, "POST", `/v1/sessions/${sessionId}/messages`, {
        text: `Seed prompt ${i}`,
        turnId,
      });
      await done;
    }
  } finally {
    sse.close();
  }
  return lastSeq;
}

async function benchDaemon(label, distDir, historyCount, roundsCount, profileFile) {
  const { daemon, cleanup } = await startLocalDaemon(distDir);
  try {
    const created = await apiJson(daemon, "POST", "/v1/sessions", { title: "Bench" });
    const sessionId = created.id;
    const lastSeq = await seedHistory(daemon, sessionId, historyCount);
    const sse = new SseReader(`${daemon.url}/v1/sessions/${sessionId}/stream?after=${lastSeq}`, daemon.token);
    await sse.ready;

    const warmDone = new Promise((resolve) => {
      const off = sse.onEvent((ev) => {
        if (ev.kind === "turn_ended" && ev.turnId === "warmup") { off(); resolve(); }
      });
    });
    await apiJson(daemon, "POST", `/v1/sessions/${sessionId}/messages`, { text: "warmup", turnId: "warmup" });
    await warmDone;

    let inspector = null;
    if (profileFile) {
      inspector = new InspectorSession();
      inspector.connect();
      await inspector.post("Profiler.enable");
      await inspector.post("Profiler.setSamplingInterval", { interval: 100 });
      await inspector.post("Profiler.start");
    }

    const samples = [];
    const totalTurns = profileFile ? Math.max(roundsCount, 25) : roundsCount;
    for (let i = 0; i < totalTurns; i++) {
      const turnId = `bench-${label}-${historyCount}-${i}`;
      let turnStartedMs = null;
      let firstAssistantMs = null;
      let turnEndedMs = null;
      let assistantText = null;
      let start;
      const done = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${turnId}`)), 10_000);
        const off = sse.onEvent((ev, at) => {
          if (ev.turnId !== turnId) return;
          if (ev.kind === "turn_started" && turnStartedMs === null) turnStartedMs = at - start;
          if (ev.kind === "assistant_message" && firstAssistantMs === null) {
            firstAssistantMs = at - start;
            assistantText = ev.content?.find((b) => b.type === "text")?.text ?? "";
          }
          if (ev.kind === "turn_ended") {
            turnEndedMs = at - start;
            clearTimeout(timer);
            off();
            resolve();
          }
        });
      });
      start = performance.now();
      await apiJson(daemon, "POST", `/v1/sessions/${sessionId}/messages`, {
        text: `Ping turn ${i}`,
        turnId,
      });
      const postMs = performance.now() - start;
      await done;
      assert.equal(assistantText, "ok", "FakeProvider did not return expected 'ok' reply");
      samples.push({
        postMs: Math.round(postMs * 100) / 100,
        turnStartedMs: Math.round(turnStartedMs * 100) / 100,
        firstAssistantMs: Math.round(firstAssistantMs * 100) / 100,
        turnEndedMs: Math.round(turnEndedMs * 100) / 100,
      });
    }

    if (inspector && profileFile) {
      const { profile } = await inspector.post("Profiler.stop");
      inspector.disconnect();
      writeFileSync(profileFile, JSON.stringify(profile));
      const byFile = new Map();
      const byFn = new Map();
      const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
      const deltas = profile.timeDeltas ?? [];
      for (let i = 0; i < (profile.samples?.length ?? 0); i++) {
        const node = nodes.get(profile.samples[i]);
        const dt = (deltas[i] ?? 0) / 1000;
        const url = node?.callFrame?.url || "(native)";
        const shortUrl = url.includes("/dist/") ? url.slice(url.indexOf("/dist/") + 6) : url.split("/").at(-1) || "(native)";
        const fn = `${node?.callFrame?.functionName || "(anon)"} @ ${shortUrl}:${node?.callFrame?.lineNumber ?? 0}`;
        byFile.set(shortUrl, (byFile.get(shortUrl) ?? 0) + dt);
        byFn.set(fn, (byFn.get(fn) ?? 0) + dt);
      }
      const topFiles = [...byFile.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => [k, Math.round(v * 100) / 100]);
      const topFns = [...byFn.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => [k, Math.round(v * 100) / 100]);
      console.error(`CPU profile (${label}, history=${historyCount}): topFiles=`, JSON.stringify(topFiles));
      console.error(`CPU profile (${label}, history=${historyCount}): topFns=`, JSON.stringify(topFns));
    }

    sse.close();
    return samples;
  } finally {
    await cleanup();
  }
}

async function benchUiSend(browser, htmlFile, distDir, historyCount, rate, roundsCount) {
  const { daemon, cleanup } = await startLocalDaemon(distDir);
  const created = await apiJson(daemon, "POST", "/v1/sessions", { title: "BenchUI" });
  const sessionId = created.id;
  await seedHistory(daemon, sessionId, historyCount);

  const { readFileSync } = await import("node:fs");
  const html = readFileSync(htmlFile);
  const server = createServer((req, res) => {
    if (req.url === "/app") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
      return;
    }
    if (req.url?.startsWith("/daemon/")) {
      const targetPath = req.url.slice("/daemon".length);
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", async () => {
        try {
          const upstream = await fetch(`${daemon.url}${targetPath}`, {
            method: req.method,
            headers: {
              Authorization: `Bearer ${daemon.token}`,
              ...(req.headers["content-type"] ? { "Content-Type": req.headers["content-type"] } : {}),
              ...(req.headers["accept"] ? { Accept: req.headers["accept"] } : {}),
            },
            ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
          });
          res.writeHead(upstream.status, {
            "Content-Type": upstream.headers.get("content-type") ?? "application/json",
            "Cache-Control": "no-store",
          });
          if (!upstream.body) { res.end(); return; }
          const reader = upstream.body.getReader();
          const pump = async () => {
            while (true) {
              const { value, done } = await reader.read();
              if (done) { res.end(); break; }
              res.write(value);
            }
          };
          req.on("close", () => reader.cancel().catch(() => {}));
          await pump();
        } catch (err) {
          if (!res.headersSent) res.writeHead(502).end(String(err));
        }
      });
      return;
    }
    res.writeHead(204).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  const errors = [];
  await context.addInitScript(({ sessionId }) => {
    let cbId = 0;
    const callbacks = new Map();
    const followers = new Map();
    const docs = { onboarding_completed: JSON.stringify({ version: 1, value: true }) };
    window.isTauri = true;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback(fn) { callbacks.set(++cbId, fn); return cbId; },
      unregisterCallback(id) { callbacks.delete(id); },
      convertFileSrc(path) { return path; },
      async invoke(command, args) {
        if (command === "home_status") return { kind: "local" };
        if (command === "load_documents") return { ...docs };
        if (command === "save_document") { docs[args.key] = args.text; return null; }
        if (command === "remove_document") { delete docs[args.key]; return null; }
        if (command === "desktop_status") return { agentd: { state: "connected", url: location.origin }, shortcut: { state: "off" }, trayShown: false, notifications: null, hyprland: null, openAtLogin: null };
        if (command === "plugin:event|listen") return ++cbId;
        if (command.includes("provider")) return { configured: { provider: "fake", model: null, effort: null }, api: [], cli: [] };
        if (["workspace_files", "list_files", "list_bots", "peer_roster", "list_roster", "list_dictionary"].includes(command)) return [];
        if (command === "library_files" || command === "list_library_files") return { files: [], folders: [] };
        if (command === "follow_routines") {
          callbacks.get(args.updates.id)({ index: 0, message: { routines: [], runs: [] } });
          return null;
        }
        if (command === "follow") {
          const cb = callbacks.get(args.updates.id);
          let idx = 0;
          const emit = (message) => cb({ index: idx++, message });
          followers.set(args.botId, emit);
          if (args.botId === "chief-of-staff") {
            const evRes = await fetch(`/daemon/v1/sessions/${sessionId}/events?after=0`);
            const { events } = await evRes.json();
            const lastSeq = events.at(-1)?.seq ?? 0;
            emit({ kind: "opening", lastSeq });
            if (events.length) emit({ kind: "events", events });
            (async () => {
              const streamRes = await fetch(`/daemon/v1/sessions/${sessionId}/stream?after=${lastSeq}`, {
                headers: { Accept: "text/event-stream" },
              });
              const reader = streamRes.body.getReader();
              const dec = new TextDecoder();
              let buf = "";
              while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                buf += dec.decode(value, { stream: true });
                let pos;
                while ((pos = buf.indexOf("\n\n")) !== -1) {
                  const block = buf.slice(0, pos);
                  buf = buf.slice(pos + 2);
                  const lines = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim());
                  if (!lines.length) continue;
                  const ev = JSON.parse(lines.join("\n"));
                  emit({ kind: "events", events: [ev] });
                }
              }
            })();
          } else {
            emit({ kind: "opening", lastSeq: 0 });
          }
          return null;
        }
        if (command === "send_message") {
          const res = await fetch(`/daemon/v1/sessions/${sessionId}/messages`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: args.text, turnId: args.turnId }),
          });
          if (!res.ok) throw new Error(`send_message failed: ${res.status}`);
          return null;
        }
        return null;
      },
    };
  }, { sessionId });

  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error" || m.text().includes("ResizeObserver loop")) errors.push(`console: ${m.text()}`);
  });

  try {
    await page.goto(`${origin}/app`);
    await page.locator("#composer-input").waitFor();
    if (historyCount > 0) {
      await page.waitForFunction(
        (n) => document.querySelectorAll("#messages article.from-bot").length >= n,
        historyCount,
      );
    }
    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");
    if (rate > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate });
    const getTaskMs = async () => {
      const { metrics } = await cdp.send("Performance.getMetrics");
      return (metrics.find((m) => m.name === "TaskDuration")?.value ?? 0) * 1000;
    };

    const samples = [];
    for (let i = 0; i < roundsCount; i++) {
      const promptText = `Bench UI send ${i} ${Date.now()}`;
      const beforeBots = await page.locator("#messages article.from-bot").count();
      const input = page.locator("#composer-input");
      await input.fill(promptText);
      const t0Task = await getTaskMs();
      await page.evaluate(({ promptText, beforeBots }) => {
        window.__benchSend = null;
        const input = document.getElementById("composer-input");
        const onKey = (e) => {
          if (e.key !== "Enter") return;
          const start = performance.now();
          let userPaintMs = null;
          input.removeEventListener("keydown", onKey, true);
          const check = () => {
            if (userPaintMs === null) {
              const user = [...document.querySelectorAll("#messages article.from-user")].at(-1);
              if (user && user.textContent?.includes(promptText) && user.getBoundingClientRect().height > 0) {
                userPaintMs = performance.now() - start;
              }
            }
            const bots = document.querySelectorAll("#messages article.from-bot");
            if (bots.length > beforeBots) {
              const lastBot = bots[bots.length - 1];
              const bubble = lastBot.querySelector(".bubble");
              if (bubble && bubble.textContent?.trim() === "ok" && bubble.getBoundingClientRect().height > 0) {
                requestAnimationFrame(() => requestAnimationFrame(() => {
                  window.__benchSend = {
                    userPaintMs: Math.round((userPaintMs ?? performance.now() - start) * 10) / 10,
                    firstStreamPaintMs: Math.round((performance.now() - start) * 10) / 10,
                  };
                }));
                return;
              }
            }
            if (performance.now() - start < 15_000) requestAnimationFrame(check);
            else window.__benchSend = { error: "Timed out waiting for bot reply paint" };
          };
          requestAnimationFrame(check);
        };
        input.addEventListener("keydown", onKey, true);
      }, { promptText, beforeBots });

      await page.keyboard.press("Enter");
      const res = await page.waitForFunction(() => window.__benchSend, null, { timeout: 15_000 }).then((h) => h.jsonValue());
      if (res.error) throw new Error(res.error);
      const t1Task = await getTaskMs();
      samples.push({ ...res, taskMs: Math.round((t1Task - t0Task) * 10) / 10 });
    }
    assert.deepEqual(errors, [], `UI errors: ${errors.join("; ")}`);
    return samples;
  } finally {
    await context.close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await cleanup();
  }
}

const daemonSides = distCand ? [["baseline", distBase], ["candidate", distCand]] : [["baseline", distBase]];
const uiSides = htmlCand ? [["baseline", htmlBase, distBase], ["candidate", htmlCand, distCand ?? distBase]] : [["baseline", htmlBase, distBase]];

for (const historyCount of historySizes) {
  for (const [label, distDir] of daemonSides) {
    const prof = profileDir ? join(profileDir, `daemon-${label}-h${historyCount}.cpuprofile`) : null;
    const samples = await benchDaemon(label, distDir, historyCount, rounds, prof);
    console.log(JSON.stringify({
      kind: "daemon",
      side: label,
      history: historyCount,
      errors: 0,
      postMs: stats(samples.map((s) => s.postMs)),
      turnStartedMs: stats(samples.map((s) => s.turnStartedMs)),
      firstAssistantMs: stats(samples.map((s) => s.firstAssistantMs)),
      turnEndedMs: stats(samples.map((s) => s.turnEndedMs)),
    }));
  }
}

const browser = await chromium.launch({ args: ["--disable-background-networking"] });
try {
  for (const historyCount of historySizes) {
    for (const rate of uiRates) {
      const collected = new Map(uiSides.map(([label]) => [label, []]));
      for (let round = 0; round < rounds; round++) {
        const order = uiSides.length === 2 && round % 2 === 1 ? [uiSides[1], uiSides[0]] : uiSides;
        for (const [label, htmlFile, distDir] of order) {
          const [sample] = await benchUiSend(browser, htmlFile, distDir, historyCount, rate, 1);
          collected.get(label).push(sample);
        }
      }
      for (const [label, samples] of collected) {
        console.log(JSON.stringify({
          kind: "ui-send",
          side: label,
          history: historyCount,
          rate,
          errors: 0,
          userPaintMs: stats(samples.map((s) => s.userPaintMs)),
          firstStreamPaintMs: stats(samples.map((s) => s.firstStreamPaintMs)),
          taskMs: stats(samples.map((s) => s.taskMs)),
        }));
      }
    }
  }
} finally {
  await browser.close();
}
