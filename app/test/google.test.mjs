import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/");
globalThis.requestAnimationFrame = setImmediate;
globalThis.window = globalThis;
globalThis.open = () => null;
globalThis.document = { body: {}, querySelectorAll: () => [], getElementById: () => ({}), addEventListener() {} };
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });

const { agentdGoogle, google } = await load("/src/components/connectors/google/client.ts");
const { sampleGoogle } = await load("/src/components/connectors/google/sample.ts");
const { GoogleAvailability, GoogleServiceRow } = await load("/src/components/connectors/google/GoogleSection.tsx");
const { cancelSignIn, changeGoogle, signIn } = await load("/src/components/connectors/google/state.ts");
const { withAccount } = await load("/src/components/routines/events/accounts.ts");

const ana = { id: "1001", email: "ana@example.com", nickname: "default", problem: null };
const bo = { id: "1002", email: "bo@example.com", problem: "Google ended this sign-in." };
const service = (id, label, accounts = []) => ({ id, label, description: `About ${label}`, accounts });
const overview = (more = {}) => ({ configured: true, services: [service("gmail", "Gmail", [ana, bo]), service("docs", "Google Docs", [ana]), service("sites", "Google Sites")], login: null, ...more });
const cardsOf = ({ configured, services, login }, detail = false) => Object.fromEntries(services.map(service => [
  service.id, renderToStaticMarkup(createElement(GoogleServiceRow, { service, login, detail, configured: service.configured ?? configured })),
]));
const count = (text, part) => text.split(part).length - 1;

test("added Google services keep their description and Manage, even during a failed or pending reconnect", () => {
  for (const state of [null, "failed", "pending"]) {
    const login = state && { service: "gmail", account: bo.id, state, error: "Login error", url: null };
    const { gmail, docs } = cardsOf(overview({ login }));
    assert.match(gmail, /About Gmail/);
    assert.match(gmail, /aria-label="Manage Gmail">Manage<\/button>/);
    assert.match(docs, /aria-label="Manage Google Docs">Manage<\/button>/);
    assert.doesNotMatch(gmail + docs, /@example|default|data-google-(rename|add|remove|reconnect|cancel)|connector-badge|Login error|Try again|Finish signing in/i);
  }
});

test("details mask text and action labels, preserve custom names and distinguish matching prefixes", () => {
  const first = { ...ana, email: "vernon.sample047@example.com" };
  const second = { ...bo, email: "vernon.work@example.com", nickname: "Work", problem: "Reconnect vernon.work@example.com" };
  const short = { id: "1003", email: "a@example.com", nickname: "A@example.com", problem: null };
  const render = accounts => cardsOf(overview({ services: [service("gmail", "Gmail", accounts)] }), true).gmail;
  const single = render([first]);
  assert.ok(single.includes("vernon*******@example.com · Default"));
  assert.doesNotMatch(single, /<small>default|vernon\.sample047/);
  for (const markup of [render([first, second, short]), render([second, first, short])]) {
    assert.ok(markup.includes("Edit nickname for vernon*******@example.com (1)"));
    assert.ok(markup.includes("Reconnect vernon*******@example.com (2)"));
    assert.ok(markup.includes("Work · Reconnect"));
    assert.ok(markup.includes("Remove *******@example.com"));
    assert.doesNotMatch(markup, /vernon\.|a@example|<small>default/i);
  }
});

test("a Google sign-in error hides the unexpected address in Apps and masks it in details", () => {
  const login = { service: "gmail", account: ana.id, state: "failed", error: "You signed in as another@example.com, which is a different account. Nothing changed." };
  const view = overview({ login });
  assert.doesNotMatch(cardsOf(view).gmail, /@example/);
  assert.ok(cardsOf(view, true).gmail.includes("anothe*******@example.com, which is a different account"));
});

test("each service lists its own accounts, with Remove and a way to add another", () => {
  const { gmail, docs, sites } = cardsOf(overview(), true);
  assert.equal(count(gmail, "data-google-remove"), 2);
  assert.equal(count(docs, "data-google-remove"), 1);
  assert.doesNotMatch(docs, /data-google-remove="1002"/);
  for (const card of [gmail, docs]) assert.match(card, /\+ Add another account/);
  assert.match(sites, /data-google-connect="sites"/);
  assert.doesNotMatch(sites, /Add another account|data-google-remove/);
});

test("each Google app shows its default and connection status", () => {
  const { gmail, docs } = cardsOf(overview(), true);
  assert.ok(gmail.includes("an*******@example.com · Default"));
  assert.equal(count(gmail, 'data-account-state="connected">Connected'), 1);
  assert.equal(count(gmail, "Make default"), 1);
  assert.match(gmail, /data-google-default="1002"/);
  assert.ok(docs.includes("an*******@example.com · Default"));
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
  const reconnect = cardsOf(overview({ login: { ...login, account: bo.id, url: null } }), true).gmail;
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
  const { gmail, docs } = cardsOf(overview(), true);
  assert.equal(count(gmail, "data-google-reconnect"), 1);
  assert.match(gmail, /data-google-reconnect="1002"/);
  assert.match(gmail, /Google ended this sign-in\./);
  assert.doesNotMatch(gmail, /role="alert"/);
  assert.doesNotMatch(docs, /data-google-reconnect/);
});

test("a sign-in that waits or failed shows in its own service", () => {
  const login = { service: "docs", account: null, state: "pending", url: "https://accounts.google.com/x", error: null };
  const view = { services: [service("docs", "Google Docs"), service("gmail", "Gmail")] };
  const waiting = cardsOf(overview({ ...view, login }));
  assert.match(waiting.docs, /Finish signing in with Google in your browser/);
  assert.match(waiting.docs, /href="https:\/\/accounts\.google\.com\/x"/);
  assert.doesNotMatch(waiting.gmail, /Finish signing in/);
  const failed = cardsOf(overview({ ...view, login: { ...login, state: "failed", url: null, error: "The sign-in was cancelled" } }));
  assert.match(failed.docs, /role="alert">The sign-in was cancelled/);
});

test("without an OAuth client nothing can be connected, and no field asks for one", () => {
  const view = overview({ configured: false, services: [service("gmail", "Gmail")] });
  const markup = renderToStaticMarkup(createElement(GoogleAvailability, { overview: view })) + cardsOf(view).gmail;
  assert.match(markup, /Google sign-in isn&#x27;t included in this build of Skydocked\. Check for an update\./);
  assert.match(markup, /data-google-connect="gmail"[^>]*disabled/);
  assert.doesNotMatch(markup, /<input|agentd|OAuth|docs\//);
});

test("each action calls its agentd route, and a sign-in opens the browser once", async () => {
  const calls = [];
  const opened = [];
  const page = "https://accounts.google.com/o/oauth2/v2/auth";
  const client = agentdGoogle(
    async (path, { method, body }) => {
      calls.push([method, path, body && JSON.parse(body)]);
      return Response.json(overview({ login: method === "POST" && /login(\/code)?$/.test(path) ? { url: page } : null }));
    },
    (url) => opened.push(url),
  );
  await client.overview();
  await client.startLogin("gmail", "first");
  await client.startLogin("gmail", "second", "1002");
  await client.finishLogin("http://127.0.0.1:7777/callback?code=1");
  await client.cancelLogin("second");
  await client.startLogin("tasks", "third");
  await client.rename("1002", "work");
  await client.setDefault("gmail", "1002");
  await client.setDefault("tasks", "1001");
  await client.remove("gmail", "1002");
  assert.deepEqual(calls, [
    ["GET", "/v1/google", undefined],
    ["POST", "/v1/google/login", { service: "gmail", attempt: "first" }],
    ["POST", "/v1/google/login", { service: "gmail", attempt: "second", account: "1002" }],
    ["POST", "/v1/google/login/code", { callbackUrl: "http://127.0.0.1:7777/callback?code=1" }],
    ["POST", "/v1/google/login/cancel", { attempt: "second" }],
    ["POST", "/v1/google/login", { service: "tasks", attempt: "third" }],
    ["PUT", "/v1/google/accounts/1002/nickname", { nickname: "work" }],
    ["PUT", "/v1/google/gmail/default", { account: "1002" }],
    ["PUT", "/v1/google/tasks/default", { account: "1001" }],
    ["DELETE", "/v1/google/gmail/accounts/1002", undefined],
  ]);
  assert.deepEqual(opened, [page, page, page, page]);
});

test("a blocked browser still leaves the sign-in link available for retry or cancellation", async (t) => {
  const pending = overview({ login: { service: "gmail", attempt: "blocked", state: "pending", account: null, error: null, url: "https://accounts.google.com/oauth" } });
  t.mock.method(window, "open", () => null);
  const client = agentdGoogle(async (path) => Response.json(path.endsWith("/cancel") ? overview() : pending));
  await assert.rejects(client.startLogin("gmail", "blocked"), /Could not open your browser/);
  const { gmail } = cardsOf(await client.overview(), true);
  assert.match(gmail, /href="https:\/\/accounts\.google\.com\/oauth"/);
  assert.match(gmail, /data-google-cancel/);
  assert.equal((await client.cancelLogin("blocked")).login, null);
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
