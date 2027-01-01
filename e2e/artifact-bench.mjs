// Run from the repo root with Node 24 and the tools/visual headless Chromium.
// RATE=4 node e2e/artifact-bench.mjs svg 2000 before.html app/dist/index.html
import { pathToFileURL } from "node:url";
import { launch } from "../tools/visual/browser.mjs";

async function measure(kind, count) {
  const id = Skydocked.state.selected;
  const other = Skydocked.data.bots.find((bot) => bot.id !== id).id;
  const code = kind === "svg"
    ? '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' +
      Array.from({ length: count }, (_, i) => `<circle cx="${i % 100}" cy="${Math.floor(i / 100)}" r="0.35" fill="#af9543"/>`).join("") + "</svg>"
    : '<span style="color:#af9543">Skydocked preview</span>'.repeat(count);
  const md = `\`\`\`${kind}\n${code}\n\`\`\``;
  Skydocked.set({ selected: other });
  Skydocked.data.conversations = { [id]: [{ kind: "text", id: "single", from: "bot", md }] };
  Skydocked.set({ selected: id });
  const frame = () => new Promise(requestAnimationFrame);
  await frame();
  await frame();
  const samples = [];
  for (let i = 0; i < 3; i++) {
    const button = document.querySelector(i ? "#artifact button.pill" : '[data-action="preview-code"]');
    await frame();
    const start = performance.now();
    const elapsed = () => +(performance.now() - start).toFixed(1);
    button.click();
    await Promise.resolve();
    const iframe = document.querySelector("#artifact iframe");
    const inserted = elapsed();
    if (iframe?.getAttribute("sandbox") !== "") throw Error("Missing sandboxed iframe");
    const loaded = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error("Preview load timed out")), 5000);
      iframe.onload = () => {
        clearTimeout(timeout);
        resolve();
      };
    });
    const afterLoad = loaded.then(frame).then(frame).then(elapsed);
    await frame();
    await frame();
    samples.push({ inserted, twoFrames: elapsed(), loadedPlusTwoFrames: await afterLoad });
    if (!iframe.srcdoc.includes("#af9543")) throw Error("Wrong preview");
    document.querySelector('[data-action="artifact-source"]').click();
    await frame();
    await frame();
    if (iframe.isConnected || document.querySelector(".artifact-source").textContent.trim() !== code) throw Error("Wrong source view");
  }
  return { length: code.length, first: samples[0], repeat: samples.slice(1) };
}

const [, , kind, size, ...files] = process.argv;
const rate = Number(process.env.RATE ?? 1);
const browser = await launch();
try {
  for (const file of files) {
    const page = await browser.page({ width: 1440, height: 900 });
    await page.open(pathToFileURL(file).href + "?demo&freeze");
    if (!await page.evaluate('document.documentElement.hasAttribute("data-frozen")')) throw Error(`Expected frozen mode for ${file}`);
    await page.call("Emulation.setCPUThrottlingRate", { rate });
    const result = await page.evaluate(`(${measure})(${JSON.stringify(kind)}, ${Number(size)})`);
    if (page.errors.length) throw Error(page.errors.join("\n"));
    console.log(JSON.stringify({ file, kind, size, rate, ...result }));
    await page.close();
  }
} finally {
  await browser.close();
}
