import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { freshBot } = await load("/src/core/mock.ts");
const { parseBot } = await load("/src/core/saved.ts");
const { firstBot, isLastBot } = await load("/src/core/first-bot.ts");
const { placeListing } = await load("/src/native/routines.ts");
const bot = (id, more) => ({ ...freshBot(id, { name: id, shape: "pebble", color: "blue" }), ...more });

test("the first Bot is the top one of the sidebar, or else any", () => {
  assert.equal(firstBot([bot("a", { hidden: true }), bot("b")]).id, "b");
  assert.equal(firstBot([bot("a"), bot("b", { pinned: true })]).id, "b");
  assert.equal(firstBot([bot("a", { hidden: true })]).id, "a");
  assert.equal(firstBot([]), undefined);
});

test("only the last Bot in sight is held", () => {
  const bots = [bot("a"), bot("b", { hidden: true })];
  assert.equal(isLastBot(bots, "a"), true);
  assert.equal(isLastBot(bots, "b"), false);
  assert.equal(isLastBot([...bots, bot("c")], "a"), false);
  assert.equal(isLastBot([bot("b", { hidden: true })], "b"), true, "when all are archived");
});

test("a saved default Bot becomes a pinned one, once", () => {
  const moved = parseBot(bot("a", { primary: true }));
  assert.deepEqual(moved, parseBot(bot("a", { pinned: true })));
  assert.equal(parseBot({ ...moved, pinned: false }).pinned, false);
  assert.equal(parseBot(bot("a", { primary: true, hidden: true })).pinned, false, "an archived Bot");
  assert.equal("pinned" in parseBot(bot("a", { primary: false })), false);
});

test("a routine without a Bot shows on the first one in sight, and moves on when that is gone", () => {
  const routine = { id: "r", botId: null, title: "Old", prompt: "Old", schedule: { kind: "interval", everyMinutes: 60 }, paused: false };
  const owner = (bots) => placeListing({ bots, conversations: {} }, { routines: [routine], runs: [] }).bots.find(({ routines }) => routines.length)?.id;
  assert.equal(owner([bot("x", { hidden: true }), bot("a"), bot("b")]), "a");
  assert.equal(owner([bot("x", { hidden: true }), bot("b")]), "b");
});
