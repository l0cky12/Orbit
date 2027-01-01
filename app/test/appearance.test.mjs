import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/");
const { ACCENTS, COMPUTER_USE_COLOR, firstView, parseView } = await load("/src/ui/state.ts");
const { COLORS } = await load("/src/core/types.ts");
const reopened = (view) => parseView(JSON.parse(JSON.stringify(view)));

test("settings saved before density existed open as Cozy and keep everything else", () => {
  const { density: _, ...older } = { ...firstView.prefs, accent: "Purple" };
  const view = reopened({ ...firstView, theme: "light", prefs: older });
  assert.equal(view.theme, "light");
  assert.deepEqual(view.prefs, { ...older, density: "cozy" });
});

test("older settings keep their send shortcut and start with word wrap on", () => {
  const { wordWrap: _, ...older } = { ...firstView.prefs, modifierSend: true };
  assert.deepEqual(reopened({ ...firstView, prefs: older }).prefs, { ...older, wordWrap: true });
});

test("density and every accent survive a restart", () => {
  for (const accent of ACCENTS) {
    const prefs = { ...firstView.prefs, accent, density: "compact" };
    assert.deepEqual(reopened({ ...firstView, prefs }).prefs, prefs);
  }
});

test("a broken Computer Use color falls back to purple and keeps every other setting", () => {
  const color = (computerUseColor) => reopened({ ...firstView, prefs: { ...firstView.prefs, computerUseColor } }).prefs.computerUseColor;
  assert.equal(color("#ff3b30"), "#ff3b30");
  for (const bad of ["red", "#fff", "#12345g", "#ff3b30; x", 7, null]) assert.equal(color(bad), COMPUTER_USE_COLOR);
});

const tokens = await readFile(new URL("../src/styles/tokens.css", import.meta.url), "utf8");
const block = (selector) => tokens.slice(tokens.indexOf(`${selector} {`)).split("}")[0];
const token = (css, name) => css.match(new RegExp(`--${name}: (#[0-9a-f]{6});`))?.[1];
const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test("text on every accent fill and every Bot color fill meets WCAG AA in both themes", () => {
  for (const theme of ["dark", "light"]) {
    const css = block(`:root[data-theme="${theme}"]`);
    for (const color of COLORS) {
      const [fill, text] = color === "white"
        ? [token(css, "user-default"), token(css, "user-default-text")]
        : [token(css, `bot-${color}-fill`) ?? token(block(":root"), `bot-${color}-fill`), "#ffffff"];
      assert.ok(fill && text, `${theme} ${color} has a fill and a text color`);
      assert.ok(contrast(fill, text) >= 4.5, `${theme} ${color}: ${text} on ${fill} is ${contrast(fill, text).toFixed(2)}:1`);
    }
  }
});
