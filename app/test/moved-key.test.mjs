import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { movedKey } = await load("/src/lib/storage.ts");

function storageWith(saved, room = Infinity) {
  const values = new Map(Object.entries(saved));
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    removeItem: (key) => void values.delete(key),
    setItem(key, value) {
      if (values.size >= room && !values.has(key)) throw new Error("QuotaExceededError");
      values.set(key, value);
    },
  };
}
const moved = (storage) => movedKey(() => storage, "orbit", "skydocked");

test("a value under the old name moves once", () => {
  const storage = storageWith({ orbit: "bots" });
  assert.equal(moved(storage), "skydocked");
  assert.equal(moved(storage), "skydocked");
  assert.deepEqual([...storage.values], [["skydocked", "bots"]]);
});

test("a value that an older version saved again is the latest", () => {
  const storage = storageWith({ skydocked: "before", orbit: "after" });
  moved(storage);
  assert.deepEqual([...storage.values], [["skydocked", "after"]]);
});

test("a full storage keeps the old name in use", () => {
  const storage = storageWith({ orbit: "bots" }, 1);
  assert.equal(moved(storage), "orbit");
  assert.deepEqual([...storage.values], [["orbit", "bots"]]);
});

test("a browser that blocks storage does not stop the app", () => {
  assert.equal(movedKey(() => { throw new Error("blocked"); }, "orbit", "skydocked"), "orbit");
});
