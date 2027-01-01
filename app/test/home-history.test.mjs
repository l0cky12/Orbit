import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { encryptChat, decryptChat } = await load("/src/native/home-history.ts");
const { previewImport } = await load("/src/core/import.ts");

test("encrypted chat copies are account-bound, deduplicated and inert", async () => {
  const pass = "only-a-synthetic-fixture-used-for-tests";
  const items = [{ kind: "note", id: "n", label: "Sign in", failure: { account: "hidden" } }, { kind: "text", id: "m1", from: "bot", md: "training message" }];
  const world = {
    bots: [{ id: "chat", name: "Work", command: "do not copy" }],
    conversations: { chat: { phase: "ready", items } },
  };
  const data = await encryptChat(world, "chat", "alice", pass);
  assert.match(data, /^-----BEGIN AGE ENCRYPTED FILE-----/);
  assert.doesNotMatch(data, /training|synthetic|Work/);
  await assert.rejects(decryptChat(data, "alice", pass + "!"));
  await assert.rejects(decryptChat(data, "bob", pass));
  const copy = await decryptChat(data, "alice", pass);
  assert.deepEqual(copy.bot, { id: "chat", name: "Work" });
  assert.deepEqual(copy.items, [{ kind: "note", id: "n", label: "Sign in" }, items[1]]);
  assert.equal(previewImport([copy], world, [])[0].state, "current");
  assert.equal(previewImport([copy], { bots: [] }, [copy])[0].state, "imported");
  await assert.rejects(encryptChat(world, "absent", "alice", pass));
});

test("escaping a nearly full export does not exceed the encrypted slot", async () => {
  const pass = "only-a-synthetic-fixture-used-for-tests";
  const items = [{ kind: "text", id: "m1", from: "bot", md: '"'.repeat(1_020_000) }];
  const world = { bots: [{ id: "chat", name: "Work" }], conversations: { chat: { phase: "ready", items } } };
  const data = await encryptChat(world, "chat", "alice", pass);
  assert.ok(data.length <= 5_000_000);
  assert.deepEqual((await decryptChat(data, "alice", pass)).items, items);
});
