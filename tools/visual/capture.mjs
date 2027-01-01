import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launch } from "./browser.mjs";
import { scenes } from "./scenes.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const out = join(root, "verification");
const page = pathToFileURL(process.env.SKYDOCKED_PAGE || join(root, "prototype/index.html")).href;
for (const dir of ["screenshots", "overlays", "diffs", "reports"]) mkdirSync(join(out, dir), { recursive: true });

const wanted = process.argv.slice(2);
const chosen = wanted.length ? scenes.filter((s) => wanted.includes(s.name)) : scenes;
if (chosen.length < wanted.length) throw new Error(`Unknown scene in: ${wanted.join(", ")}`);

const browser = await launch();
let failed = false;
for (const scene of chosen) {
  const tab = await browser.page(scene);
  await tab.open(`${page}?freeze&theme=${scene.theme}&layout=${scene.layout}`);
  const fixture = join(here, "fixtures", `${scene.fixture || scene.name}.js`);
  if (existsSync(fixture)) await tab.evaluate(readFileSync(fixture, "utf8"));
  else console.warn(`${scene.name}: no fixture, using the prototype's own data`);
  if (scene.open) await scene.open(tab);
  await tab.settle();
  writeFileSync(join(out, "screenshots", `${scene.name}.ours.png`), await tab.screenshot());
  if (tab.errors.length) {
    failed = true;
    console.error(`${scene.name}: ${tab.errors.join("; ").slice(0, 600)}`);
  } else console.log(`${scene.name}: captured`);
  await tab.close();
}
await browser.close();
const manifest = join(out, "reports", "scenes.json");
const temporary = `${manifest}.${process.pid}.tmp`;
writeFileSync(temporary, JSON.stringify(scenes, null, 1));
renameSync(temporary, manifest);
if (failed) process.exitCode = 1;
