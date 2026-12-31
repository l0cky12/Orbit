import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, openWindow } from "./shell.mjs";
import { load } from "./vite.mjs";

openWindow("");
const { openShellStorage } = await load("/src/native/documents.ts");

test("one failed document is protected without disabling the others", async () => {
  const disk = { one: "first", two: "second", bad: { error: "permission denied" } };
  answers.load_documents = () => disk;
  answers.save_document = ({ key, text }) => void (disk[key] = text);
  answers.remove_document = ({ key }) => void delete disk[key];
  const trouble = [];
  const storage = await openShellStorage((problem) => trouble.push(problem));
  assert.equal(storage.getItem("one"), "first");
  assert.equal(storage.getItem("two"), "second");
  for (const readFirst of [true, false]) {
    if (readFirst) assert.throws(() => storage.getItem("bad"), /bad.*permission denied/);
    assert.throws(() => storage.setItem("bad", "default"));
    assert.throws(() => storage.removeItem("bad"));
    if (!readFirst) assert.throws(() => storage.getItem("bad"), /bad.*permission denied/);
    await storage.refresh();
  }
  assert.deepEqual(trouble, Array(3).fill("unreadable"));
  storage.setItem("one", "new");
  storage.removeItem("two");
  assert.equal(await storage.settled("two"), true);
  assert.deepEqual(disk, { one: "new", bad: { error: "permission denied" } });
  disk.bad = "recovered";
  await storage.refresh();
  assert.equal(storage.getItem("bad"), "recovered");
});

for (const copies of [0, 1, 3]) {
  test(`a failed recovery lookup after ${copies} backups leaves every copy intact`, async () => {
    const disk = { skydocked: "{" };
    for (let n = 1; n <= copies + 1; n++) {
      disk[n === 1 ? "skydocked.unreadable" : `skydocked.unreadable-${n}`] = n <= copies ? "old" : { error: "permission denied" };
    }
    const before = { ...disk };
    answers.load_documents = () => disk;
    answers.save_document = ({ key, text }) => void (disk[key] = text);
    answers.remove_document = ({ key }) => void delete disk[key];
    const storage = await openShellStorage(() => {});
    const { openDocument } = await load("/src/lib/storage.ts");
    const trouble = [];
    const doc = openDocument({ storage: () => storage, key: "skydocked", version: 1, parse: (x) => x, onTrouble: (problem) => trouble.push(problem) });
    assert.equal(doc.read(), null);
    assert.deepEqual(trouble, ["unsaved"]);
    assert.equal(doc.write("defaults"), false);
    assert.equal(storage.getItem("skydocked"), "{");
    assert.equal(await storage.settled("skydocked"), false);
    assert.deepEqual(disk, before);
  });
}
