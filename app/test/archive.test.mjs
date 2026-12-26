import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { createMock } = await load("/src/core/mock.ts");
const { parseWorld } = await load("/src/core/saved.ts");
const { sample } = await load("/src/core/sample.ts");

async function opened(saved) {
  const mock = createMock({ saved, delay: 0 });
  await mock.load();
  return mock;
}

async function reopenedWith(patch) {
  let disk = sample();
  const saved = { read: () => parseWorld(JSON.parse(JSON.stringify(disk))), write: (world) => (disk = world) };
  (await opened(saved)).updateBot({ botId: "juno", patch });
  const { pinned = false, hidden = false } = (await opened(saved)).inspect().bots.find(({ id }) => id === "juno");
  return { pinned, hidden };
}

test("an archived Bot and a pinned Bot stay that way after a reload", async () => {
  assert.deepEqual(await reopenedWith({ hidden: true, pinned: false }), { pinned: false, hidden: true });
  assert.deepEqual(await reopenedWith({ hidden: false, pinned: true }), { pinned: true, hidden: false });
});

test("a Bot that an older version saved as pinned and hidden comes back archived only", async () => {
  assert.deepEqual(await reopenedWith({ hidden: true, pinned: true }), { pinned: false, hidden: true });
});
