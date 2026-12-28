import { availableParallelism } from "node:os";
import { launch } from "./browser.mjs";

function helpers(tab, url) {
  const until = async (expression, ms = 2500) => {
    const end = Date.now() + ms;
    while (!(await tab.evaluate(`Boolean(${expression})`))) {
      if (Date.now() > end) throw new Error(`Never true: ${expression.slice(0, 200)}`);
      await tab.wait(25);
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
    async pick(label) {
      await until(`[...document.querySelectorAll(".menu [role^=menuitem]")].some((el) => el.innerText.trim().startsWith(${JSON.stringify(label)}))`);
      await t.mark(`[...document.querySelectorAll(".menu [role^=menuitem]")].find((el) => el.innerText.trim().startsWith(${JSON.stringify(label)}))`);
    },
    async select(label, value) {
      await t.mark(`[...document.querySelectorAll(".setting-row")].find((el) => el.innerText.trim().startsWith(${JSON.stringify(label)}))?.querySelector("button, .select")`);
      await t.pick(value);
    },
    async select_bot(id) {
      await tab.click(`#sidebar [data-bot="${id}"]`);
      await until(`Orbit.state.selected === "${id}"`);
    },
    async send(text) {
      await tab.click("#composer-input");
      await tab.type(text);
      await tab.key("Enter");
    },
  });
  return t;
}

export function suite(page) {
  const cases = [];
  const check = (name, run, { width = 1536, height = 912, query = "theme=dark&demo" } = {}) => cases.push({ name, run, width, height, query });
  async function run(wanted) {
    const matches = cases.filter(({ name }) => !wanted.length || wanted.some((w) => name.includes(w)));
    if (!matches.length) throw new Error(`No check matches: ${wanted.join(", ")}`);
    const shard = process.env.ORBIT_VISUAL_SHARD ?? "1/1";
    const [index, count] = shard.split("/").map(Number);
    if (!/^[1-9]\d*\/[1-9]\d*$/.test(shard) || index > count || count > matches.length) {
      throw new Error(`Invalid ORBIT_VISUAL_SHARD: ${shard}. Expected index/count with 1 <= index <= count <= ${matches.length}`);
    }
    const queue = matches.filter((_, i) => i % count === index - 1);
    const total = queue.length;
    const failures = [];
    async function worker() {
      const browser = await launch();
      for (let next = queue.shift(); next; next = queue.shift()) {
        const tab = await browser.page(next);
        const url = `${page}?${next.query}`;
        try {
          await tab.open(url);
          await next.run(helpers(tab, url));
          if (tab.errors.length) throw new Error(`Page error: ${tab.errors.join("; ")}`);
        } catch (error) {
          failures.push(`${next.name}\n    ${error.message.slice(0, 400)}`);
        }
        await tab.close();
      }
      await browser.close();
    }
    const browserCount = Math.min(process.platform === "win32" ? 2 : 8, availableParallelism());
    await Promise.all(Array.from({ length: browserCount }, worker));
    for (const failure of failures) console.log(`FAIL ${failure}`);
    console.log(`${total - failures.length} of ${total} checks passed`);
    if (failures.length) process.exitCode = 1;
  }
  return { check, run };
}
