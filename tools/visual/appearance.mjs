import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launch } from "./browser.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const out = join(root, "artifacts/appearance");
mkdirSync(out, { recursive: true });
const html = readFileSync(process.env.SKYDOCKED_PAGE || join(root, "app/dist/index.html"));
const server = createServer((_, response) => response.setHeader("Content-Type", "text/html").end(html));
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const page = `http://127.0.0.1:${server.address().port}/?freeze`;

const THEMES = ["dark", "light"];
const DENSITIES = ["cozy", "compact"];

const browser = await launch();
const tab = await browser.page({ width: 1536, height: 912 });
await tab.open(page);
const until = async (expression) => {
  while (!(await tab.evaluate(`Boolean(${expression})`))) await tab.wait(25);
};
await until(`document.querySelector("#sidebar [data-bot]")`);
await tab.evaluate(`Skydocked.openSettings("general")`);
await until(`document.querySelector('[data-pick="accent"]')`);
const ACCENTS = await tab.evaluate(`[...document.querySelectorAll('[data-pick="accent"] [role="radio"]')].map((el) => el.ariaLabel)`);
const shots = [
  ...THEMES.map((theme) => ({ group: "Settings, Appearance", label: theme, theme, settings: true })),
  ...THEMES.flatMap((theme) => DENSITIES.map((density) => ({ group: "Density", label: `${density}, ${theme}`, theme, density }))),
  ...THEMES.flatMap((theme) => ACCENTS.map((accent) => ({ group: `Accents, ${theme}`, label: accent, theme, accent }))),
];

const figures = [];
for (const { group, label, theme, density = "cozy", accent = "Bot color", settings } of shots) {
  await tab.evaluate(`Skydocked.closeMenus(); document.querySelector("dialog[open]")?.close()`);
  await tab.evaluate(`Skydocked.set({ theme: ${JSON.stringify(theme)}, prefs: { ...Skydocked.state.prefs, density: ${JSON.stringify(density)}, accent: ${JSON.stringify(accent)} } })`);
  if (settings) await tab.evaluate(`Skydocked.openSettings("general")`);
  await until(settings ? `document.querySelector("dialog[open]")?.getAnimations().length === 0` : `!document.querySelector("dialog[open]")`);
  await tab.settle();
  const file = `${group}-${label}`.toLowerCase().replace(/[^a-z0-9]+/g, "-") + ".png";
  writeFileSync(join(out, file), await tab.screenshot());
  figures.push({ group, label, file });
  console.log(`captured ${file}`);
}
const errors = tab.errors;
await tab.close();
await browser.close();
server.close();
if (errors.length) {
  console.error(`Page errors: ${errors.join("; ")}`);
  process.exitCode = 1;
}

const groups = Map.groupBy(figures, ({ group }) => group);
const sections = [...groups].map(([group, list]) => `<h2>${group}</h2><div class="grid">${
  list.map(({ label, file }) => `<figure><a href="${file}"><img src="${file}" alt="${group}: ${label}"></a><figcaption>${label}</figcaption></figure>`).join("")
}</div>`);
writeFileSync(join(out, "index.html"), `<!doctype html><meta charset="utf-8"><title>Skydocked appearance</title>
<style>body{margin:24px;font:14px system-ui;background:#f4f4f4;color:#1c1c1c}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(420px,1fr));gap:16px}img{width:100%;border:1px solid #ccc}figure{margin:0}</style>
<h1>Skydocked appearance options</h1>${sections.join("")}`);
console.log(`wrote ${join(out, "index.html")}`);
