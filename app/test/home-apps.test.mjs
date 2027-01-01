import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "./vite.mjs";

const HOME_PAGE = "http://skydocked.test/?agentd";
globalThis.location = new URL(HOME_PAGE);
globalThis.requestAnimationFrame = setImmediate;
globalThis.window = globalThis;
globalThis.open = () => null;
globalThis.document = { body: {}, querySelectorAll: () => [], getElementById: () => ({}), addEventListener() {} };
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });

const { ConnectorsPage } = await load("/src/components/connectors/ConnectorsPage.tsx");
const { ConnectorDetail } = await load("/src/components/connectors/ConnectorDetail.tsx");
const { change } = await load("/src/components/connectors/state.ts");
const { changeGoogle, finishSignIn } = await load("/src/components/connectors/google/state.ts");
const { changeSlack } = await load("/src/components/connectors/slack/state.ts");

const preset = (id, label, more = {}) => ({ id, label, description: `About ${label}`, category: "Developer tools", setup: "Sign in.", setupUrl: "https://example.com", fields: [], cli: null, ...more });
const connectors = {
  redirectUrl: "http://127.0.0.1:7777/oauth/callback",
  presets: [
    preset("github", "GitHub", { fields: [{ name: "token", label: "Token", secret: true }], cli: { program: "gh", command: "gh auth login" } }),
    preset("gitlab", "GitLab"), preset("vercel", "Vercel"), preset("tailscale", "Tailscale"),
  ],
  connectors: [],
};
const gmail = { id: "gmail", label: "Gmail", description: "About Gmail", accounts: [] };
const google = { configured: true, services: [gmail], login: null };
const slack = { workspaces: [], triggers: [], requestPath: "/slack" };
const tooOld = { status: 404, body: { error: "No such Home endpoint." } };
const ok = (body) => ({ status: 200, body });

let answers;
let sent;
beforeEach(() => {
  answers = { "GET /v1/connectors": ok({ ...connectors, viaHome: true }), "GET /v1/google": ok(google), "GET /v1/slack": ok(slack) };
  sent = [];
});
globalThis.fetch = async (path, { method, body }) => {
  sent.push([method, path, body && JSON.parse(body)]);
  const { status, body: answer } = answers[`${method} ${path}`] ?? tooOld;
  return Response.json(answer, { status });
};

async function page() {
  await Promise.all([change(async () => {}), changeGoogle(async () => {}), changeSlack(async () => {})]);
  return renderToStaticMarkup(createElement(ConnectorsPage, { initial: "All" }));
}
const alerts = (html) => [...html.matchAll(/role="alert">(.*?)<\/p>/g)].map(([, text]) => text);

test("an older Home gets one message that says what to do, and no action that it refuses", async () => {
  answers = {};
  const html = await page();
  assert.deepEqual(alerts(html), ["This Home runs an older version of Skydocked. Update it to connect apps."]);
  assert.doesNotMatch(html, /No such Home endpoint|Add a custom app|Loading apps/);
  assert.match(html, /aria-label="Connect Obsidian"/);
});

test("a change that an older Home refuses says the same", async () => {
  answers = {};
  await assert.rejects(change((client) => client.add({ preset: "linear", values: {} })), /^Error: This Home runs an older version of Skydocked\. Update it to connect apps\.$/);
});

test("Home lists every app without the actions that it refuses", async () => {
  const html = await page();
  for (const label of ["Sign in with GitHub|Connect GitHub", "Connect GitLab", "Connect Vercel", "Connect Tailscale", "Connect Gmail", "Connect Obsidian"]) assert.match(html, new RegExp(`aria-label="(${label})"`));
  assert.match(html, /<b>Slack<\/b>/);
  assert.deepEqual(alerts(html), []);
  assert.doesNotMatch(html, /Add a custom app/);
  const detail = () => renderToStaticMarkup(createElement(ConnectorDetail, { presetId: "github", openCustom() {} }));
  assert.doesNotMatch(detail(), /Command-line sign-in/);

  answers["GET /v1/connectors"] = ok(connectors);
  assert.match(await page(), /Add a custom app/);
  assert.match(detail(), /Command-line sign-in/);
});

test("a service that fails leaves the two that work on the page", async () => {
  answers["GET /v1/google"] = { status: 502, body: { error: "Google did not answer." } };
  const html = await page();
  assert.deepEqual(alerts(html), ["Google did not answer."]);
  assert.match(html, /aria-label="Connect GitLab"/);
  assert.match(html, /<b>Slack<\/b>/);
});

test("a Google sign-in through Home takes the address of a page that did not load", async (t) => {
  const login = { service: "gmail", attempt: "one", account: null, state: "pending", url: "https://accounts.google.com/x", error: null };
  answers["GET /v1/google"] = ok({ ...google, login });
  assert.match(await page(), /Did the last page not load\? Paste its address here/);

  const callbackUrl = "http://127.0.0.1:7777/callback?code=1&state=2";
  const consent = "https://accounts.google.com/y";
  const opened = [];
  t.mock.method(window, "open", () => ({ location: { replace: (url) => opened.push(url) } }));
  answers["POST /v1/google/login/code"] = ok({ ...google, login: { ...login, url: consent } });
  await finishSignIn(callbackUrl);
  assert.deepEqual(sent.find(([method]) => method === "POST"), ["POST", "/v1/google/login/code", { callbackUrl }]);
  assert.deepEqual(opened, [consent]);

  answers["GET /v1/connectors"] = ok(connectors);
  assert.doesNotMatch(await page(), /Did the last page not load/);
});
