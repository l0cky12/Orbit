import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://orbit.test/");
globalThis.requestAnimationFrame = setImmediate;
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });

const { agentdGoogle } = await load("/src/components/connectors/google/client.ts");
const { sampleGoogle } = await load("/src/components/connectors/google/sample.ts");
const { GoogleServices } = await load("/src/components/connectors/google/GoogleSection.tsx");

const ana = { id: "1001", email: "ana@example.com", problem: null };
const bo = { id: "1002", email: "bo@example.com", problem: "Google ended this sign-in." };
const service = (id, label, accounts = []) => ({ id, label, description: `About ${label}`, accounts });
const overview = (more = {}) => ({ configured: true, services: [service("gmail", "Gmail", [ana, bo]), service("docs", "Google Docs", [ana]), service("sites", "Google Sites")], login: null, ...more });
const cardsOf = (view) => {
  const [, ...cards] = renderToStaticMarkup(createElement(GoogleServices, { overview: view })).split('data-google-service="');
  return Object.fromEntries(cards.map((card) => [card.slice(0, card.indexOf('"')), card]));
};
const count = (text, part) => text.split(part).length - 1;

test("each service lists its own accounts, with Remove and a way to add another", () => {
  const { gmail, docs, sites } = cardsOf(overview());
  assert.equal(count(gmail, "data-google-remove"), 2);
  assert.equal(count(docs, "data-google-remove"), 1);
  assert.doesNotMatch(docs, /bo@example\.com/);
  for (const card of [gmail, docs]) assert.match(card, /\+ Add another account/);
  assert.match(sites, /data-google-connect="sites"/);
  assert.doesNotMatch(sites, /Add another account|data-google-remove/);
});

test("only an account that Google signed out shows Reconnect, and nothing calls it an alert", () => {
  const { gmail, docs } = cardsOf(overview());
  assert.equal(count(gmail, "data-google-reconnect"), 1);
  assert.match(gmail, /data-google-reconnect="1002"/);
  assert.match(gmail, /Google ended this sign-in\./);
  assert.doesNotMatch(gmail, /role="alert"/);
  assert.doesNotMatch(docs, /data-google-reconnect/);
});

test("a sign-in that waits or failed shows in its own service", () => {
  const login = { service: "docs", account: null, state: "pending", url: "https://accounts.google.com/x", error: null };
  const waiting = cardsOf(overview({ login }));
  assert.match(waiting.docs, /Finish signing in with Google in your browser/);
  assert.match(waiting.docs, /href="https:\/\/accounts\.google\.com\/x"/);
  assert.doesNotMatch(waiting.gmail, /Finish signing in/);
  const failed = cardsOf(overview({ login: { ...login, state: "failed", url: null, error: "The sign-in was cancelled" } }));
  assert.match(failed.docs, /role="alert">The sign-in was cancelled/);
});

test("without an OAuth client nothing can be connected, and no field asks for one", () => {
  const markup = renderToStaticMarkup(createElement(GoogleServices, { overview: overview({ configured: false, services: [service("gmail", "Gmail")] }) }));
  assert.match(markup, /Google is not set up on this computer yet/);
  assert.match(markup, /data-google-connect="gmail"[^>]*disabled/);
  assert.doesNotMatch(markup, /<input/);
});

test("each action calls its agentd route, and a sign-in opens the browser once", async () => {
  const calls = [];
  const opened = [];
  const page = "https://accounts.google.com/o/oauth2/v2/auth";
  const client = agentdGoogle(
    async (path, { method, body }) => {
      calls.push([method, path, body && JSON.parse(body)]);
      return Response.json(overview({ login: method === "POST" && path.endsWith("login") ? { url: page } : null }));
    },
    (url) => opened.push(url),
  );
  await client.overview();
  await client.startLogin("gmail");
  await client.startLogin("gmail", "1002");
  await client.cancelLogin();
  await client.remove("gmail", "1002");
  assert.deepEqual(calls, [
    ["GET", "/v1/google", undefined],
    ["POST", "/v1/google/login", { service: "gmail" }],
    ["POST", "/v1/google/login", { service: "gmail", account: "1002" }],
    ["POST", "/v1/google/login/cancel", {}],
    ["DELETE", "/v1/google/gmail/accounts/1002", undefined],
  ]);
  assert.deepEqual(opened, [page, page]);
});

test("the simulated build adds a second account to one service only", async () => {
  const client = sampleGoogle({ signInMs: 0 });
  const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
  for (let round = 0; round < 2; round++) {
    await client.startLogin("gmail");
    await settled();
  }
  const [gmail, calendar] = (await client.overview()).services;
  assert.deepEqual([gmail.accounts.length, calendar.accounts.length], [2, 0]);
});

test("a packaged Gmail client leaves the other Google services off", () => {
  const cards = cardsOf(overview({ services: [{ ...service("gmail", "Gmail"), configured: true }, { ...service("docs", "Google Docs"), configured: false }] }));
  assert.doesNotMatch(cards.gmail, /disabled/);
  assert.match(cards.docs, /data-google-connect="docs"[^>]*disabled/);
});
