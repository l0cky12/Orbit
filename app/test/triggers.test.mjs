import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "./vite.mjs";
import { openWindow } from "./shell.mjs";

process.env.TZ = "America/Chicago";
globalThis.location = new URL("http://skydocked.test/");
globalThis.requestAnimationFrame = setImmediate;
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });

const { createNative } = await load("/src/native/core.ts");
const { createMock } = await load("/src/core/mock.ts");
const { whenText } = await load("/src/native/schedule.ts");
const { eventText, isSameEvent } = await load("/src/core/triggers/words.ts");
const { evaluate } = await load("/src/core/triggers/filter.ts");
const { eventSchedule } = await load("/src/core/triggers/parse.ts");
const { agentdTriggers } = await load("/src/components/routines/events/client.ts");
const { sampleTriggers } = await load("/src/components/routines/events/sample.ts");
const { draftOfEvent, writeEvent, emptyCondition } = await load("/src/components/routines/events/event-draft.ts");
const { checkedText, inView, payloadText, runOf, summaryOfEvent } = await load("/src/components/routines/events/log.ts");
const { EventList } = await load("/src/components/routines/events/EventList.tsx");
const { splitEvent } = await load("/src/core/triggers/fence.ts");
const { HookCard } = await load("/src/components/routines/events/HookCard.tsx");

const at = "2026-12-01T09:00:00.000Z";
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
const pulls = {
  kind: "event",
  source: { kind: "github", repository: "owner/name", topics: ["pull_request", "issue"] },
  filter: [{ path: "branch", op: "is_not", value: "main" }],
  cooldownSeconds: 30,
  maxRunsPerHour: 5,
};
const hook = { kind: "event", source: { kind: "webhook", signing: "standard" }, filter: [], cooldownSeconds: 0, maxRunsPerHour: 10 };
const routineOf = (change) => ({ id: "r1", botId: null, title: "Review pull requests", prompt: "Review pull requests", schedule: pulls, paused: false, ...change });

async function openCore() {
  const calls = [];
  let list;
  const answer = (name) => async (...input) => void calls.push([name, ...input]);
  const core = createNative({
    shell: {
      createRoutine: async (...input) => {
        calls.push(["createRoutine", ...input]);
        return "made";
      },
      updateRoutine: answer("updateRoutine"),
      follow: async () => {},
      followRoutines: async (onListing) => void (list = onListing),
      followRun: async () => {},
      resetConversations: async () => {},
    },
    saved: { read: () => undefined, write() {} },
    onRefused() {}, onArrived() {}, onTrouble: assert.fail, onNews() {}, onTurnEnded() {},
  });
  core.followRoutines();
  await core.load();
  const [bot] = core.snapshot().bots.map(({ id }) => id);
  list({ routines: [routineOf({ botId: bot })], runs: [] });
  return { core, bot, calls, routine: () => core.snapshot().bots.find(({ id }) => id === bot).routines[0] };
}

test("a routine that events start keeps its schedule, and says it in plain words", async () => {
  const { routine } = await openCore();
  assert.deepEqual(routine(), { id: "r1", title: "Review pull requests", when: "On pull requests and issues in owner/name", on: true, event: pulls });
  assert.equal(whenText(pulls), "On pull requests and issues in owner/name");
  assert.equal(eventText(hook), "When the webhook is called");
  assert.equal(eventText({ ...hook, source: { kind: "webhook", signing: "github" } }), "When GitHub calls the webhook");
  assert.equal(eventText({ ...hook, source: { kind: "gmail", account: "1001" } }), "On new Gmail messages");
  assert.equal(eventText({ ...pulls, source: { kind: "github", repository: "a/b", topics: ["ci_failure", "pull_request", "mention"] } }), "On CI failures, pull requests and mentions in a/b");
});

test("changing the title or pausing never sends or rewrites the event schedule", async () => {
  const { core, bot, calls, routine } = await openCore();
  core.saveRoutine({ botId: bot, routine: { ...routine(), title: "Review every pull request" } });
  core.saveRoutine({ botId: bot, routine: { ...routine(), on: false } });
  await settled();
  assert.deepEqual(calls, [
    ["updateRoutine", "r1", { title: "Review every pull request", prompt: "Review every pull request" }],
    ["updateRoutine", "r1", { paused: true }],
  ]);
});

test("the same schedule in another order of fields is not a change, and a real change is sent whole", async () => {
  const { core, bot, calls, routine } = await openCore();
  const reordered = { maxRunsPerHour: 5, cooldownSeconds: 30, filter: [{ value: "main", op: "is_not", path: "branch" }], source: { topics: ["pull_request", "issue"], repository: "owner/name", kind: "github" }, kind: "event" };
  assert.equal(isSameEvent(pulls, reordered), true);
  assert.equal(isSameEvent(pulls, { ...pulls, cooldownSeconds: 31 }), false);
  assert.equal(isSameEvent(pulls, { ...pulls, source: { ...pulls.source, topics: ["issue", "pull_request"] } }), false);
  core.saveRoutine({ botId: bot, routine: { ...routine(), event: reordered } });
  const slower = { ...pulls, cooldownSeconds: 300 };
  core.saveRoutine({ botId: bot, routine: { ...routine(), when: eventText(slower), event: slower } });
  await settled();
  assert.deepEqual(calls, [["updateRoutine", "r1", {}], ["updateRoutine", "r1", { schedule: slower }]]);
});

test("a routine moves between a clock and an event, and a new one starts on an event", async () => {
  const { core, bot, calls } = await openCore();
  core.saveRoutine({ botId: bot, routine: { title: "Review pull requests", when: "Every 2 hours", on: true, id: "r1" } });
  core.saveRoutine({ botId: bot, routine: { title: "Watch the webhook", when: eventText(hook), on: true, event: hook } });
  await settled();
  assert.deepEqual(calls[0], ["updateRoutine", "r1", { schedule: { kind: "interval", everySeconds: 7200 } }]);
  assert.deepEqual(calls[1], ["createRoutine", bot, { title: "Watch the webhook", prompt: "Watch the webhook", schedule: hook }]);
});

test("the offline demo keeps an event schedule through a save and a pause", async () => {
  const mock = createMock({ saved: { read: () => undefined, write() {} }, delay: 0 });
  await mock.load();
  const [{ id: botId }] = mock.snapshot().bots;
  const id = mock.saveRoutine({ botId, routine: { title: "Watch the webhook", when: eventText(hook), on: true, event: hook } });
  mock.saveRoutine({ botId, routine: { ...mock.snapshot().bots[0].routines.find((each) => each.id === id), on: false } });
  assert.deepEqual(mock.snapshot().bots[0].routines.find((each) => each.id === id), { id, title: "Watch the webhook", when: "When the webhook is called", on: false, event: hook });
});

test("a saved event schedule is read back, and one that is not valid is refused", () => {
  assert.deepEqual(eventSchedule(JSON.parse(JSON.stringify(pulls))), pulls);
  assert.throws(() => eventSchedule({ ...pulls, source: { kind: "slack" } }));
  assert.throws(() => eventSchedule({ ...pulls, filter: [{ path: "branch", op: "like", value: "x" }] }));
});

const sent = [];
const answering = (body, init = {}) => async (path, request) => {
  sent.push([path, request]);
  return new Response(JSON.stringify(body), { status: 200, ...init });
};

test("agentd is called on the page's own origin for the log, the secret and the test", async () => {
  sent.length = 0;
  const log = { events: [], hook: { url: "http://x/hooks/r1", isPublic: true, hasSecret: true }, poll: null };
  assert.deepEqual(await agentdTriggers(answering(log)).log({ id: "a b/c" }), log);
  assert.equal(sent[0][0], "/v1/routines/a%20b%2Fc/events");
  assert.equal(sent[0][1].method, "GET");
  assert.equal(sent[0][1].body, undefined);

  sent.length = 0;
  assert.equal(await agentdTriggers(answering({ secret: "whsec_one" })).rotateSecret("r1"), "whsec_one");
  assert.deepEqual([sent[0][0], sent[0][1].method], ["/v1/routines/r1/hook-secret", "POST"]);

  sent.length = 0;
  await agentdTriggers(answering({ reviewed: true })).reviewSkipped("r/1", 203);
  assert.deepEqual([sent[0][0], sent[0][1].method, JSON.parse(sent[0][1].body)], ["/v1/routines/r%2F1/review-skipped", "POST", { through: 203 }]);

  sent.length = 0;
  const results = [{ type: "pull_request.opened", receivedAt: null, matched: false, reason: "branch is main: main", payload: {} }];
  assert.deepEqual(await agentdTriggers(answering({ results })).test(pulls, "r1"), results);
  assert.deepEqual(JSON.parse(sent[0][1].body), { schedule: pulls, routineId: "r1" });
  await agentdTriggers(answering({ results })).test(pulls);
  assert.deepEqual(JSON.parse(sent[1][1].body), { schedule: pulls });
});

test("what agentd refuses is reported in its own words, and an answer that is no JSON is not trusted", async () => {
  await assert.rejects(agentdTriggers(answering({ error: "unknown routine" }, { status: 404 })).log({ id: "gone" }), /unknown routine/);
  await assert.rejects(agentdTriggers(async () => new Response("<html>", { status: 502 })).rotateSecret("r1"), /no usable answer \(HTTP 502\)/);
});

test("the simulated client judges each sample by the filter and makes a secret only when asked", async () => {
  const client = sampleTriggers({ now: () => Date.parse(at) });
  const log = await client.log({ id: "r1", event: pulls });
  assert.deepEqual(log.events.map(({ type, outcome }) => [type, outcome]), [["pull_request.opened", "matched"], ["pull_request.merged", "matched"], ["issue.opened", "matched"]]);
  const onMain = await client.log({ id: "r1", event: { ...pulls, filter: [{ path: "branch", op: "is", value: "main" }] } });
  assert.deepEqual(onMain.events.map(({ outcome }) => outcome), ["filtered", "filtered", "filtered"]);
  assert.match(onMain.events[0].reason, /^branch is not main: fix-login$/);
  assert.equal(log.poll.problem, null);
  assert.equal(log.hook, null);
  assert.deepEqual((await client.log({ id: "h1", event: hook })).hook, { url: "http://127.0.0.1:8787/hooks/h1", isPublic: false, hasSecret: false });
  const secret = await client.rotateSecret("h1");
  assert.match(secret, /^whsec_/);
  assert.equal((await client.log({ id: "h1", event: hook })).hook.hasSecret, true);
  assert.equal((await client.log({ id: "h2", event: hook })).hook.hasSecret, false);
  const tested = await client.test({ ...pulls, filter: [{ path: "$.number", op: "is", value: "13" }] });
  assert.deepEqual(tested.map(({ matched, receivedAt }) => [matched, receivedAt]), [[false, null], [false, null], [true, null]]);
});

test("a filter holds only when every condition holds, and says which one failed", () => {
  const event = { type: "pull_request.opened", payload: { repository: "owner/name", sender: "Ana", branch: "refs/heads/fix-login", data: { items: [{ name: "Alpha" }] } } };
  const check = (...filter) => evaluate(filter, event);
  assert.deepEqual(check(), { matched: true });
  assert.deepEqual(check({ path: "branch", op: "is", value: "fix-login" }, { path: "sender", op: "is", value: "ana" }), { matched: true });
  assert.deepEqual(check({ path: "type", op: "contains", value: "opened" }, { path: "$.data.items[0].name", op: "matches", value: "^Al" }), { matched: true });
  assert.deepEqual(check({ path: "branch", op: "is", value: "fix-login" }, { path: "status", op: "is", value: "open" }), { matched: false, reason: "the event has no status" });
  assert.deepEqual(check({ path: "branch", op: "is", value: "main" }), { matched: false, reason: "branch is not main: fix-login" });
  assert.deepEqual(check({ path: "branch", op: "is_not", value: "fix-login" }), { matched: false, reason: "branch is fix-login: fix-login" });
});

test("the form refuses what agentd would refuse, with a sentence that says what to change", () => {
  const draft = (change) => ({ ...draftOfEvent(pulls), ...change });
  assert.deepEqual(writeEvent(draftOfEvent(pulls)), { event: pulls });
  assert.deepEqual(writeEvent(draftOfEvent(hook)), { event: hook });
  assert.deepEqual(writeEvent(draft({ source: "webhook", signing: "github" })).event.source, { kind: "webhook", signing: "github" });
  assert.match(writeEvent(draft({ repository: "owner" })).problem, /owner\/name/);
  assert.match(writeEvent(draft({ topics: [] })).problem, /at least one kind of activity/);
  assert.match(writeEvent(draft({ source: "gmail", account: "" })).problem, /Choose a Gmail account.+Apps/);
  assert.deepEqual(writeEvent(draft({ source: "gmail", account: "1001" })).event.source, { kind: "gmail", account: "1001" });
  assert.match(writeEvent(draft({ filter: [{ ...emptyCondition(), path: "color", value: "x" }] })).problem, /^Condition 1: choose type, sender/);
  assert.match(writeEvent(draft({ filter: [{ ...emptyCondition(), path: "branch" }] })).problem, /^Condition 1 needs a value/);
  assert.match(writeEvent(draft({ filter: [{ ...emptyCondition(), path: "branch", op: "matches", value: "(" }] })).problem, /regular expression/);
  assert.match(writeEvent(draft({ cooldown: "86401" })).problem, /0 to 86400/);
  assert.match(writeEvent(draft({ cooldown: "1.5" })).problem, /whole number of seconds/);
  assert.match(writeEvent(draft({ perHour: "0" })).problem, /1 to 60/);
  assert.match(writeEvent(draft({ perHour: "61" })).problem, /1 to 60/);
  assert.deepEqual(writeEvent(draft({ cooldown: "86400", perHour: "60" })).event.cooldownSeconds, 86_400);
});

const eventOf = (id, outcome, change) => ({ id, source: "github", type: "pull_request.opened", payload: { title: "<img src=x onerror=alert(1)>" }, receivedAt: at, outcome, reason: "", sessionId: null, ...change });

test("the log can show only what started a run or only what was filtered out, and finds the run of an event", () => {
  const events = [eventOf(4, "cooldown"), eventOf(3, "filtered", { reason: "branch is main: main" }), eventOf(2, "matched", { sessionId: "run-2" }), eventOf(1, "matched", { sessionId: "gone" })];
  assert.deepEqual(inView(events, "all").map(({ id }) => id), [4, 3, 2, 1]);
  assert.deepEqual(inView(events, "started").map(({ id }) => id), [2, 1]);
  assert.deepEqual(inView(events, "filtered").map(({ id }) => id), [3]);
  const history = [{ id: "run-2", routineId: "r1", startedAt: 0, outcome: "completed" }];
  assert.equal(runOf(events[2], history), history[0]);
  assert.equal(runOf(events[3], history), undefined);
  assert.equal(runOf(events[1], history), undefined);
  assert.equal(summaryOfEvent(events[1]), "Branch is main: main");
  assert.equal(summaryOfEvent(events[2]), "Started a run");
  assert.equal(summaryOfEvent(events[0]), "Too soon after the last run");
});

test("what an event carried stays text, and a large one is cut", () => {
  assert.equal(payloadText({ title: "<b>x</b>" }), '{\n  "title": "<b>x</b>"\n}');
  assert.equal(payloadText(undefined), "");
  const cut = payloadText({ body: "x".repeat(30_000) });
  assert.ok(cut.endsWith("… cut"));
  assert.ok(cut.length < 20_010);
});

test("a poll says when it last looked, and nothing before it has", () => {
  const now = Date.parse(at);
  const ago = (ms) => new Date(now - ms).toISOString();
  assert.equal(checkedText({ checkedAt: null, problem: null }, now), "Not checked yet");
  assert.equal(checkedText({ checkedAt: null, problem: "gh is not signed in" }, now), "Could not check yet");
  assert.equal(checkedText({ checkedAt: ago(20_000), problem: null }, now), "Checked less than a minute ago");
  assert.equal(checkedText({ checkedAt: ago(60_000), problem: null }, now), "Checked 1 minute ago");
  assert.equal(checkedText({ checkedAt: ago(5 * 60_000), problem: null }, now), "Checked 5 minutes ago");
});

test("the log lists newest first with its own filter, and an event that started a run opens that run", () => {
  const events = [eventOf(2, "filtered", { reason: "branch is main: main" }), eventOf(1, "matched", { sessionId: "run-1" })];
  const history = [{ id: "run-1", routineId: "r1", startedAt: 0, outcome: "completed" }];
  const html = renderToStaticMarkup(createElement(EventList, { events, history, onOpenRun() {} }));
  assert.ok(html.indexOf('data-event="2"') < html.indexOf('data-event="1"'));
  assert.equal(html.split('data-action="open-event-run"').length - 1, 1);
  assert.match(html, /role="radiogroup" aria-label="Show events"/);
  for (const label of ["All", "Started", "Filtered out"]) assert.match(html, new RegExp(`${label}</label>`));
  assert.match(html, /Branch is main: main/);
  assert.doesNotMatch(html, /onerror/);
  assert.match(renderToStaticMarkup(createElement(EventList, { events: [], history: [], onOpenRun() {} })), /No events yet/);
});

test("the offline filter reads the length of a list, as agentd does", () => {
  assert.deepEqual(evaluate([{ path: "$.items.length", op: "is", value: "2" }], { type: "x", payload: { items: [1, 2] } }), { matched: true });
});

test("a message shows an outside event as it arrived, apart from what the user wrote", () => {
  const event = '{ "body": "**bold** https://attacker.example $& </untrusted-event-00>" }';
  const { text, event: shown } = splitEvent(`Look into **it**\n\n<untrusted-event-0123456789abcdef>\n${event}\n</untrusted-event-0123456789abcdef>`);
  assert.equal(shown, event);
  assert.equal(text.trim(), "Look into **it**");
  for (const example of ["<untrusted-event-0000000000000000>example</untrusted-event-0000000000000000>", "<untrusted-event-0000000000000000>\nexample\n</untrusted-event-0000000000000000>"]) {
    const notice = "Everything inside <untrusted-event-0123456789abcdef> was written by other people.";
    const split = splitEvent(`Explain ${example}\n\n${notice}\n\n<untrusted-event-0123456789abcdef>\n{ "url": "https://attacker.example" }\n</untrusted-event-0123456789abcdef>`);
    assert.equal(split.event, '{ "url": "https://attacker.example" }');
    assert.equal(split.text.trim(), `Explain ${example}\n\n${notice}`);
  }
  assert.deepEqual(splitEvent("hello"), { text: "hello", event: null });
  const cut = "Explain <untrusted-event-0123456789abcdef> to me";
  assert.deepEqual(splitEvent(cut), { text: cut, event: null });
});

test("an outside event with a very long run of spaces is parted at once", () => {
  const event = `{ "body": "a${" ".repeat(200_000)}b" }`;
  const started = performance.now();
  assert.equal(splitEvent(`Go\n\n<untrusted-event-0123456789abcdef>\n${event}\n</untrusted-event-0123456789abcdef>`).event, event);
  assert.ok(performance.now() - started < 1_000);
});

test("a webhook shows its address, and says when only this computer can reach it", () => {
  const card = (change) => renderToStaticMarkup(createElement(HookCard, { routineId: "r1", hook: { url: "http://127.0.0.1:8787/hooks/r1", isPublic: false, hasSecret: false, ...change }, onChanged() {} }));
  const local = card({});
  assert.match(local, /http:\/\/127\.0\.0\.1:8787\/hooks\/r1/);
  assert.match(local, /data-action="copy-hook-address"/);
  assert.match(local, /data-action="create-hook-secret"[^>]*>Create secret/);
  assert.match(local, /only works on this computer until publicUrl is set in config\.json/);
  const open = card({ isPublic: true, hasSecret: true });
  assert.match(open, /data-action="rotate-hook-secret"[^>]*>Rotate secret/);
  assert.doesNotMatch(open, /only works on this computer/);
  assert.doesNotMatch(open, /data-hook-secret-value/);
  assert.match(card({ hasSecret: null }), /The keychain did not open/);
});

test("chat shows one routine warning with a review action and leaves paused routines quiet", async () => {
  openWindow("");
  const { RoutineHealthNotice } = await load("/src/components/routines/Routines.tsx");
  const { placeListing } = await load("/src/native/routines.ts");
  const health = { checkedAt: at, incident: "failing", skipped: 203, through: 203, blockedBy: null };
  const render = (change) => {
    const routines = [routineOf({ botId: "bot", health, ...change })];
    const [bot] = placeListing({ bots: [{ id: "bot" }], conversations: {} }, { routines, runs: [] }).bots;
    return renderToStaticMarkup(createElement(RoutineHealthNotice, { bot }));
  };
  const notice = render({});
  assert.match(notice, /Checks for GitHub failed/);
  assert.equal(notice.match(/>Review<\/button>/g)?.length, 1);
  assert.equal(render({ paused: true }), "");
  assert.equal(render({ health: undefined }), "");
  assert.match(render({ health: { ...health, incident: null } }), /203 matches/);
  assert.deepEqual(inView([{ outcome: "rate_limited" }, { outcome: "cooldown" }], "limited"), [{ outcome: "rate_limited" }]);
});

test("only the active run that blocked the scheduled check can raise an approval warning", async () => {
  const { warningFor } = await load("/src/components/routines/health.ts");
  const routine = { on: true, id: "r1", health: { blockedBy: "s1", skipped: 0 } };
  const waiting = { id: "s1", routineId: "r1", outcome: "waiting_approval" };
  assert.match(warningFor(routine, [waiting]), /approval/);
  assert.equal(warningFor(routine, [{ ...waiting, outcome: "completed" }]), undefined);
  assert.equal(warningFor(routine, [{ ...waiting, id: "s2" }]), undefined);
});

test("six-second event reads settle before polling again and switching routines discards old answers", async (t) => {
  const { watchEventLog } = await load("/src/components/routines/events/state.ts");
  const { triggers } = await load("/src/components/routines/events/client.ts");
  const calls = [];
  const seen = [];
  const original = triggers.log;
  t.after(() => { triggers.log = original; });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  triggers.log = ({ id }) => new Promise((resolve, reject) => {
    const read = calls.push(id);
    setTimeout(() => {
      if (read === 2) reject(new Error("slow failure"));
      else resolve({ events: [id, read] });
    }, 6000);
  });
  const tick = async ms => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
  const watch = id => watchEventLog(() => ({ id, event: pulls }), state => seen.push(state));
  const old = watch("old");
  await tick(5000);
  assert.deepEqual(calls, ["old"]);
  await tick(1000);
  assert.deepEqual(seen.at(-1), { log: { events: ["old", 1] }, trouble: null });
  await tick(5000);
  await tick(6000);
  assert.deepEqual(seen.at(-1), { log: { events: ["old", 1] }, trouble: "slow failure" });
  await tick(5000);
  old.refresh();
  old.refresh();
  assert.equal(calls.length, 3);
  await tick(6000);
  assert.equal(calls.length, 4);
  assert.deepEqual(seen.at(-1), { log: { events: ["old", 3] }, trouble: null });
  old.stop();
  const next = watch("new");
  await tick(6000);
  assert.equal(seen.length, 4);
  assert.deepEqual(seen.at(-1), { log: { events: ["new", 5] }, trouble: null });
  await tick(5000);
  next.stop();
  await tick(30000);
  assert.equal(seen.length, 4);
  assert.deepEqual(calls, ["old", "old", "old", "old", "new", "new"]);
});
