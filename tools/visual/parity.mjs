/* Opens the prototype and the React app in the same state, then compares their elements, positions and pixels.
   Usage: node tools/visual/parity.mjs [name part…]. Pictures of cases that differ go to verification/parity/. */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launch } from "./browser.mjs";

const root = join(fileURLToPath(import.meta.url), "../../..");
const out = join(root, "verification/parity");
const prototype = pathToFileURL(join(root, "prototype/index.html")).href;
const app = pathToFileURL(process.env.ORBIT_PAGE || join(root, "app/dist/index.html")).href;

const BOTS = ["marlow", "pip", "quill", "tally", "sprocket", "juno", "fern", "launch-crew"];
const OVERLAY = "dialog[open], .menu, .toast";
const cases = [];
const add = (name, roots, steps = [], { width = 1536, height = 912, theme = "dark", layout = "" } = {}) =>
  cases.push({ name: `${name}, ${theme}${width === 1536 ? "" : `, ${width} wide`}`, roots, steps, width, height, theme, layout });

const set = (patch) => (t) => t.evaluate(`Orbit.set(${JSON.stringify(patch)})`);
const run = (expression) => (t) => t.evaluate(expression);
const act = (action, nth = 0) => (t) => t.mark(`[...document.querySelectorAll('[data-action="${action}"]:not(:disabled)')].filter((el) => el.checkVisibility()).at(${nth})`);
const pick = (label) => (t) => t.mark(`[...document.querySelectorAll(".menu [role^=menuitem]")].findLast((el) => el.innerText.trim().startsWith(${JSON.stringify(label)}))`);
const type = (text) => (t) => t.type(text);
const key = (name, held) => (t) => t.key(name, held);
const wide = [{}, { theme: "light" }];
const widths = [{}, { theme: "light" }, { width: 1000 }, { width: 800 }, { width: 500 }];

for (const size of widths) add("sidebar", "#sidebar", size.width === 500 ? [act("open-drawer")] : [], size);
add("sidebar compact", "#sidebar", [], { layout: "compact" });
for (const bot of ["marlow", "fern", "launch-crew"]) add(`sidebar bot menu ${bot}`, ".menu", [run(`Orbit.botMenu({ x: 112, y: 207 }, Orbit.bot("${bot}"))`)]);
add("sidebar with sections", "#sidebar", [run(`Orbit.bot("fern").section = "Garden"; Orbit.bot("quill").section = "Work"; Orbit.render()`)]);
add("sidebar section dialog", "dialog[open]", [run(`Orbit.botMenu({ x: 112, y: 207 }, Orbit.bot("fern"))`), pick("Move to")]);
add("sidebar section submenu", ".menu", [run(`Orbit.bot("fern").section = "Garden"; Orbit.render(); Orbit.botMenu({ x: 112, y: 207 }, Orbit.bot("fern"))`), pick("Move to")]);
for (const look of wide) add("sidebar account menu", ".menu", [act("account-menu")], look);
add("sidebar account more", ".menu", [act("account-menu"), pick("More")]);
add("sidebar account theme", ".menu", [act("account-menu"), pick("Theme")]);

for (const bot of BOTS) {
  for (const tab of ["activity", "library"]) add(`details ${tab} ${bot}`, "#details", [set({ selected: bot, tab })]);
}
for (const tab of ["activity", "library"]) {
  add(`details ${tab}`, "#details", [set({ tab })], { theme: "light" });
  add(`details ${tab}`, "#details", [set({ tab }), act("toggle-details")], { width: 1000 });
  add(`details ${tab}`, "#details", [set({ tab }), act("toggle-details")], { width: 500 });
}
add("details library search", "#details", [set({ selected: "pip", tab: "library", query: "a" })]);
add("details library nothing found", "#details", [set({ selected: "pip", tab: "library", query: "zzz" })]);
add("details library filter", "#details", [set({ selected: "pip", tab: "library" }), act("set-filter", 1)]);
add("details library more", "#details", [set({ selected: "pip", tab: "library", sort: { by: "Date", order: "Descending", group: "None" } }), act("library-more")]);
add("details sort menu", ".menu", [set({ selected: "pip", tab: "library" }), act("sort-menu")]);
add("details sort submenu", ".menu", [set({ selected: "pip", tab: "library" }), act("sort-menu"), pick("Sort by")]);
add("details library item menu", ".menu", [set({ selected: "pip", tab: "library" }), act("library-item-menu")]);
add("details voice menu", ".menu", [act("voice-menu")]);
add("details language menu", ".menu", [act("language-menu")]);

for (const bot of BOTS) add(`chat ${bot}`, "#chat", [set({ selected: bot })]);
for (const size of widths.slice(1)) add("chat", "#chat", [], size);
add("chat top", "#chat", [run(`document.getElementById("chat-scroll").scrollTop = 0`)]);
add("chat accent", "#chat", [set({ accent: "White" })]);
add("chat composer text", "#chat", [run(`document.getElementById("composer-input").focus()`), type("A longer message that wraps over several lines. ".repeat(6))]);
add("chat find", "#chat", [set({ find: { query: "the", index: 1 } })]);
add("chat find nothing", "#chat", [set({ find: { query: "zzz", index: 0 } })]);
add("chat reply", "#chat", [run(`Orbit.messageMenu({ x: 620, y: 400 }, Orbit.messages().find((m) => m.kind === "text"))`), pick("Reply")]);
add("chat dictation", "#chat", [act("dictate")]);
add("chat voice", "#chat", [act("voice-chat")]);
add("chat voice muted", "#chat", [act("voice-chat"), act("voice-mute")]);
add("chat tool open", "#chat", [set({ selected: "quill" }), act("toggle-tool")]);
add("chat approval menu", ".menu", [set({ selected: "sprocket" }), act("approval-menu")]);
add("chat draft edit", "#chat", [set({ selected: "pip" }), act("draft-edit")]);
for (const look of wide) add("chat composer menu", ".menu", [act("composer-menu")], look);
for (const from of ["user", "bot"]) {
  add(`chat message menu ${from}`, ".menu", [run(`Orbit.messageMenu({ x: 620, y: 300 }, Orbit.messages().findLast((m) => m.kind === "text" && (m.from === "user") === ${from === "user"}))`)]);
}
add("chat emoji picker", ".menu", [run(`Orbit.messageMenu({ x: 620, y: 300 }, Orbit.messages().find((m) => m.kind === "text"))`), (t) => t.mark(`document.querySelector(".menu-reactions > :last-child")`)]);

/* Each entry names the pane that holds the button, because that pane is a drawer in a small window. */
const dialogs = [
  ["create", [act("create-bot")], "open-drawer"],
  ["edit avatar", [act("edit-avatar")], "toggle-details"],
  ["manage", [act("manage")], "toggle-details"],
  ["share", [act("share")]],
  ["apps", [act("open-apps")], "open-drawer"],
  ["computer", [act("open-computer")], "toggle-details"],
  ["shortcuts", [run("Orbit.openShortcuts()")]],
  ["palette", [run(`Orbit.actions["open-palette"]()`)]],
  ["settings general", [run("Orbit.openSettings()")]],
];
for (const [name, steps, pane] of dialogs) {
  for (const look of [{}, { theme: "light" }]) add(`dialog ${name}`, OVERLAY, steps, look);
  add(`dialog ${name}`, OVERLAY, pane ? [act(pane), ...steps] : steps, { width: 500 });
}
/* The account page is left out, because the app adds a row for going back to the sample data. */
for (const page of ["usage", "bots", "permissions", "vault"]) add(`dialog settings ${page}`, OVERLAY, [run(`Orbit.openSettings(${JSON.stringify(page)})`)]);
add("dialog settings picker", OVERLAY, [run("Orbit.openSettings()"), (t) => t.click('[data-pick="theme"]')]);
add("dialog settings scrolled", OVERLAY, [run(`Orbit.openSettings(); document.querySelector(".settings-page").scrollTop = 600`)]);
add("dialog palette query", OVERLAY, [run(`Orbit.actions["open-palette"]()`), type("se")]);
add("dialog palette nothing", OVERLAY, [run(`Orbit.actions["open-palette"]()`), type("zzzz")]);
add("dialog delete", OVERLAY, [run(`Orbit.botMenu({ x: 112, y: 207 }, Orbit.bot("fern"))`), pick("Delete")]);
add("dialog new routine", OVERLAY, [set({ selected: "pip" }), act("add-routine")]);
add("dialog edit routine", OVERLAY, [set({ selected: "pip" }), act("edit-routine")]);
add("dialog library file", OVERLAY, [set({ selected: "pip", tab: "library" }), act("open-library-item")]);
add("dialog image", OVERLAY, [run(`Orbit.set({ selected: Orbit.data.bots.find((b) => Orbit.data.conversations[b.id].some((m) => m.kind === "images")).id })`), act("open-image")]);

/* Attributes that hold generated ids, or that only say how the element was built. */
const READ = (roots) => `(() => {
  const skip = /^(style|id|for|name|value|open|autofocus|checked|data-probe|aria-labelledby|aria-controls|aria-describedby|aria-activedescendant|tabindex)$/;
  const read = (el) => {
    const box = el.getBoundingClientRect();
    const node = { tag: el.localName, attrs: {}, box: [box.x, box.y, box.width, box.height], children: [] };
    for (const { name, value } of el.attributes) {
      if (skip.test(name) || value.includes("url(#")) continue;
      node.attrs[name] = name === "class" ? value.split(/\\s+/).filter(Boolean).sort().join(" ") : value;
    }
    if (typeof el.value === "string" && el.matches("input, textarea")) node.attrs.value = el.value;
    if (!node.attrs.class) delete node.attrs.class;
    for (const child of el.childNodes) {
      if (child.nodeType === 1) node.children.push(read(child));
      else if (child.nodeType === 3 && child.data.trim()) {
        const last = node.children.at(-1);
        if (typeof last === "string") node.children[node.children.length - 1] = last + child.data;
        else node.children.push(child.data);
      }
    }
    node.children = node.children.map((c) => (typeof c === "string" ? c.replace(/\\s+/g, " ").trim() : c));
    return node;
  };
  return [...document.querySelectorAll(${JSON.stringify(roots)})].filter((el) => el.checkVisibility() && !el.matches(".is-closing")).map(read);
})()`;

function compare(want, got, path, report) {
  if (typeof want === "string" || typeof got === "string") {
    if (want !== got) report(`${path}: text ${JSON.stringify(got?.tag ?? got)}, expected ${JSON.stringify(want?.tag ?? want)}`);
    return;
  }
  const here = `${path}>${want.tag}${want.attrs.class ? `.${want.attrs.class.split(" ")[0]}` : ""}`;
  if (want.tag !== got.tag) return report(`${here}: found <${got.tag}>`);
  for (const name of new Set([...Object.keys(want.attrs), ...Object.keys(got.attrs)])) {
    if (want.attrs[name] !== got.attrs[name]) report(`${here}: ${name} is ${JSON.stringify(got.attrs[name])}, expected ${JSON.stringify(want.attrs[name])}`);
  }
  if (want.box.some((n, i) => Math.abs(n - got.box[i]) > 0.5)) report(`${here}: box ${got.box.map(Math.round)}, expected ${want.box.map(Math.round)}`);
  if (want.children.length !== got.children.length) {
    const names = (list) => list.map((c) => (typeof c === "string" ? JSON.stringify(c.slice(0, 20)) : `${c.tag}.${c.attrs.class || ""}`)).join(" ");
    return report(`${here}: children [${names(got.children)}], expected [${names(want.children)}]`);
  }
  want.children.forEach((child, i) => compare(child, got.children[i], `${here}[${i}]`, report));
}

const PIXELS = (a, b, boxes) => `(async () => {
  const load = async (data) => createImageBitmap(await (await fetch("data:image/png;base64," + data)).blob());
  const [a, b] = await Promise.all([load("${a}"), load("${b}")]);
  const read = (image) => { const c = new OffscreenCanvas(image.width, image.height).getContext("2d"); c.drawImage(image, 0, 0); return c.getImageData(0, 0, image.width, image.height).data; };
  const [x, y] = [read(a), read(b)];
  let count = 0;
  for (const [left, top, width, height] of ${JSON.stringify(boxes)}) {
    for (let row = Math.max(0, Math.ceil(top)); row < Math.min(a.height, top + height); row++) {
      for (let col = Math.max(0, Math.ceil(left)); col < Math.min(a.width, left + width); col++) {
        const i = (row * a.width + col) * 4;
        if (Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2])) > 8) count++;
      }
    }
  }
  return count;
})()`;

async function capture(browser, page, { roots, steps, width, height, theme, layout }) {
  const tab = await browser.page({ width, height });
  try {
    const url = `${page}?freeze&theme=${theme}&layout=${layout}`;
    await tab.open(url);
    await tab.evaluate("localStorage.clear()");
    await tab.open(url);
    const t = Object.assign(Object.create(tab), {
      async mark(find) {
        if (!(await tab.evaluate(`(() => { document.querySelectorAll("[data-probe]").forEach((el) => delete el.dataset.probe); const el = ${find}; if (el) el.dataset.probe = ""; return Boolean(el); })()`))) throw new Error(`Nothing to click: ${find}`);
        await tab.click("[data-probe]");
      },
    });
    for (const step of steps) await step(t);
    await tab.mouse("mouseMoved", 1, 1);
    await tab.evaluate("Promise.all(document.getAnimations().filter((a) => a.playState === 'running' && a.effect.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})))");
    await tab.settle();
    const tree = await tab.evaluate(READ(roots));
    const picture = await tab.screenshot();
    if (tab.errors.length) throw new Error(`Page error: ${tab.errors.join("; ")}`);
    return { tree, picture };
  } finally {
    await tab.close();
  }
}

const wanted = process.argv.slice(2);
const queue = cases.filter(({ name }) => !wanted.length || wanted.some((w) => name.includes(w)));
if (!queue.length) throw new Error(`No case matches: ${wanted.join(", ")}`);
const total = queue.length;
let same = 0;
mkdirSync(out, { recursive: true });

async function worker() {
  const browser = await launch();
  const canvas = await browser.page({ width: 100, height: 100 });
  for (let next = queue.shift(); next; next = queue.shift()) {
    const files = ["prototype", "app"].map((side) => join(out, `${next.name.replace(/\W+/g, "-")}.${side}.png`));
    files.forEach((file) => rmSync(file, { force: true }));
    const differences = [];
    try {
      const want = await capture(browser, prototype, next);
      const got = await capture(browser, app, next);
      if (!want.tree.length) throw new Error(`The prototype shows nothing for ${next.roots}`);
      if (want.tree.length !== got.tree.length) differences.push(`${got.tree.length} elements match ${next.roots}, expected ${want.tree.length}`);
      want.tree.forEach((node, i) => got.tree[i] && compare(node, got.tree[i], "", (line) => differences.push(line)));
      const pixels = await canvas.evaluate(PIXELS(want.picture.toString("base64"), got.picture.toString("base64"), want.tree.map((node) => node.box)));
      if (pixels) differences.push(`${pixels} pixels differ`);
      if (differences.length) [want, got].forEach(({ picture }, i) => writeFileSync(files[i], picture));
    } catch (error) {
      differences.push(error.message.slice(0, 400));
    }
    if (!differences.length) same++;
    else console.log(`DIFFERENT ${next.name}\n${differences.slice(0, 8).map((line) => `    ${line}`).join("\n")}${differences.length > 8 ? `\n    and ${differences.length - 8} more` : ""}`);
  }
  await browser.close();
}
await Promise.all(Array.from({ length: 6 }, worker));
console.log(`${same} of ${total} cases match the prototype`);
if (same < total) process.exitCode = 1;
