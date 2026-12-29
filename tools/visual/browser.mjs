import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export function findChromium() {
  if (process.env.ORBIT_CHROMIUM) return process.env.ORBIT_CHROMIUM;
  const cache = join(homedir(), ".cache/ms-playwright");
  const builds = existsSync(cache) ? readdirSync(cache).filter((d) => d.startsWith("chromium_headless_shell-")).sort() : [];
  if (!builds.length) throw new Error("No headless Chromium found. Set ORBIT_CHROMIUM to a chrome-headless-shell binary.");
  return join(cache, builds.at(-1), "chrome-headless-shell-linux64/chrome-headless-shell");
}

const animationsDone = (selector) => `(async () => {
  const running = [];
  for (let el = document.querySelector(${JSON.stringify(selector)}); el; el = el.parentElement)
    running.push(...el.getAnimations().filter((a) => a.playState === "running" && a.effect.getComputedTiming().endTime < Infinity));
  await Promise.allSettled(running.map((a) => a.finished));
})()`;

export async function launch() {
  const profile = mkdtempSync(join(tmpdir(), "orbit-chromium-"));
  const child = spawn(findChromium(), ["--headless", ...(process.platform === "win32" ? [] : ["--no-sandbox"]), "--hide-scrollbars", "--font-render-hinting=none", "--remote-debugging-pipe", "--host-resolver-rules=MAP orbit.test 127.0.0.1", `--user-data-dir=${profile}`], {
    stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
  });
  const waiting = new Map();
  const listeners = new Set();
  let serial = 0;
  let buffer = "";
  const gone = new Promise((resolve) => child.once("close", resolve));
  gone.then(() => {
    for (const { reject } of waiting.values()) reject(new Error("Chromium exited"));
    waiting.clear();
  });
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
      const { resolve, reject } = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    }
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++serial;
      waiting.set(id, { resolve, reject });
      child.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });

  async function page({ width, height, scale = 1, mobile = false }) {
    const { browserContextId } = await send("Target.createBrowserContext");
    const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const call = (method, params) => send(method, params, sessionId);
    const errors = [];
    const events = new Map();
    listeners.add((message) => {
      if (message.sessionId !== sessionId) return;
      if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
      if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") errors.push(message.params.args.map((a) => a.value ?? a.description).join(" "));
      events.get(message.method)?.(message.params);
      events.delete(message.method);
    });
    const once = (name) => new Promise((resolve) => events.set(name, resolve));
    await call("Page.enable");
    await call("Runtime.enable");
    const resize = (w, h, s = scale) => call("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: s, mobile });
    await resize(width, height);

    const evaluate = async (expression) => {
      const { result, exceptionDetails } = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
      return result.value;
    };
    return {
      errors, evaluate, resize, call, once,
      async open(url) {
        const loaded = once("Page.loadEventFired");
        await call("Page.navigate", { url });
        await loaded;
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
        const loaded = navigates && once("Page.loadEventFired");
        await call("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key, modifiers, text, windowsVirtualKeyCode: code });
        await call("Input.dispatchKeyEvent", { type: "keyUp", key, modifiers, windowsVirtualKeyCode: code });
        if (!loaded) return this.settle();
        const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error(`No navigation after ${key}`)), 5000).unref());
        await Promise.race([loaded, timeout]);
      },
      close: () => send("Target.disposeBrowserContext", { browserContextId }),
    };
  }

  return {
    page,
    async close() {
      /* Chromium may exit before it answers, so the exit itself is what ends the wait. */
      send("Browser.close").catch(() => child.kill());
      await gone;
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}
