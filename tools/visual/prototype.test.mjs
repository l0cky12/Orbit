import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";

function prototype(...scripts) {
  const nodes = new Map();
  const element = (id) => {
    if (!nodes.has(id)) nodes.set(id, {
      children: [], value: "", dataset: {}, style: { setProperty() {} }, classList: { toggle() {}, remove() {} },
      getBoundingClientRect() {}, setAttribute() {}, focus() {}, querySelector: element, querySelectorAll: () => [],
      addEventListener(type, listener) { this[type] = listener; },
    });
    return nodes.get(id);
  };
  const document = {
    documentElement: { dataset: {}, toggleAttribute() {} }, body: { insertAdjacentHTML() {} },
    getElementById: element, addEventListener() {}, createElement: () => ({ content: { children: [] } }),
  };
  const Skydocked = {
    config: {}, icon: () => "", avatar: () => "", escape: String, shortcuts: [], settingsPages: [],
    renderSidebar() {}, renderChat() {}, itemOf: (item) => item,
  };
  const context = createContext({
    Skydocked, document, URLSearchParams, location: { search: "?freeze" }, AbortController,
    CSS: { highlights: new Map() }, NodeFilter: { SHOW_TEXT: 4 }, clearInterval, clearTimeout, setTimeout,
  });
  const load = (name) => runInContext(readFileSync(new URL(`../../prototype/scripts/${name}.js`, import.meta.url), "utf8"), context);
  for (const name of ["data", "store", ...scripts]) load(name);
  return { Skydocked, context, document, element, load };
}

test("stop allows a decision to be retried and replacing a run stops only its unfinished work", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { Skydocked } = prototype("messages", "simulate");
  Skydocked.select("sprocket");
  const approval = Skydocked.messages().find((item) => item.kind === "approval");
  const allow = () => Skydocked.actions["approval-allow"](approval);
  allow();
  assert.equal(approval.state, "processing");
  Skydocked.actions.stop();
  assert.equal(approval.state, "open");
  allow();
  t.mock.timers.tick(1300);
  await flush();
  assert.equal(approval.state, "allowed");
  Skydocked.send("draw a poster");
  t.mock.timers.tick(1500);
  await flush();
  const image = Skydocked.messages().at(-1);
  assert.ok(image.items.every((item) => item.pending));
  Skydocked.send("run tests");
  assert.match(image.label, /stopped/);
  assert.equal(image.items, undefined);
  t.mock.timers.tick(1300);
  await flush();
  const tool = Skydocked.messages().at(-1);
  assert.equal(tool.state, "running");
  Skydocked.send("hello");
  await flush();
  assert.equal(tool.state, "stopped");
  assert.ok(tool.steps.every((step) => !step.active));
  assert.equal(Skydocked.statusOf("sprocket").state, "thinking");
  assert.equal(approval.state, "allowed");
  Skydocked.actions.stop();
});

test("a narrow Library drawer stays interactive after closing wide Details", () => {
  const { Skydocked, context, element, load } = prototype("details");
  const narrow = element("narrow");
  narrow.matches = false;
  context.matchMedia = (query) => query.includes("1099px") ? narrow : element(query);
  load("main");
  Skydocked.actions["toggle-details"]();
  assert.equal(element("details").inert, true);
  narrow.matches = true;
  narrow.change();
  Skydocked.actions["toggle-details"]();
  element("library-search").nextElementSibling = {};
  Skydocked.actions["set-tab"]({ dataset: { tab: "library" } });
  Skydocked.set({ query: "test" });
  assert.equal(element("library-search").value, "test");
  assert.equal(element("details").inert, false);
  Skydocked.actions["toggle-details"]();
  assert.equal(element("details").inert, true);
});

function findFixture() {
  const { Skydocked, context, document, element } = prototype("messages", "simulate", "chat", "palette");
  context.Range = class {
    setStart(node, start) { this.startContainer = node; this.start = start; }
    setEnd(node, end) { assert.ok(end <= node.data.length); this.end = end; }
    getBoundingClientRect() { return { top: 200, bottom: 220 }; }
  };
  context.Highlight = Array;
  const rows = ["İx", "a+b a+b", "another A+B"].map((md, i) => ({ md, id: "m" + i, kind: "text" }));
  Skydocked.data.conversations = { marlow: rows };
  document.createTreeWalker = () => {
    const nodes = rows.map(({ md, id }) => ({ data: md, parentElement: { closest: () => ({ dataset: { id } }) } }));
    return { nextNode() { this.currentNode = nodes.shift(); return this.currentNode; } };
  };
  const current = () => context.CSS.highlights.get("find-current")[0];
  return { Skydocked, element, current };
}

test("Find uses literal source offsets after a lowercase expansion", () => {
  const { Skydocked, current } = findFixture();
  for (const index of [0, 1]) {
    Skydocked.set({ find: { query: "x", index } });
    Skydocked.renderFind();
    assert.deepEqual([current().start, current().end], [1, 2]);
  }
});

test("the palette selects the first literal match in the chosen message once", () => {
  const { Skydocked, element, current } = findFixture();
  Skydocked.dialog = ({ onOpen }) => onOpen({ querySelector: element, close() {} });
  Skydocked.actions["open-palette"]();
  element("input").value = "a+b";
  element("input").input();
  element(".palette-list").click({ target: { closest: () => ({ dataset: { index: "1" } }) } });
  Skydocked.renderFind();
  assert.equal(current().startContainer.data, "another A+B");
  assert.equal(element("find-count").textContent, "3/3");
  Skydocked.state.find.index++;
  Skydocked.renderFind();
  assert.equal(element("find-count").textContent, "1/3");
});

test("only the visible composer action remains enabled", () => {
  const { Skydocked, element } = prototype("chat");
  Skydocked.dockBase = () => 0;
  for (const value of ["", "send me", "   "]) {
    element("composer-input").value = value;
    Skydocked.fitComposer();
    assert.equal(element(".voice-button").disabled, Boolean(value.trim()));
    assert.equal(element(".send-button").disabled, !value.trim());
  }
});

test("changing provider clears duplicate validation and commits the directory filter only on success", () => {
  const html = readFileSync(new URL("../../prototypes/provider-accounts.html", import.meta.url), "utf8");
  const listeners = {};
  const context = createContext({
    structuredClone,
    document: { querySelector: () => ({}), addEventListener: (type, fn) => { listeners[type] = fn; } },
    FormData: class { constructor(form) { this.get = (key) => form.elements[key].value; } },
  });
  runInContext(html.split("<script>")[1].split("</script>")[0], context);
  runInContext("variant = 3; reset()", context);
  const label = { value: "Work", setCustomValidity(error) { this.error = error; }, reportValidity() {} };
  const provider = { value: "0", tagName: "SELECT" };
  const form = { elements: { label, provider } };
  provider.form = form;
  const submit = () => listeners.submit({ target: form, preventDefault() {} });
  submit();
  assert.match(label.error, /different/);
  assert.equal(runInContext("filter", context), -1);
  provider.value = "6";
  listeners.change({ target: provider });
  assert.equal(label.error, "");
  submit();
  assert.equal(runInContext("filter", context), 6);
  submit();
  assert.match(label.error, /different/);
  assert.equal(runInContext("records[6].length", context), 1);
});
