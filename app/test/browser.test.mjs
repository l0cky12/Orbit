import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { createBrowser } = await load("/src/core/browser/store.ts");

const settled = () => new Promise((resolve) => setTimeout(resolve));
const pageView = (page, url = "https://example.com/") => ({ kind: "page", page, url, title: "Example", canGoBack: false, canGoForward: false, image: "", width: 1280, height: 900 });

/** A browser store on a stand-in for the shell. An action waits until the test answers it. */
function setup() {
  const followed = [];
  const sent = [];
  const service = {
    followBrowser: async (botId, onView) => void followed.push({ botId, onView }),
    actInBrowser: (request) => new Promise((resolve, reject) => sent.push({ request, resolve, reject: (message) => reject(new Error(message)) })),
  };
  const browser = createBrowser(service, (error) => error.message);
  const watch = async (botId, view) => {
    const unwatch = browser.watch(botId);
    await settled();
    followed.at(-1).onView(view);
    return unwatch;
  };
  const answer = async (index) => {
    sent[index].resolve();
    await settled();
  };
  return { browser, followed, sent, watch, answer, actions: () => sent.map(({ request }) => request.action) };
}

test("only the browser that somebody watches reaches the view", async () => {
  const { browser, followed, watch } = setup();
  const unwatchPip = await watch("pip", pageView("a"));
  assert.equal(browser.get().view.page, "a");
  const unwatchJuno = browser.watch("juno");
  unwatchPip();
  assert.deepEqual(browser.get().view, { kind: "waiting" });
  await settled();
  followed[0].onView(pageView("late"));
  assert.deepEqual(browser.get().view, { kind: "waiting" });
  followed[1].onView({ kind: "closed" });
  assert.deepEqual(browser.get().view, { kind: "closed" });
  unwatchJuno();
  await settled();
  assert.deepEqual(followed.map(({ botId }) => botId), ["pip", "juno", null]);
  followed[1].onView(pageView("late"));
  assert.deepEqual(browser.get().view, { kind: "waiting" });
});

test("a shell that cannot follow a browser says why, and the next one is followed", async () => {
  const requests = [];
  const browser = createBrowser({
    followBrowser: async (botId) => {
      requests.push(botId);
      if (botId === "pip") throw new Error("agentd is away");
    },
  }, (error) => error.message);
  browser.watch("pip");
  await settled();
  assert.equal(browser.get().trouble, "agentd is away");
  browser.watch("juno");
  await settled();
  assert.deepEqual([requests, browser.get().trouble], [["pip", "juno"], null]);
});

test("actions go one at a time, and text and scrolling that wait become one action", async () => {
  const { browser, sent, watch, answer, actions } = setup();
  await watch("pip", pageView("a"));
  const click = { kind: "click", x: 1, y: 2, count: 1 };
  browser.act(click);
  for (const text of ["h", "e", "y"]) browser.act({ kind: "text", text });
  browser.act({ kind: "key", key: "Enter" });
  browser.act({ kind: "scroll", x: 1, y: 1, deltaX: 0, deltaY: 100 });
  browser.act({ kind: "scroll", x: 5, y: 6, deltaX: 3, deltaY: 20 });
  assert.deepEqual(actions(), [click]);
  for (const index of [0, 1, 2, 3]) await answer(index);
  assert.deepEqual(actions(), [click, { kind: "text", text: "hey" }, { kind: "key", key: "Enter" }, { kind: "scroll", x: 5, y: 6, deltaX: 3, deltaY: 120 }]);
  assert.deepEqual([...new Set(sent.map(({ request }) => `${request.botId} ${request.page}`))], ["pip a"]);
});

test("waiting text stays in actions that agentd takes", async () => {
  const { browser, watch, answer, actions } = setup();
  await watch("pip", pageView("a"));
  browser.act({ kind: "back" });
  browser.act({ kind: "text", text: "a".repeat(9_999) });
  browser.act({ kind: "text", text: "bc" });
  browser.act({ kind: "scroll", x: 1, y: 1, deltaX: 0, deltaY: -9_000 });
  browser.act({ kind: "scroll", x: 1, y: 1, deltaX: 0, deltaY: -9_000 });
  for (const index of [0, 1, 2, 3, 4]) await answer(index);
  assert.deepEqual(actions().slice(1).map((action) => action.text?.length ?? action.deltaY), [9_999, 2, -9_000, -9_000]);
});

test("an action is for the picture on the screen, also when a newer view is there", async () => {
  const { browser, sent, watch } = setup();
  await watch("pip", pageView("new"));
  browser.act({ kind: "click", x: 1, y: 2, count: 1 }, "old");
  assert.equal(sent[0].request.page, "old");
});

test("what waits for a page that did not come is dropped, for that Bot alone", async () => {
  const { browser, sent, watch, answer, actions } = setup();
  await watch("pip", pageView("a"));
  browser.act({ kind: "click", x: 1, y: 2, count: 1 });
  browser.act({ kind: "text", text: "for the next page" });
  await watch("juno", pageView("b"));
  browser.act({ kind: "reload" });
  sent[0].reject("the browser shows another page now, so nothing was done");
  await settled();
  assert.deepEqual(actions().slice(1), [{ kind: "reload" }]);
  assert.equal(browser.get().trouble, null, "the trouble of another Bot");
  sent[1].reject("too slow");
  await settled();
  assert.equal(browser.get().trouble, "too slow");
  browser.act({ kind: "reload" });
  await answer(2);
  assert.equal(browser.get().trouble, null);
});

test("an address opens with or without https, also when no page is open", async () => {
  const { browser, sent, watch, answer } = setup();
  await watch("pip", { kind: "closed" });
  browser.act({ kind: "reload" });
  browser.open("not an address");
  assert.equal(browser.get().trouble, "That is not a web address.");
  browser.open(" example.com/a ");
  assert.deepEqual([browser.get().loading, browser.get().trouble], [true, null]);
  await answer(0);
  assert.equal(browser.get().loading, false);
  browser.open("http://example.com");
  assert.deepEqual(sent.map(({ request }) => request), ["https://example.com/a", "http://example.com"].map((url) => ({ botId: "pip", page: null, action: { kind: "open", url } })));
});

test("nothing is sent while no browser shows", async () => {
  const { browser, sent, watch } = setup();
  browser.open("example.com");
  await watch("pip", { kind: "missing" });
  browser.open("example.com");
  assert.equal(sent.length, 0);
});
