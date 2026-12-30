const { pathToFileURL } = require("node:url");
const { appendFileSync } = require("node:fs");
const playwright = require("playwright-core");
const [before, after, output, rounds = 10] = process.argv.slice(2);

async function prepare() {
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  Orbit.set({ selected: "pip", tab: "activity", query: "", filter: "all", expandedGroups: {},
    prefs: { ...Orbit.state.prefs, density: "compact" } });
  Orbit.data.library = { pip: Array.from({length: 1000}, (_, i) => ({
    name: "page.html", type: "HTML", size: "124 KB", group: "Yesterday",
    filter: "files", tone: "orange", path: "downloads/press-" + i + "/page.html",
  })) };
  await frame();
  Orbit.set({ tab: "library" });
  await frame();
  const pane = document.querySelector("#details-scroll");
  pane.scrollTop = 0;
  await frame();
  await frame();
  if (document.querySelectorAll(".library-row").length - document.querySelectorAll("[data-waiting] .library-row").length !== 6) throw Error("Expected six files");
  const channel = new MessageChannel();
  const painted = () => new Promise(resolve => requestAnimationFrame(() => {
    channel.port1.onmessage = () => resolve(performance.now());
    channel.port2.postMessage(null);
  }));
  window.untilVisible = async (index, start) => {
    for (let i = 0; i < 12; i++) {
      const at = await painted();
      const file = document.querySelector('.library-open[data-name="downloads/press-' + index + '/page.html"]');
      const box = file?.getBoundingClientRect();
      if (!document.querySelector(".show-more") && box && file.contains(document.elementFromPoint(box.x + 55, box.y + box.height / 2))) return at - start;
    }
    throw Error("File " + index + " never became clickable");
  };
  window.expansion = new Promise(resolve => {
    addEventListener("click", event => resolve(window.untilVisible(6, event.timeStamp)), {capture: true, once: true});
  });
}

async function run(engine) {
  const browser = await playwright[engine].launch();
  try {
    const pages = [];
    for (const path of [before, after]) {
      const page = await browser.newPage({viewport: {width: 1280, height: 900}, deviceScaleFactor: 1.5, colorScheme: "dark"});
      page.on("pageerror", error => { throw error; });
      await page.goto(pathToFileURL(path).href + "?theme=dark&demo");
      await page.evaluate("document.fonts.ready");
      await page.addStyleTag({content: ":root[data-paused] .avatar, :root[data-paused] .avatar * { animation-play-state: paused !important }"});
      pages.push(page);
    }
    for (let round = -2; round < Number(rounds); round++) {
      for (const id of round % 2 ? [1, 0] : [0, 1]) {
        for (const page of pages) await page.evaluate(paused => document.documentElement.toggleAttribute("data-paused", paused), page !== pages[id]);
        const page = pages[id];
        await page.evaluate(prepare);
        await page.waitForTimeout(600);
        await page.locator(".show-more").click();
        const expand = await page.evaluate(() => window.expansion);
        await page.waitForTimeout(600);
        const jump = await page.evaluate(() => {
          const pane = document.querySelector("#details-scroll");
          const start = performance.now();
          pane.scrollTop = pane.scrollHeight;
          return window.untilVisible(999, start);
        });
        const row = {engine, round, build: id ? "pr" : "main", expand, jump};
        console.log(row);
        if (round >= 0) appendFileSync(output, JSON.stringify(row) + "\n");
      }
    }
  } finally {
    await browser.close();
  }
}
run("chromium").then(() => run("webkit"));
