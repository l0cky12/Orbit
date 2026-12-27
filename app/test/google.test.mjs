import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://orbit.test/");
globalThis.requestAnimationFrame = setImmediate;
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });

const { agentdGoogle, google } = await load("/src/components/connectors/google/client.ts");
const { sampleGoogle } = await load("/src/components/connectors/google/sample.ts");
const { GoogleServices } = await load("/src/components/connectors/google/GoogleSection.tsx");
const { cancelSignIn, changeGoogle, signIn } = await load("/src/components/connectors/google/state.ts");
const { withAccount } = await load("/src/components/routines/events/accounts.ts");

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

test("each Google app shows its default and connection status", () => {
  const { gmail, docs } = cardsOf(overview());
  assert.match(gmail, /ana@example\.com · Default/);
  assert.equal(count(gmail, 'data-account-state="connected">Connected'), 1);
  assert.equal(count(gmail, "Make default"), 1);
  assert.match(gmail, /data-google-default="1002"/);
  assert.match(docs, /ana@example\.com · Default/);
  assert.match(docs, /data-account-state="connected">Connected/);
  assert.doesNotMatch(docs, /Make default/);
});

test("a pending Gmail connection replaces Connect and blocks competing sign-ins", () => {
  const login = { service: "gmail", account: null, state: "pending", url: "https://accounts.google.com/x", error: null };
  const { gmail, docs } = cardsOf(overview({ services: [service("gmail", "Gmail"), service("docs", "Docs")], login }));
  assert.match(gmail, /Connecting\.\.\./);
  assert.match(gmail, /href="https:\/\/accounts\.google\.com\/x"[^>]*>Open the page/);
  assert.match(gmail, /data-google-cancel/);
  assert.doesNotMatch(gmail, /data-google-connect/);
  assert.match(docs, /data-google-connect="docs"[^>]*disabled/);
  const reconnect = cardsOf(overview({ login: { ...login, account: bo.id, url: null } })).gmail;
  assert.equal(count(reconnect, "Connecting..."), 1);
  assert.doesNotMatch(reconnect, /Open the page|data-google-reconnect|data-google-remove="1002"/);
  assert.match(reconnect, /data-google-add="gmail"[^>]*disabled/);
});

test("Cancel during startup waits for its own attempt and a second click opens no other page", async (t) => {
  const opening = Promise.withResolvers();
  const starts = t.mock.method(google, "startLogin", () => opening.promise);
  const cancels = t.mock.method(google, "cancelLogin", async () => overview());
  await changeGoogle((client) => client.overview());
  signIn("gmail");
  signIn("docs");
  assert.equal(starts.mock.callCount(), 1);
  const [service, attempt] = starts.mock.calls[0].arguments;
  assert.equal(service, "gmail");
  const login = { service, attempt, state: "pending", account: null, url: null, error: null };
  const cancelled = cancelSignIn(login);
  opening.resolve(overview({ login }));
  await cancelled;
  assert.deepEqual(cancels.mock.calls.map((call) => call.arguments), [[attempt]]);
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
  await client.startLogin("gmail", "first");
  await client.startLogin("gmail", "second", "1002");
  await client.cancelLogin("second");
  await client.startLogin("all", "third");
  await client.setDefault("gmail", "1002");
  await client.setDefault("tasks", "1001");
  await client.remove("gmail", "1002");
  assert.deepEqual(calls, [
    ["GET", "/v1/google", undefined],
    ["POST", "/v1/google/login", { service: "gmail", attempt: "first" }],
    ["POST", "/v1/google/login", { service: "gmail", attempt: "second", account: "1002" }],
    ["POST", "/v1/google/login/cancel", { attempt: "second" }],
    ["POST", "/v1/google/login", { service: "all", attempt: "third" }],
    ["PUT", "/v1/google/gmail/default", { account: "1002" }],
    ["PUT", "/v1/google/tasks/default", { account: "1001" }],
    ["DELETE", "/v1/google/gmail/accounts/1002", undefined],
  ]);
  assert.deepEqual(opened, [page, page, page]);
});

test("new Gmail routines use the selected default and existing routines keep their own account", async () => {
  const client = sampleGoogle({ signInMs: 0 });
  const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
  for (let round = 0; round < 2; round++) {
    await client.startLogin("gmail", String(round));
    await settled();
  }
  const [gmail, calendar] = (await client.setDefault("gmail", bo.id)).services;
  assert.equal(withAccount({ source: "gmail", account: "" }, gmail.accounts).account, bo.id);
  assert.equal(withAccount({ source: "gmail", account: ana.id }, gmail.accounts).account, ana.id);
  assert.deepEqual([gmail.accounts.length, calendar.accounts.length], [2, 0]);
});

test("a partially configured client leaves unavailable Google services off", () => {
  const cards = cardsOf(overview({ services: [{ ...service("gmail", "Gmail"), configured: true }, { ...service("docs", "Google Docs"), configured: false }] }));
  assert.doesNotMatch(cards.gmail, /disabled/);
  assert.match(cards.docs, /data-google-connect="docs"[^>]*disabled/);
});

test("a failed combined sign-in shows one error outside the account rows", () => {
  const login = { service: "all", state: "failed", account: null, url: null, error: "Google denied access." };
  const markup = renderToStaticMarkup(createElement(GoogleServices, { overview: overview({ login }) }));
  assert.equal(count(markup, 'role="alert">Google denied access.'), 1);
  assert.doesNotMatch(markup, /data-google-cancel/);
});
