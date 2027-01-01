import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launch } from "./browser.mjs";
import { sceneFile, scenes } from "./scenes.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const args = process.argv.slice(2);
const outFlag = args.indexOf("--out");
const outDir = outFlag >= 0 ? args[outFlag + 1] : join(root, "verification", "screenshots");
const wanted = args.filter((arg, index) => arg !== "--out" && (outFlag < 0 || index !== outFlag + 1));
if (outFlag >= 0 && !args[outFlag + 1]) throw new Error("Usage: node tools/visual/capture.mjs [--out DIR] [scene...]");

const html = readFileSync(process.env.SKYDOCKED_PAGE || join(root, "app/dist/index.html"));
const server = createServer((_, response) => response.setHeader("Content-Type", "text/html").end(html));
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

mkdirSync(outDir, { recursive: true });
const reports = join(root, "verification", "reports");
mkdirSync(reports, { recursive: true });

const chosen = wanted.length ? scenes.filter((scene) => wanted.includes(scene.name)) : scenes;
if (chosen.length < wanted.length) throw new Error(`Unknown scene in: ${wanted.join(", ")}`);

const until = async (tab, expression, ms = 8000) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await tab.evaluate(`Boolean(${expression})`)) return;
    await tab.wait(25);
  }
  throw new Error(`Never true: ${expression}`);
};

const browser = await launch();
let failed = false;
for (const scene of chosen) {
  const tab = await browser.page(scene);
  const query = new URLSearchParams({ freeze: "", theme: scene.theme });
  if (scene.query) query.set(scene.query, "");
  if (scene.bot) query.set("bot", scene.bot);
  try {
    await tab.open(`${origin}/?${query}`);
    await until(tab, scene.loaded);
    if (scene.open) await scene.open(tab);
    await until(tab, scene.ready);
    await tab.settle();
    writeFileSync(join(outDir, sceneFile(scene)), await tab.screenshot());
    if (tab.errors.length) {
      failed = true;
      console.error(`${scene.name}: ${tab.errors.join("; ").slice(0, 600)}`);
    } else console.log(`${scene.name}: captured`);
  } catch (error) {
    failed = true;
    console.error(`${scene.name}: ${error.message}`);
  }
  await tab.close();
}
await browser.close();
server.close();

const manifest = scenes.map(({ open, ...scene }) => scene);
writeFileSync(join(reports, "scenes.json"), JSON.stringify(manifest, null, 1));
if (failed) process.exitCode = 1;
