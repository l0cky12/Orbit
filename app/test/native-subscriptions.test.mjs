import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, openWindow } from "./shell.mjs";
import { load } from "./vite.mjs";

openWindow("");
const { shell } = await load("/src/native/bridge.ts");
const { createNative } = await load("/src/native/core.ts");
const { freshWorld } = await load("/src/core/fresh.ts");

for (const count of [0, 1, 100]) {
  test(`reset releases the late subscription after ${count} bot deletions`, async () => {
    const live = new Map();
    const first = Promise.withResolvers();
    let serial = 0;
    answers.follow = ({ botId }) => {
      const token = String(++serial);
      live.set(token, botId);
      return serial === 1 ? first.promise : token;
    };
    answers.unfollow = ({ subscription }) => assert.ok(live.delete(subscription));
    const core = createNative({
      shell, saved: { read: freshWorld, write() {} },
      onRefused() {}, onArrived() {}, onTrouble: assert.fail, onNews() {}, onTurnEnded() {},
    });
    await core.load();
    for (let i = 0; i < count; i++) {
      const id = core.createBot({ name: "Test", shape: "clover", color: "green" });
      await core.deleteBot(id);
    }
    await new Promise(setImmediate);
    assert.deepEqual([...live], [["1", "chief-of-staff"]]);
    await core.reset();
    first.resolve("1");
    await new Promise(setImmediate);
    assert.deepEqual([...live], [[String(count + 2), "chief-of-staff"]]);
  });
}
