import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/");
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.requestAnimationFrame = setImmediate;
const { agentdCloud, client } = await load("/src/components/cloud-subscription/client.ts");
const { canRestart, newBoxName, noteOfPlan, quotaOf, whyNoBox } = await load("/src/components/cloud-subscription/words.ts");
const { CloudPage } = await load("/src/components/cloud-subscription/CloudPage.tsx");
const { act, refresh } = await load("/src/components/cloud-subscription/state.ts");

const plans = [
  { id: "starter", name: "Starter", boxes: 1 },
  { id: "pro", name: "Pro", boxes: 3 },
  { id: "team", name: "Team", boxes: 10 },
];
const box = (number, status = "running") => ({ id: `b${number}`, name: `Box ${number}`, status, createdAt: "2026-12-25T10:00:00.000Z" });
const account = (more = {}) => ({ email: "ada@example.com", plan: "pro", standing: "good", quota: 3, endsAt: null, plans, boxes: [box(1)], ...more });
const signedIn = (more) => ({ state: "signed_in", account: account(more) });

async function pageOf(view) {
  client.view = async () => view;
  await refresh();
  return renderToStaticMarkup(createElement(CloudPage));
}
const buttonOf = (html, action) => new RegExp(`<button[^>]*data-action="${action}"[^>]*>`).exec(html)?.[0];

test("a computer without a Skydocked Cloud says how to set it up, and asks for no password", async () => {
  const html = await pageOf({ state: "not_configured" });
  assert.match(html, /cloudUrl/);
  assert.doesNotMatch(html, /password"/);
});

test("signed out, the page asks for the email address and the password", async () => {
  const html = await pageOf({ state: "signed_out" });
  assert.match(html, /type="email"/);
  assert.match(html, /type="password"/);
  assert.match(html, /Sign in/);
});

test("without a plan, the page offers each plan with its number of boxes, and no box", async () => {
  const html = await pageOf(signedIn({ plan: null, standing: "none", quota: 0, boxes: [] }));
  assert.match(html, /Choose a plan/);
  for (const text of ["1 box that stays on", "3 boxes that stay on", "10 boxes that stay on"]) assert.match(html, new RegExp(text));
  assert.equal(buttonOf(html, "cloud-create"), undefined);
});

test("with a plan, the page shows the quota, an upgrade and the boxes", async () => {
  const html = await pageOf(signedIn());
  assert.match(html, /1 \/ 3 boxes/);
  assert.match(html, /role="meter"[^>]*aria-valuemax="3"[^>]*aria-valuenow="1"/);
  assert.ok(buttonOf(html, "cloud-upgrade"));
  assert.match(html, /data-open-box="b1"/);
  assert.doesNotMatch(buttonOf(html, "cloud-create"), /disabled/);
});

test("a full plan offers no new box and names the plan that has room", async () => {
  const html = await pageOf(signedIn({ boxes: [box(1), box(2), box(3, "provisioning")] }));
  assert.match(html, /3 \/ 3 boxes/);
  assert.match(html, /Team has room for 10 boxes/);
  assert.match(buttonOf(html, "cloud-create"), /disabled/);
  assert.equal(whyNoBox(account({ plan: "team", quota: 1 })), "Your plan is full. Pro has room for 3 boxes.");
  assert.equal(buttonOf(await pageOf(signedIn({ plan: "team", quota: 10 })), "cloud-upgrade"), undefined);
});

test("a failed payment asks for a new card, and stops new boxes only", async () => {
  const html = await pageOf(signedIn({ standing: "past_due" }));
  assert.match(html, /Your last payment failed/);
  assert.match(buttonOf(html, "cloud-create"), /disabled/);
  assert.match(html, /data-open-box="b1"/);
});

test("a failed creation waits for payment while existing boxes can restart", async () => {
  const waiting = { ...box(1, "failed"), paymentDue: true };
  assert.equal(canRestart(waiting), false);
  assert.equal(canRestart(box(2, "failed")), true);
  assert.equal(canRestart(box(3)), true);
  const html = await pageOf(signedIn({ standing: "past_due", boxes: [waiting] }));
  assert.match(html, /Payment due/);
  assert.doesNotMatch(html, /Trying again/);
});

test("an ended plan shows paused boxes that cannot be opened, and the plans to choose from", async () => {
  const html = await pageOf(signedIn({ standing: "ended", quota: 0, boxes: [box(1, "suspended")] }));
  assert.match(html, /Your plan has ended/);
  assert.match(html, /Paused/);
  assert.match(html, /Its files are kept/);
  assert.doesNotMatch(html, /data-open-box/);
  assert.match(html, /data-plan="starter"/);
});

test("an unpaid plan leads to the open invoice, and not to a second plan", async () => {
  const html = await pageOf(signedIn({ standing: "on_hold", quota: 0, boxes: [box(1, "suspended")] }));
  assert.match(html, /on hold until you pay its open invoice/);
  assert.ok(buttonOf(html, "cloud-billing"));
  assert.doesNotMatch(html, /data-plan="|role="meter"|data-action="cloud-create"/);
});

test("a status and a plan that this Skydocked does not know still show", async () => {
  const html = await pageOf(signedIn({ plan: "enterprise", boxes: [box(1, "a_status_from_the_future")] }));
  assert.match(html, /Your plan/);
  assert.match(html, /Changing/);
});

test("a plan that ends says when", () => {
  assert.match(noteOfPlan(account({ endsAt: "2027-01-15T12:00:00.000Z" })), /^Ends on .*2027/);
});

test("a new box gets the first free name", () => {
  assert.equal(newBoxName([box(1), box(3)]), "Box 2");
  assert.equal(quotaOf(account({ quota: 1 })), "1 / 1 box");
});

test("an action sends one request without a token, opens the page and shows the new state", async () => {
  const calls = [];
  const opened = [];
  const cloud = agentdCloud(
    async (path, { method, body, headers }) => {
      calls.push([method, path, JSON.parse(body), Object.keys(headers)]);
      return Response.json({ view: { state: "signed_out" }, open: "https://billing.example/session" });
    },
    (url) => opened.push(url),
  );
  assert.deepEqual(await cloud.act({ kind: "choose_plan", plan: "pro" }), { state: "signed_out" });
  assert.deepEqual(calls, [["POST", "/v1/cloud", { kind: "choose_plan", plan: "pro" }, ["content-type"]]]);
  assert.deepEqual(opened, ["https://billing.example/session"]);
});

test("a refused action keeps the page and shows the reason", async () => {
  await pageOf(signedIn());
  client.act = async () => Promise.reject(new Error("Your plan includes 3 boxes."));
  await act({ kind: "create_box", name: "Box 4" });
  const html = renderToStaticMarkup(createElement(CloudPage));
  assert.match(html, /role="alert">Your plan includes 3 boxes\./);
  assert.match(html, /1 \/ 3 boxes/);
  assert.match(await pageOf(signedIn()), /Your plan includes 3 boxes\./);
});

test("an answer from before an action does not undo it", async () => {
  await pageOf(signedIn());
  const old = Promise.withResolvers();
  client.view = () => old.promise;
  const poll = refresh();
  client.act = async () => signedIn({ boxes: [box(1), box(2, "provisioning")] });
  await act({ kind: "create_box", name: "Box 2" });
  old.resolve(signedIn());
  await poll;
  assert.match(renderToStaticMarkup(createElement(CloudPage)), /2 \/ 3 boxes/);
});

test("the box that Skydocked Home runs on cannot be opened or deleted from the plan page", async () => {
  const reserved = { ...box(2), isHome: true };
  const html = await pageOf(signedIn({ boxes: [box(1), reserved] }));
  assert.match(html, /data-open-box="b1"/);
  assert.doesNotMatch(html, /data-open-box="b2"/);
  assert.match(html, /Skydocked Home runs on this box/);
  assert.match(whyNoBox(account({ quota: 1, boxes: [reserved], plan: "starter" })), /Skydocked Home uses one box\. Pro has room for 3 boxes/);

  const sent = [];
  client.act = async (action) => { sent.push(action); return signedIn({ boxes: [box(1), reserved] }); };
  for (const kind of ["open_box", "delete_box"]) await act({ kind, id: "b2" });
  assert.deepEqual(sent, []);
  await act({ kind: "restart_box", id: "b2" });
  assert.deepEqual(sent.map(({ kind }) => kind), ["restart_box"]);
  await refresh();
  await act({ kind: "delete_box", id: "b1" });
  assert.deepEqual(sent.map(({ kind }) => kind), ["restart_box", "delete_box"]);
});

test("a pending Create disables More and reports stale Restart and Delete actions", async () => {
  const view = signedIn({ boxes: [box(1), box(2)] });
  await pageOf(view);
  const pending = Promise.withResolvers();
  const sent = [];
  client.act = async (action) => {
    sent.push(action);
    if (action.kind === "create_box") await pending.promise;
    return view;
  };
  const more = () => renderToStaticMarkup(createElement(CloudPage)).match(/<button[^>]*aria-label="More for Box 2"[^>]*>/)?.[0];
  const create = { kind: "create_box", name: "Box 3" };
  const restart = { kind: "restart_box", id: "b2" };
  const remove = { kind: "delete_box", id: "b2" };
  const creating = act(create);
  assert.match(more(), /disabled/);
  for (const action of [restart, remove]) {
    await act(action);
    assert.match(renderToStaticMarkup(createElement(CloudPage)), /role="alert">[^<]*in progress/);
  }
  assert.deepEqual(sent, [create]);
  pending.resolve();
  await creating;
  assert.doesNotMatch(more(), /disabled/);
  await act(restart);
  await act(remove);
  assert.deepEqual(sent, [create, restart, remove]);
});
