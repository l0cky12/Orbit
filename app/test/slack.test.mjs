import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/");
globalThis.requestAnimationFrame = setImmediate;
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });

const { agentdSlack } = await load("/src/components/connectors/slack/client.ts");
const { sampleSlack } = await load("/src/components/connectors/slack/sample.ts");
const { SlackDetails, SlackRow } = await load("/src/components/connectors/slack/SlackSection.tsx");
const { TriggerForm, WorkspaceForm } = await load("/src/components/connectors/slack/SlackForms.tsx");
const { filterText, NEW_APP_URL, readTerms } = await load("/src/components/connectors/slack/words.ts");

const workspace = (more = {}) => ({ id: "T0ACME", name: "Acme", host: "acme.slack.com", mode: "socket", state: "connected", problem: null, lastEventAt: null, eventsPath: null, deliverTo: [], ...more });
const beta = workspace({ id: "T0BETA", name: "Beta", host: "beta.slack.com" });
const filter = { events: ["app_mention"], where: "anywhere", channels: ["#support"], senders: [], keywords: ["outage"], bots: false };
const trigger = { id: "t-1", name: "Support", workspace: "T0ACME", routine: "r-1", enabled: true, filter, recent: [] };
const overview = (more = {}) => ({ workspaces: [workspace(), beta], triggers: [trigger], routines: [{ id: "r-1", title: "Triage" }], deliveryProblem: null, ...more });
const render = (component, props) => renderToStaticMarkup(createElement(component, props));
const details = (more) => render(SlackDetails, { overview: overview(more) });
const count = (text, part) => text.split(part).length - 1;

test("the Slack row offers Connect first, then Manage without workspace names or health", () => {
  const empty = render(SlackRow, { overview: overview({ workspaces: [] }) });
  assert.match(empty, /<svg[^>]*viewBox="0 0 122.8 122.8"/);
  assert.match(empty, /aria-label="Connect Slack"/);
  assert.doesNotMatch(empty, /connector-badge/);
  const both = render(SlackRow, { overview: overview() });
  assert.doesNotMatch(both, /Acme|Beta/);
  assert.match(both, /aria-label="Manage Slack"/);
  const broken = render(SlackRow, { overview: overview({ workspaces: [workspace(), { ...beta, state: "problem", problem: "This token was revoked in Slack." }] }) });
  assert.match(broken, /aria-label="Manage Slack"/);
  assert.doesNotMatch(both + broken, /connector-badge|data-health/);
  assert.doesNotMatch(broken, /Beta|revoked/);
});

test("each workspace has its own health, Remove and delivery list, below them is a way to add another", () => {
  const markup = details({ workspaces: [workspace({ deliverTo: [{ id: "C1", name: "daily" }] }), { ...beta, state: "connecting" }] });
  assert.equal(count(markup, "data-slack-remove="), 2);
  assert.match(markup, /data-health="connected">Connected/);
  assert.match(markup, /data-health="connecting">Connecting/);
  assert.match(markup, /#daily/);
  assert.match(markup, /\+ Add another workspace/);
  assert.doesNotMatch(markup, /Request URL/);
});

test("the Events API shows the path for the request URL until Slack calls it", () => {
  const markup = details({ workspaces: [workspace({ mode: "events", state: "waiting", eventsPath: "/slack/events" })] });
  assert.match(markup, /Waiting for Slack/);
  assert.match(markup, /<code>\/slack\/events<\/code>/);
});

test("a trigger says what it takes, what it runs and what happened last", () => {
  assert.match(details(), /Mentions of the app in #support with &quot;outage&quot;/);
  assert.match(details(), /Runs Triage/);
  assert.match(details(), /No event has matched yet/);
  const recent = [{ at: "2026-05-01T09:00:00.000Z", state: "waiting", type: "app_mention", place: "#support", sender: "ana" }];
  assert.match(details({ triggers: [{ ...trigger, recent }] }), /Waiting to run at .*, from ana in #support/);
  assert.match(details({ routines: [] }), /Its routine was deleted/);
  assert.match(details({ routines: [] }), /data-slack-new-trigger[^>]*disabled/);
  assert.doesNotMatch(details({ workspaces: [] }), /data-slack-new-trigger/);
});

test("a problem with a delivery is an alert that says only what agentd said", () => {
  assert.match(details({ deliveryProblem: "Skydocked stopped while it posted." }), /role="alert">Skydocked stopped while it posted\.<\/p>/);
});

test("the form hides what is typed and asks only for the secret of its mode", () => {
  const socket = render(WorkspaceForm, {});
  assert.match(socket, /name="botToken"/);
  assert.match(socket, /name="appToken"/);
  assert.doesNotMatch(socket, /name="signingSecret"/);
  const events = render(WorkspaceForm, { mode: "events" });
  assert.match(events, /name="signingSecret"/);
  assert.doesNotMatch(events, /name="appToken"/);
  assert.equal(count(socket, 'type="password"'), 2);
});

test("the link that creates the app asks for the events and permissions that Skydocked uses", () => {
  const manifest = JSON.parse(new URL(NEW_APP_URL).searchParams.get("manifest_json"));
  assert.equal(manifest.settings.socket_mode_enabled, true);
  for (const event of ["app_mention", "message.im", "message.channels", "reaction_added"]) assert.ok(manifest.settings.event_subscriptions.bot_events.includes(event));
  for (const scope of ["chat:write", "channels:history", "im:write", "users:read"]) assert.ok(manifest.oauth_config.scopes.bot.includes(scope));
});

test("the trigger form starts from the trigger it edits", () => {
  const markup = render(TriggerForm, { overview: overview(), trigger });
  assert.match(markup, /name="name"[^>]*value="Support"/);
  assert.match(markup, /name="channels"[^>]*value="#support"/);
  assert.match(markup, /value="app_mention"[^>]*checked|checked=""[^>]*value="app_mention"/);
  assert.doesNotMatch(render(TriggerForm, { overview: overview(), trigger: { ...trigger, filter: { ...filter, where: "dms" } } }), /name="channels"/);
});

test("a filter reads as one sentence, and a list takes commas and lines", () => {
  assert.equal(filterText({ events: ["message", "reaction_added"], where: "dms", channels: [], senders: ["@ana"], keywords: ["a", "b"], bots: true }), 'Messages, Reactions in direct messages from @ana with "a" or "b" also of bots');
  assert.deepEqual(readTerms(" #a, b\n\n c ,"), ["#a", "b", "c"]);
});

test("each action calls its agentd route, and an error of agentd reaches the form", async () => {
  const calls = [];
  const client = agentdSlack(async (path, { method, body }) => {
    calls.push([method, path, body && JSON.parse(body)]);
    return Response.json(overview());
  });
  const draft = { name: "Support", workspace: "T0ACME", routine: "r-1", filter };
  await client.overview();
  await client.connect({ mode: "socket", botToken: "b", appToken: "a" });
  await client.setDelivery("T0ACME", ["#daily"]);
  await client.addTrigger(draft);
  await client.updateTrigger("t-1", { enabled: false });
  await client.removeTrigger("t-1");
  await client.remove("T0ACME");
  assert.deepEqual(calls, [
    ["GET", "/v1/slack", undefined],
    ["POST", "/v1/slack/workspaces", { mode: "socket", botToken: "b", appToken: "a" }],
    ["PUT", "/v1/slack/workspaces/T0ACME/delivery", { channels: ["#daily"] }],
    ["POST", "/v1/slack/triggers", draft],
    ["PATCH", "/v1/slack/triggers/t-1", { enabled: false }],
    ["DELETE", "/v1/slack/triggers/t-1", undefined],
    ["DELETE", "/v1/slack/workspaces/T0ACME", undefined],
  ]);
  const refusing = agentdSlack(async () => Response.json({ error: "The bot token did not work." }, { status: 400 }));
  await assert.rejects(refusing.connect({ mode: "socket", botToken: "b", appToken: "a" }), /The bot token did not work/);
});

test("the simulated build adds a second workspace and drops the triggers of a removed one", async () => {
  const client = sampleSlack();
  for (const mode of ["socket", "events"]) await client.connect({ mode });
  const { workspaces, routines } = await client.overview();
  assert.deepEqual(workspaces.map(({ state }) => state), ["connected", "waiting"]);
  await client.addTrigger({ name: "Support", workspace: workspaces[0].id, routine: routines[0].id, filter });
  await client.remove(workspaces[0].id);
  const after = await client.overview();
  assert.deepEqual([after.workspaces.length, after.triggers.length], [1, 0]);
});
