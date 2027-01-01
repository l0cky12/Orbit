import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { connect } from "./browser.mjs";
import { runCase, takeSlot } from "./checks.mjs";

function protocol(respond) {
  const child = new EventEmitter();
  const input = new PassThrough();
  const output = new PassThrough();
  child.stdio = [null, null, null, input, output];
  child.kill = () => child.emit("close");
  const emit = (message) => output.write(JSON.stringify(message) + "\0");
  input.on("data", (data) => {
    const { id, method } = JSON.parse(data.toString().slice(0, -1));
    const reply = respond(method, child, emit);
    if (method === "Browser.close") child.emit("close");
    else emit({ id, result: { browserContextId: "context", targetId: "target", sessionId: "session" }, ...reply });
  });
  return { browser: connect(child, () => {}), emit };
}

test("exit after navigation acknowledgement rejects the case and future calls", { timeout: 1000 }, async () => {
  const { browser } = protocol((method, child) => {
    if (method === "Page.navigate") setImmediate(() => child.emit("close"));
  });
  await assert.rejects(runCase(browser, {}, "test"), /Chromium exited/);
  await assert.rejects(browser.page({}), /Chromium exited/);
  await browser.close();
});

test("navigation errors survive a second error during disposal", async () => {
  const { browser } = protocol((method) => {
    if (method === "Page.navigate") return { result: { errorText: "no route" } };
    if (method === "Target.disposeBrowserContext") return { error: { message: "cleanup failed" } };
  });
  await assert.rejects(runCase(browser, {}, "test"), /Navigation failed: no route/);
  await browser.close();
});

test("detached and disposed pages reject event waits and stop receiving events", async () => {
  let fail = true;
  const { browser, emit } = protocol((method) => {
    if (fail && method === "Runtime.enable") return { error: { message: "init failed" } };
  });
  await assert.rejects(browser.page({}), /init failed/);
  fail = false;
  const closed = [];
  for (let i = 0; i < 10; i++) {
    const tab = await browser.page({});
    const waiting = assert.rejects(tab.once("event"), /Page closed/);
    await tab.close();
    await waiting;
    closed.push(tab);
  }
  const live = await browser.page({});
  emit({ method: "Runtime.exceptionThrown", sessionId: "session", params: { exceptionDetails: { text: "live" } } });
  assert.deepEqual(live.errors, ["live"]);
  for (const tab of closed) assert.deepEqual(tab.errors, []);
  await assert.rejects(live.once("Page.loadEventFired", 5), /Timed out/);
  const loading = live.open("test");
  emit({ method: "Target.detachedFromTarget", params: { sessionId: "session" } });
  await assert.rejects(loading, /detachedFromTarget/);
  await live.close();
  await browser.close();
});

test("polling awaits stored values, propagates errors and bounds pending reads", async () => {
  const files = ["fn main", "report.pdf"];
  const tab = {
    errors: [], open() {}, close() {}, wait: delay,
    evaluate: (code) => runInNewContext(code, { files }),
  };
  const browser = { page: () => tab };
  const poll = (expression, ms = 40) => runCase(browser, { run: (t) => t.until(expression, ms) }, "test");
  const removed = 'Promise.resolve(files).then(saved => saved.length === 1 && saved[0].startsWith("fn main"))';
  const reset = "Promise.resolve(files).then(saved => saved.length === 0)";
  for (const expression of [removed, reset]) {
    await assert.rejects(poll(expression), /Never true/);
    setTimeout(() => files.pop(), 10);
    await poll(expression, 500);
  }
  await assert.rejects(poll("Promise.reject(Error('read failed'))"), /read failed/);
  await assert.rejects(poll("new Promise(() => {})"), /Never true/);
});

test("check runs share browser slots, and a killed run gives its slot back", { skip: process.platform !== "linux", timeout: 20_000 }, async () => {
  const pool = `skydocked-visual-test-${process.pid}`;
  const other = spawn(process.execPath, ["--input-type=module", "-e", `
    import { takeSlot } from ${JSON.stringify(new URL("./checks.mjs", import.meta.url).href)};
    await takeSlot(${JSON.stringify(pool)}, 2);
    console.log("taken");
  `], { stdio: ["ignore", "pipe", "inherit"] });
  await once(other.stdout, "data");
  const release = await takeSlot(pool, 2);
  assert.ok(release);
  assert.equal(await takeSlot(pool, 2), null);
  other.kill("SIGKILL");
  await once(other, "close");
  const freed = await takeSlot(pool, 2);
  assert.ok(freed);
  await release();
  const again = await takeSlot(pool, 2);
  assert.ok(again);
  await Promise.all([freed(), again()]);
});
