import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { rankSuggestions } = await load("/src/components/connectors/app-search.ts");
const choices = ["Google Contacts", "Fastmail", "Mail merge", "Mail", "Mailbox"].map(label => ({ label }));

test("prioritizes exact, prefix, then substring matches before metadata matches", () => {
  assert.deepEqual(rankSuggestions(" MAIL ", choices).map(item => item.label),
    ["Mail", "Mail merge", "Mailbox", "Fastmail", "Google Contacts"]);
  assert.deepEqual(rankSuggestions("  ", choices), []);
  assert.deepEqual(rankSuggestions("mail", []), []);
});

test("ranks before limiting, retaining distinct sources with the same label", () => {
  const items = Array.from({ length: 1000 }, (_, key) => ({ label: "Operations report " + key, key }));
  const same = [{ label: "Report", key: "a" }, { label: "Report", key: "b" }];
  assert.deepEqual(rankSuggestions("report", [...items, ...same]), [...same, ...items.slice(0, 6)]);
});

test("the Obsidian preview lists the skills shipped in the bundle", async () => {
  const { readFile } = await import("node:fs/promises");
  const { obsidianSkills } = await load("/src/core/skills/obsidian.ts");
  const bundle = JSON.parse(await readFile(new URL("../../src/skills/obsidian.json", import.meta.url), "utf8"));
  assert.deepEqual(obsidianSkills.map(([name]) => name).sort(), Object.keys(bundle.skills).sort());
});

test("orders populated app categories before additional pack categories", async () => {
  const { catalogCategories } = await load("/src/components/connectors/app-search.ts");
  const items = ["Writing", "Finance", "Skills", "Communication", "Productivity", "Writing"]
    .map(category => ({ category }));
  assert.deepEqual(catalogCategories(items), ["Productivity", "Communication", "Finance", "Writing"]);
});

test("filters apps and packs together and keeps managed entries available", async () => {
  const { filterCatalog, RECOMMENDED } = await load("/src/components/connectors/app-search.ts");
  const matches = query => !query || query === "notes";
  const app = { category: "Productivity", recommended: true, matches };
  const pack = { category: "Productivity", pack: true, managed: true, matches };
  const items = [app, pack];
  assert.deepEqual(filterCatalog(items, "Productivity", "notes"), items);
  assert.deepEqual(filterCatalog(items, "Communication", "notes"), []);
  assert.deepEqual(filterCatalog(items, "All", "mail"), []);
  assert.deepEqual(filterCatalog(items, "Skills", ""), [pack]);
  assert.deepEqual(filterCatalog(items, "Connected", ""), [pack]);
  assert.deepEqual(filterCatalog(items, RECOMMENDED, ""), [app]);
});
