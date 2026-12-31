import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, openUsedWindow } from "./shell.mjs";
import { load } from "./vite.mjs";

test("a deferred draft write can be retried unchanged after the shell rejects it", async () => {
  await openUsedWindow("");
  document.querySelectorAll = () => [];
  document.getElementById = (id) => id === "overlays" ? {} : null;
  const disk = answers.load_documents();
  const before = JSON.parse(disk.skydocked);
  const writes = [];
  let started = Promise.withResolvers();
  answers.save_document = ({ key, text }) => {
    const finish = Promise.withResolvers();
    writes.push({ key, text });
    started.resolve(finish);
    return finish.promise.then(() => void (disk[key] = text));
  };
  const { saveNow, savedToDisk, start, view } = await load("/src/ui/session.ts");
  await start();
  const id = view.get().selected;
  view.set({ drafts: { [id]: "First" } });
  view.set({ drafts: { [id]: "Final" }, replyTargets: { [id]: "t17" } });
  assert.deepEqual(writes, []);

  const first = await started.promise;
  assert.equal(writes.length, 1);
  first.reject({ kind: "refused", message: "Storage is offline" });
  assert.equal(await savedToDisk("skydocked"), false);
  assert.deepEqual(JSON.parse(disk.skydocked), before);

  started = Promise.withResolvers();
  view.set({ query: "transient" });
  await new Promise((resolve) => queueMicrotask(resolve));
  assert.equal(writes.length, 1);

  const retry = saveNow();
  const second = await started.promise;
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], writes[0]);
  assert.deepEqual(JSON.parse(disk.skydocked), before);
  second.resolve();
  assert.equal(await retry, true);
  before.value.view.drafts[id] = "Final";
  before.value.view.replyTargets = { [id]: "t17" };
  before.value.view.selected = "pip"; // The desktop app starts on the default Bot.
  assert.deepEqual(JSON.parse(disk.skydocked), before);
});
