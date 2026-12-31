// Run from the repository root with the baseline and candidate production HTML paths.
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { launch } from "./browser.mjs";

async function exercise(size) {
  const frame = () => new Promise(requestAnimationFrame);
  const id = Skydocked.state.selected;
  const other = Skydocked.data.bots.find((bot) => bot.id !== id).id;
  const items = Array.from({ length: size }, (_, i) => ({
    kind: "text", id: "item" + i, from: i % 2 ? "bot" : "user",
    md: i % 2 ? "The **report** is ready for review. We have a few items to discuss today. " + i
      : "Please check my latest updates from this morning. " + i,
  }));
  Skydocked.set({ selected: other });
  Skydocked.data.conversations = { [id]: items };
  await frame();
  const el = document.getElementById("chat-scroll");
  async function measure(fn, count, settleScroll = false) {
    const samples = [];
    for (let i = 0; i < count; i++) {
      await frame();
      const start = performance.now();
      fn(i);
      void el.scrollHeight;
      const sync = performance.now() - start;
      await frame();
      samples.push([sync, performance.now() - start]);
      if (settleScroll) {
        const deadline = performance.now() + 2000;
        while (el.scrollHeight - el.scrollTop - el.clientHeight > 1 && performance.now() < deadline) await frame();
      }
    }
    return samples;
  }
  const open = await measure(() => Skydocked.set({ selected: id }), 1);
  await frame();
  el.scrollTop = el.scrollHeight;
  await frame();
  await frame();
  function publish(rows) {
    Skydocked.data.conversations = { [id]: rows };
    Skydocked.set({});
  }
  const tail = await measure((i) => publish([...items.slice(0, -1), { ...items.at(-1), md: "New message " + i }]), 5);
  const rows = Skydocked.messages().slice();
  const append = await measure((i) => {
    rows.push({ ...items.at(-1), id: "extra" + i, md: "Added " + i });
    publish(rows.slice());
  }, 5, true);
  if (el.scrollHeight - el.scrollTop - el.clientHeight > 1) throw Error("Lost bottom pin");
  el.scrollTop = 100;
  await frame();
  await frame();
  const selection = getSelection();
  selection.selectAllChildren(el.querySelector(".bubble"));
  publish(rows.slice());
  publish([...rows, { ...rows.at(-1), id: "last" }]);
  await frame();
  if (el.scrollTop !== 100 || selection.toString() !== items[0].md) throw Error("Lost scroll or selection");
  Skydocked.set({ find: { query: "report", index: 0, moved: true } });
  if (CSS.highlights.get("find")?.size !== size / 2 - 1) throw Error("Wrong match count");
  if (el.querySelectorAll('[role="log"] article').length !== size + 6) throw Error("Missing or duplicate rows");
  Skydocked.set({ find: null });
  publish([{ ...items[1], author: other }]);
  Skydocked.data.bots = Skydocked.data.bots.map((bot) => bot.id === other ? { ...bot, name: "Renamed" } : bot);
  Skydocked.set({});
  if (!el.querySelector(".byline")?.textContent.includes("Renamed")) throw Error("Stale author");
  return { open, tail, append };
}

const paths = process.argv.slice(2);
assert.equal(paths.length, 2, "Pass baseline.html candidate.html");
const browser = await launch();
try {
  for (const size of [100, 5000]) for (const rate of [1, 4]) {
    const samples = {};
    for (let round = 0; round < 4; round++) for (const index of round % 2 ? [1, 0] : [0, 1]) {
      const page = await browser.page({ width: 1440, height: 900 });
      await page.open(pathToFileURL(paths[index]).href + "?demo");
      await page.call("Emulation.setCPUThrottlingRate", { rate });
      const result = await page.evaluate(`(${exercise})(${size})`);
      assert.deepEqual(page.errors, []);
      await page.close();
      for (const [key, pairs] of Object.entries(result)) {
        for (const [i, metric] of ["sync", "frame"].entries()) {
          (samples[key + "." + metric] ??= [[], []])[index].push(...pairs.map((pair) => pair[i]));
        }
      }
    }
    for (const [key, lists] of Object.entries(samples)) {
      const stats = lists.map((list) => {
        list.sort((a, b) => a - b);
        const mid = list.length / 2;
        return [(list[mid - 1] + list[mid]) / 2, list[0], list.at(-1)].map((n) => +n.toFixed(2));
      });
      console.log(size, rate, key, lists[0].length, ...stats);
    }
  }
} finally {
  await browser.close();
}
