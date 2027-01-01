import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/?freeze");
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.requestAnimationFrame = () => 0;
const { settingsPages } = await load("/src/components/dialogs/settings.tsx");
const { findSettings, markedParts, placesIn, reasonFor } = await load("/src/components/dialogs/settings-search.ts");

const local = { home: false, homeClouds: false, sample: false, hyprland: false, suggestions: true, staged: false, cleanup: false, reviewer: true, cloudNetwork: false, synced: false, vaultLocked: false };
const BUILDS = {
  web: { ...local, desktop: false, suggestions: false },
  desktop: { ...local, desktop: true },
  home: { ...local, desktop: true, home: true, homeClouds: true },
};
const find = (query, facts) => findSettings(query, placesIn(settingsPages, facts));
const nameOf = ({ path, label }) => [...path, label].join(" › ");

for (const { query, top, build } of JSON.parse(readFileSync(new URL("settings-queries.json", import.meta.url), "utf8"))) {
  for (const name of build ? [build] : ["web", "desktop"]) {
    test(`"${query}" finds ${top ?? "nothing"} in the ${name} build`, () => {
      const [first] = find(query, BUILDS[name]);
      assert.equal(first ? nameOf(first) : null, top);
    });
  }
}

test("an empty query, spaces and punctuation find nothing", () => {
  for (const query of ["", "   ", "›", "???"]) assert.deepEqual(find(query, BUILDS.web), []);
});

test("a page name alone does not list every setting of the page", () => {
  assert.deepEqual(find("general", BUILDS.desktop).map(nameOf), ["General"]);
});

test("a dependent setting is found only while it shows", () => {
  const names = (facts) => find("correction cue", { ...BUILDS.web, ...facts }).map(nameOf);
  assert.deepEqual(names({ cleanup: false }), ["Voice › Transcript cleanup › Clean up transcripts"]);
  assert.deepEqual(names({ cleanup: true }), ["Voice › Transcript cleanup › Correction cue"]);
});

test("a locked Vault offers to unlock it, and not the tools that it hides", () => {
  const names = (vaultLocked) => find("service keys", { ...BUILDS.desktop, vaultLocked }).map(nameOf);
  assert.deepEqual(names(false), ["Vault › Service keys"]);
  assert.deepEqual(names(true), ["Vault › Unlock Vault"]);
  assert.deepEqual(names(null), []);
});

test("each result has its own key in every build", () => {
  for (const facts of Object.values(BUILDS)) {
    const keys = placesIn(settingsPages, { ...facts, hyprland: true, staged: true, cleanup: true, cloudNetwork: true }).map(({ key }) => key);
    assert.deepEqual(keys.filter((key, index) => keys.indexOf(key) !== index), []);
  }
});

test("matches are marked at the start of words, also with accents and other scripts", () => {
  assert.deepEqual(markedParts("Word wrap", "WR"), ["Word ", "wr", "ap"]);
  assert.deepEqual(markedParts("Résumé", "resu"), ["", "Résu", "mé"]);
  assert.deepEqual(markedParts("Theme", "zebra"), ["Theme"]);
  assert.deepEqual(markedParts("設定 一覧", "設"), ["", "設", "定 一覧"]);
});

test("the note is shown only when the name and path do not explain the match", () => {
  const [density] = find("space between", BUILDS.web);
  assert.equal(reasonFor(density, "space between"), "Space between messages and list rows");
  assert.equal(reasonFor(density, "density"), "");
});
