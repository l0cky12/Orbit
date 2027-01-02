import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export function findChromium() {
  if (process.env.SKYDOCKED_CHROMIUM) return process.env.SKYDOCKED_CHROMIUM;
  const cache = join(homedir(), ".cache/ms-playwright");
  const builds = existsSync(cache) ? readdirSync(cache).filter((d) => d.startsWith("chromium_headless_shell-")).sort() : [];
  if (!builds.length) throw new Error("No headless Chromium found. Set SKYDOCKED_CHROMIUM to a chrome-headless-shell binary.");
  return join(cache, builds.at(-1), "chrome-headless-shell-linux64/chrome-headless-shell");
}

const animationsDone = (selector) => `(async () => {
  const running = [];
  for (let el = document.querySelector(${JSON.stringify(selector)}); el; el = el.parentElement)
    running.push(...el.getAnimations().filter((a) => a.playState === "running" && a.effect.getComputedTiming().endTime < Infinity));
  await Promise.allSettled(running.map((a) => a.finished));
})()`;

// Over the session bus, Chromium moves itself out of the CPU group of its caller and competes with the desktop.
const OFF_THE_BUS = { ...process.env, DBUS_SESSION_BUS_ADDRESS: "disabled:" };

export async function launch() {
  const profile = mkdtempSync(join(tmpdir(), "skydocked-chromium-"));
  const sandbox = process.platform === "win32" || process.env.SKYDOCKED_CHROME_SANDBOX === "1";
  const child = spawn(findChromium(), ["--headless", ...(sandbox ? [] : ["--no-sandbox"]), "--hide-scrollbars", "--font-render-hinting=none", "--remote-debugging-pipe", "--host-resolver-rules=MAP skydocked.test 127.0.0.1", `--user-data-dir=${profile}`], {
    stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
    env: OFF_THE_BUS,
  });
  return connect(child, () => rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
}

export function connect(child, cleanup) {
  const waiting = new Map();
  const listeners = new Set();
  let serial = 0;
  let buffer = "";
  const gone = new Promise((resolve) => child.once("close", resolve));
  let closed;
  function disconnect(error) {
    if (closed) return;
    closed = error;
    for (const { reject } of waiting.values()) reject(error);
    waiting.clear();
    for (const listener of listeners) listener(null, error);
  }
  child.once("close", () => disconnect(new Error("Chromium exited")));
  child.once("error", disconnect);
  for (const pipe of [child.stdio[3], child.stdio[4]]) pipe.on("error", disconnect);
  for (const event of ["end", "close"]) child.stdio[4].once(event, () => disconnect(new Error("Chromium disconnected")));
  child.stdio[4].setEncoding("utf8");
  child.stdio[4].on("data", (chunk) => {
    buffer += chunk;
    const parts = buffer.split("\0");
    buffer = parts.pop();
    for (const part of parts) {
      const message = JSON.parse(part);
      if (!message.id) {
        for (const listener of listeners) listener(message);
        continue;
      }
      if (!waiting.has(message.id)) continue;
      const { resolve, reject } = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    }
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      if (closed) return reject(closed);
      const id = ++serial;
      waiting.set(id, { resolve, reject, sessionId });
      child.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });

  async function page({ width, height, scale = 1, mobile = false }) {
    const { browserContextId } = await send("Target.createBrowserContext");
    const dispose = () => send("Target.disposeBrowserContext", { browserContextId });
    const errors = [];
    const events = new Set();
    let targetId, sessionId, detached;
    const call = (method, params) => detached ? Promise.reject(detached) : send(method, params, sessionId);
    const resize = (w, h, s = scale) => call("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: s, mobile });

    function detach(error) {
      if (detached) return;
      detached = error;
      listeners.delete(listen);
      for (const event of events) event.reject(error);
      for (const [id, pending] of waiting) {
        if (!sessionId || pending.sessionId !== sessionId) continue;
        waiting.delete(id);
        pending.reject(error);
      }
    }
    function listen(message, error) {
      if (error) return detach(error);
      if ((message.method === "Target.detachedFromTarget" && message.params.sessionId === sessionId) ||
          (["Target.targetCrashed", "Target.targetDestroyed"].includes(message.method) && message.params.targetId === targetId)) {
        return detach(new Error(message.method));
      }
      if (message.sessionId !== sessionId) return;
      if (message.method === "Inspector.detached" || message.method === "Inspector.targetCrashed") return detach(new Error(message.method));
      if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
      if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") errors.push(message.params.args.map((a) => a.value ?? a.description).join(" "));
      for (const event of events) if (event.name === message.method) event.resolve(message.params);
    }
    const once = (name, ms = 15000) => new Promise((resolve, reject) => {
      if (detached) return reject(detached);
      const finish = (settle) => (value) => {
        clearTimeout(timer);
        events.delete(event);
        settle(value);
      };
      const event = { name, resolve: finish(resolve), reject: finish(reject) };
      const timer = setTimeout(() => event.reject(new Error(`Timed out waiting for ${name}`)), ms);
      events.add(event);
    });
    try {
      ({ targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId }));
      ({ sessionId } = await send("Target.attachToTarget", { targetId, flatten: true }));
      listeners.add(listen);
      await call("Page.enable");
      await call("Runtime.enable");
      await resize(width, height);
    } catch (error) {
      detach(error);
      await dispose().catch(() => {});
      throw error;
    }

    const evaluate = async (expression) => {
      const { result, exceptionDetails } = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
      return result.value;
    };
    return {
      errors, evaluate, resize, call, once,
      async open(url) {
        await Promise.all([
          once("Page.loadEventFired"),
          call("Page.navigate", { url }).then(({ errorText }) => {
            if (errorText) throw new Error(`Navigation failed: ${errorText}`);
          }),
        ]);
        await evaluate("document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))");
      },
      settle: () => evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))"),
      wait: (ms) => new Promise((r) => setTimeout(r, ms)),
      async frameText(selector) {
        const { root } = await call("DOM.getDocument", { depth: 0 });
        const { nodeId } = await call("DOM.querySelector", { nodeId: root.nodeId, selector });
        if (!nodeId) return "";
        const { node } = await call("DOM.describeNode", { nodeId });
        if (!node.frameId) return "";
        // Chrome gives an out-of-process iframe its own target. The headless shell
        // can instead include the frame in the parent document's snapshot.
        const { targetInfos } = await call("Target.getTargets", { filter: [{ type: "iframe" }] });
        const target = targetInfos.find((item) => item.targetId === node.frameId);
        const frame = target ? await send("Target.attachToTarget", { targetId: target.targetId, flatten: true }) : null;
        try {
          const { documents, strings } = await send("DOMSnapshot.captureSnapshot", { computedStyles: [] }, frame?.sessionId ?? sessionId);
          const doc = documents.find((item) => strings[item.frameId] === node.frameId);
          return doc?.layout.text.map((index) => strings[index]).join(" ") ?? "";
        } finally {
          if (frame) await send("Target.detachFromTarget", { sessionId: frame.sessionId });
        }
      },
      async screenshot() {
        const { data } = await call("Page.captureScreenshot", { format: "png" });
        return Buffer.from(data, "base64");
      },
      async mouse(type, x, y, button = "none") {
        await call("Input.dispatchMouseEvent", { type, x, y, button, clickCount: type === "mouseMoved" ? 0 : 1 });
      },
      async click(selector, button = "left") {
        await evaluate(animationsDone(selector));
        const point = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: "nearest" }); const b = el.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`);
        if (!point) throw new Error(`Nothing matches ${selector}`);
        await this.mouse("mouseMoved", ...point);
        await this.mouse("mousePressed", ...point, button);
        await this.mouse("mouseReleased", ...point, button);
        await this.settle();
      },
      type: (text) => call("Input.insertText", { text }),
      async key(key, { ctrl, alt, shift, navigates } = {}) {
        const modifiers = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (shift ? 8 : 0);
        const text = key === "Enter" ? "\r" : undefined;
        const code = key.length === 1 ? key.toUpperCase().charCodeAt(0) : { Backspace: 8, Enter: 13, Escape: 27, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Tab: 9 }[key];
        const press = async () => {
          await call("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key, modifiers, text, windowsVirtualKeyCode: code });
          await call("Input.dispatchKeyEvent", { type: "keyUp", key, modifiers, windowsVirtualKeyCode: code });
        };
        if (navigates) await Promise.all([once("Page.loadEventFired", 5000), press()]);
        else {
          await press();
          await this.settle();
        }
      },
      close() {
        detach(new Error("Page closed"));
        return dispose();
      },
    };
  }

  return {
    page,
    async close() {
      /* Chromium may exit before it answers, so the exit itself is what ends the wait. */
      send("Browser.close").catch(() => child.kill());
      await gone;
      cleanup();
    },
  };
}
