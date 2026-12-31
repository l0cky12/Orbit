// Run once per pair against two production single-file builds. See sidebar-bench.md.
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const [baseline, candidate, count, throttle, iteration] = process.argv.slice(2);
const bots = Number(count);
const rate = Number(throttle);
const run = Number(iteration);
const builds = [["baseline", baseline], ["candidate", candidate]];
if (run % 2 === 0) builds.reverse();

const browser = await chromium.launch();
try {
  for (const [build, file] of builds) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const cdp = await page.context().newCDPSession(page);
    await page.goto(pathToFileURL(file).href + "?demo");
    await page.waitForSelector("#composer-input");
    await cdp.send("Performance.enable");
    await cdp.send("Emulation.setCPUThrottlingRate", { rate });
    await page.evaluate((count) => {
      const bot = Skydocked.current();
      Skydocked.data.bots = Array.from({ length: count }, (_, i) => ({
        ...bot, id: "bench" + i, name: "Helper " + i, pinned: i < 3, primary: i === 0,
        unread: false, hidden: false, resting: false, routines: [],
      }));
      Skydocked.data.conversations = {};
      Skydocked.set({ selected: "bench0" });
    }, bots);
    await page.waitForFunction((n) => document.querySelectorAll("#sidebar [data-bot]").length === n, bots);
    // Stagger sampling across blink/wander phases, equally for each build.
    await page.waitForTimeout(600 + (run - 1) * 450);
    const metrics = async () => Object.fromEntries(
      (await cdp.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]),
    );
    const start = await metrics();
    await page.waitForTimeout(bots === 500 ? 4000 : 2000);
    const idle = await metrics();
    const frames = await page.evaluate(async () => {
      const list = document.querySelector(".sidebar-scroll");
      const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(performance.now())));
      const times = [];
      let previous = await frame();
      for (let i = 1; i <= 30; i++) {
        list.scrollTop = i * 50;
        const now = await frame();
        times.push(now - previous);
        previous = now;
      }
      return times.sort((a, b) => a - b);
    });
    const end = await metrics();
    const ms = (seconds) => Math.round(seconds * 10000) / 10;
    console.log(JSON.stringify({
      version: browser.version(), bots, rate, run, build,
      idleMs: ms(idle.Timestamp - start.Timestamp), taskMs: ms(idle.TaskDuration - start.TaskDuration),
      scrollTaskMs: ms(end.TaskDuration - idle.TaskDuration),
      frameMedianMs: frames[14], frameP95Ms: frames[28],
    }));
    await page.close();
  }
} finally {
  await browser.close();
}
