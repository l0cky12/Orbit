import { createServer } from "node:net";
import { availableParallelism, userInfo } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { launch } from "./browser.mjs";

/** How many browsers all check runs on this computer share, on top of the first browser of each run. */
const SHARED_BROWSERS = 8;

/**
 * Takes one of the shared browser slots and returns its release, or null when every slot is taken.
 * A slot is an abstract socket, which only Linux has. The kernel frees it when its process dies.
 */
export async function takeSlot(pool = `skydocked-visual-${userInfo().uid}`, size = SHARED_BROWSERS) {
  if (process.platform !== "linux") return async () => {};
  for (let slot = 0; slot < size; slot++) {
    const server = createServer();
    const taken = await new Promise((resolve, reject) => {
      server.once("error", (error) => error.code === "EADDRINUSE" ? resolve(false) : reject(error));
      server.listen(`\0${pool}-${slot}`, () => resolve(true));
    });
    if (taken) return () => new Promise((resolve) => server.close(resolve));
  }
  return null;
}

function helpers(tab, url) {
  const until = async (expression, ms = 2500) => {
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Never true: ${expression.slice(0, 200)}`)), ms);
    });
    try {
      const test = `(async () => Boolean(await (${expression})))()`;
      while (!await Promise.race([tab.evaluate(test), deadline])) {
        await Promise.race([tab.wait(25), deadline]);
      }
    } finally {
      clearTimeout(timer);
    }
  };
  const t = Object.assign(Object.create(tab), {
    url, until,
    async mark(find) {
      if (!(await tab.evaluate(`(() => { document.querySelectorAll("[data-probe]").forEach((el) => delete el.dataset.probe); const el = ${find}; if (el) el.dataset.probe = ""; return Boolean(el); })()`))) throw new Error(`Nothing to click: ${find}`);
      await tab.click("[data-probe]");
    },
    act: (name) => t.mark(`[...document.querySelectorAll('[data-action="${name}"]:not(:disabled)')].find((el) => el.checkVisibility())`),
    see: (selector, text) => until(`[...document.querySelectorAll(${JSON.stringify(selector)})].some((el) => el.checkVisibility() && el.innerText.includes(${JSON.stringify(text)}))`),
    gone: (selector) => until(`![...document.querySelectorAll(${JSON.stringify(selector)})].some((el) => el.checkVisibility() && !el.matches(".is-closing"))`),
    /** Opens the page or the group of the details pane that holds the control. */
    async reveal(selector) {
      const routines = '#tab-panel [data-tab="routines"]';
      if (!(await tab.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`))) {
        if (await tab.evaluate('Boolean(document.querySelector("#details-back"))')) await t.click("#details-back");
        if (!(await tab.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)) && await tab.evaluate(`Boolean(document.querySelector(${JSON.stringify(routines)}))`)) await t.click(routines);
      }
      const closed = `document.querySelector(${JSON.stringify(selector)})?.closest("details:not([open])")`;
      if (await tab.evaluate(`Boolean(${closed})`)) await t.mark(`${closed}.querySelector("summary")`);
    },
    async pick(label) {
      await until(`[...document.querySelectorAll(".menu [role^=menuitem]")].some((el) => el.innerText.trim().startsWith(${JSON.stringify(label)}))`);
      await t.mark(`[...document.querySelectorAll(".menu [role^=menuitem]")].find((el) => el.innerText.trim().startsWith(${JSON.stringify(label)}))`);
    },
    async open_apps() {
      await t.act("account-menu");
      await t.pick("Apps");
    },
    async select(label, value) {
      await t.mark(`[...document.querySelectorAll(".setting-row")].find((el) => el.innerText.trim().startsWith(${JSON.stringify(label)}))?.querySelector("button, .select")`);
      await t.pick(value);
    },
    async select_bot(id) {
      await tab.click(`#sidebar [data-bot="${id}"]`);
      await until(`Skydocked.state.selected === "${id}"`);
    },
    async send(text) {
      await tab.click("#composer-input");
      await tab.type(text);
      await tab.key("Enter");
    },
  });
  return t;
}

export async function runCase(browser, next, url) {
  const tab = await browser.page(next);
  let failure;
  try {
    await tab.open(url);
    await next.run(helpers(tab, url));
    if (tab.errors.length) throw new Error(`Page error: ${tab.errors.join("; ")}`);
  } catch (error) {
    failure = error;
  }
  try {
    await tab.close();
  } catch (error) {
    failure ??= error;
  }
  if (failure) throw failure;
}

export function suite(page) {
  const cases = [];
  const check = (name, run, { width = 1536, height = 912, query = "theme=dark&demo" } = {}) => cases.push({ name, run, width, height, query });
  async function run(wanted) {
    const matches = cases.filter(({ name }) => !wanted.length || wanted.some((w) => name.includes(w)));
    if (!matches.length) throw new Error(`No check matches: ${wanted.join(", ")}`);
    const shard = process.env.SKYDOCKED_VISUAL_SHARD ?? "1/1";
    const [index, count] = shard.split("/").map(Number);
    if (!/^[1-9]\d*\/[1-9]\d*$/.test(shard) || index > count || count > matches.length) {
      throw new Error(`Invalid SKYDOCKED_VISUAL_SHARD: ${shard}. Expected index/count with 1 <= index <= count <= ${matches.length}`);
    }
    const queue = matches.filter((_, i) => i % count === index - 1);
    const total = queue.length;
    const failures = [];
    async function drain() {
      const browser = await launch();
      try {
        for (let next = queue.shift(); next; next = queue.shift()) {
          try {
            await runCase(browser, next, `${page}?${next.query}`);
          } catch (error) {
            failures.push(`${next.name}\n    ${error.message.slice(0, 400)}`);
          }
        }
      } finally {
        await browser.close();
      }
    }
    // The first browser needs no slot, so a run always makes progress while other runs hold them all.
    async function worker(_, index) {
      if (index === 0) return drain();
      let release = await takeSlot();
      while (!release && queue.length) {
        await delay(250);
        release = await takeSlot();
      }
      try {
        if (queue.length) await drain();
      } finally {
        await release?.();
      }
    }
    const browserCount = Math.min(total, process.platform === "win32" ? 2 : 8, availableParallelism());
    const workers = await Promise.allSettled(Array.from({ length: browserCount }, worker));
    for (const failure of failures) console.log(`FAIL ${failure}`);
    const crashed = workers.find((result) => result.status === "rejected");
    if (crashed) throw crashed.reason;
    console.log(`${total - failures.length} of ${total} checks passed`);
    if (failures.length) process.exitCode = 1;
  }
  return { check, run };
}
