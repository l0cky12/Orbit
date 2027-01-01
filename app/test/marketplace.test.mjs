import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/");
globalThis.requestAnimationFrame = setImmediate;
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });

const { ConnectorsPage } = await load("/src/components/connectors/ConnectorsPage.tsx");
const { change } = await load("/src/components/connectors/state.ts");
const { client } = await load("/src/components/connectors/client.ts");

test("added apps retain their catalog description and only offer Manage in every health state", async (t) => {
  const { presets } = await client.overview();
  const github = presets.find(preset => preset.id === "github");
  // A token field previously caused the catalog to offer a second setup row.
  const tokenPreset = { ...github, fields: [{ name: "token", label: "Token", secret: true }] };
  const catalog = presets.map(item => item === github ? tokenPreset : item);
  let connectors = [];
  t.mock.method(client, "overview", async () => ({ presets: catalog, connectors }));
  const health = { checkedAt: "2026-12-29T20:35:08Z", latencyMs: 407, toolErrors: [] };
  for (const status of ["connected", "needs_sign_in", "error", "disabled", "connecting"]) {
    connectors = [{ name: "github", preset: "github", status, toolCount: 47, error: "private error", health }];
    await change(async () => {});
    const html = renderToStaticMarkup(createElement(ConnectorsPage, { initial: "All" }));
    assert.equal(html.match(/<b>GitHub<\/b><small>(.*?)<\/small>/)?.[1], github.description, status);
    assert.equal(html.split('aria-label="View GitHub details"').length - 1, 1);
    assert.match(html, /aria-label="Manage GitHub">Manage<\/button>/);
    assert.ok(html.includes('aria-label="Connect Vercel"'));
    assert.doesNotMatch(html, /data-health|data-enable|data-reconnect|role="switch"|private error|checked at|407 ms|\d+ connected/);
  }
});

test("custom apps without a catalog entry never use the server error as a description", async (t) => {
  const custom = { name: "tickets", preset: null, status: "error", error: "private error" };
  t.mock.method(client, "overview", async () => ({ presets: [], connectors: [custom] }));
  await change(async () => {});
  const html = renderToStaticMarkup(createElement(ConnectorsPage, { initial: "All" }));
  assert.match(html, /<b>tickets<\/b><small>Custom MCP server<\/small>/);
  assert.match(html, /aria-label="Manage tickets"/);
  assert.doesNotMatch(html, /private error|Reconnect/);
});
