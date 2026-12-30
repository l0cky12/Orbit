import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { answers, openWindow } from "./shell.mjs";
import { load } from "./vite.mjs";

openWindow("");
Object.assign(document, { querySelectorAll: () => [], getElementById: () => ({}), querySelector: () => null });
const { attachFiles } = await load("/src/components/chat/attachments.ts");
const { dropPending, pending } = await load("/src/core/attachments/pending.ts");
const { overlays } = await load("/src/ui/overlay-state.ts");
const file = (name) => new File(["notes"], name);
const uploads = {};
answers.save_attachment = (bytes, { headers }) => {
  assert.ok(bytes instanceof Uint8Array);
  const { index, batch } = JSON.parse(headers["x-picker"] ?? "{}");
  return uploads.handle({ name: decodeURIComponent(headers["x-attachment-name"]), pickedIndex: index, pickedBatch: batch });
};
const paths = () => pending.get().files.a?.map(({ path }) => path) ?? [];

test("uploads overlap within a selection, keep their order and leave later selections last", async () => {
  const gates = new Map();
  uploads.handle = ({ name }) => {
    const gate = Promise.withResolvers();
    gates.set(name, gate);
    return gate.promise;
  };
  const first = attachFiles("a", ["one", "two", "three", "four"].map(file));
  const later = attachFiles("a", [file("five")]);
  await setImmediate();
  assert.deepEqual([...gates.keys()].sort(), ["one", "three", "two"]);
  gates.get("three").resolve("three");
  gates.get("two").reject(new Error("Disk full"));
  await setImmediate();
  assert.deepEqual(paths(), []);
  gates.get("one").resolve("one");
  await setImmediate();
  assert.deepEqual(paths(), ["one", "three"]);
  assert.ok(!gates.has("five"));
  gates.get("four").resolve("four");
  await first;
  await setImmediate();
  gates.get("five").resolve("five");
  await later;
  assert.deepEqual(paths(), ["one", "three", "four", "five"]);
  assert.match(overlays.get().toast.text, /two could not be saved. Disk full/);
});

test("an invalid file leaves room for the next file without saving excess copies", async () => {
  dropPending();
  const saved = [];
  uploads.handle = ({ name }) => { saved.push(name); return name; };
  await attachFiles("a", Array.from({ length: 9 }, (_, i) => file(String(i))));
  await attachFiles("a", [new File([], "empty"), file("last"), file("excess")]);
  assert.equal(paths().length, 10);
  assert.equal(paths().at(-1), "last");
  assert.equal(saved.length, 10);
  assert.ok(!saved.includes("excess"));
  assert.match(overlays.get().toast.text, /empty is empty.*excess was left out/);
});

test("reset removes every uncommitted copy and stops the rest of the selection", async () => {
  dropPending();
  const removed = [];
  const gate = Promise.withResolvers();
  answers.delete_library_file = ({ path }) => removed.push(path);
  uploads.handle = ({ name }) => name === "one" ? gate.promise : name;
  const adding = attachFiles("a", ["one", "two", "three", "four"].map(file));
  await setImmediate();
  dropPending();
  gate.resolve("one");
  await adding;
  assert.deepEqual(paths(), []);
  assert.deepEqual(removed.sort(), ["one", "three", "two"]);
});

test("only picker uploads carry their original selection index through validation", async () => {
  dropPending();
  const indices = new Map();
  const batches = new Map();
  uploads.handle = ({ name, pickedIndex, pickedBatch }) => {
    indices.set(name, pickedIndex);
    batches.set(name, pickedBatch);
    return name;
  };
  await attachFiles("a", [new File([], "empty"), file("one"), file("two")], "picker");
  await attachFiles("a", [file("pasted"), file("dropped")]);
  assert.deepEqual(Object.fromEntries(indices), { one: 1, two: 2, pasted: undefined, dropped: undefined });
  assert.equal(batches.get("one").count, 2);
  assert.deepEqual(batches.get("one"), batches.get("two"));
  assert.equal(batches.get("pasted"), undefined);
  assert.equal(batches.get("dropped"), undefined);
});

test("picker batches include only the saves starting together and respect the attachment limit", async () => {
  dropPending();
  const batches = new Map();
  uploads.handle = ({ name, pickedBatch }) => { batches.set(name, pickedBatch); return name; };
  await attachFiles("a", ["one", "two", "three", "four"].map(file), "picker");
  await attachFiles("a", ["five", "six", "seven"].map(file), "picker");
  await attachFiles("a", [file("eight")], "picker");
  await attachFiles("a", ["nine", "ten", "extra"].map(file), "picker");
  assert.equal(batches.get("one").count, 3);
  assert.deepEqual(batches.get("one"), batches.get("two"));
  assert.deepEqual(batches.get("two"), batches.get("three"));
  assert.equal(batches.get("four"), undefined);
  assert.equal(batches.get("five").count, 3);
  assert.notEqual(batches.get("five").id, batches.get("one").id);
  assert.equal(batches.get("eight"), undefined);
  assert.equal(batches.get("nine").count, 2);
  assert.deepEqual(batches.get("nine"), batches.get("ten"));
  assert.equal(batches.has("extra"), false);
});
