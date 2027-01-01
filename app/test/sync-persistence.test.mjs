import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, openWindow } from "./shell.mjs";
import { load } from "./vite.mjs";

openWindow("");
document.querySelectorAll = () => [];
document.getElementById = (id) => id === "overlays" ? {} : null;

test("sync never adopts another account's settings before ownership reaches disk", async () => {
  const disk = {};
  const servers = { first: { revision: 0, appearance: null } };
  let owner = "first";
  let refuse = false;
  const key = "home-preferences";
  answers.load_documents = () => ({ ...disk });
  answers.save_document = ({ key: name, text }) => {
    if (name === key && refuse) throw Error("Disk full");
    disk[name] = text;
  };
  answers.home_sync_status = () => ({ session: owner, key: owner });
  answers.home_disconnect = () => {};
  answers.home_sync = ({ session, snapshot }) => {
    const server = servers[session];
    if (snapshot) {
      assert.equal(snapshot.revision, server.revision);
      server.appearance = snapshot.appearance;
      server.revision++;
    }
    return structuredClone(server);
  };
  const { view, preferences } = await load("/src/ui/session.ts");
  view.set({ theme: "light" });
  await preferences.connect();
  await preferences.resolve("local");
  assert.equal(preferences.status.get().phase, "current");
  await preferences.disconnect();
  owner = "second";
  servers.second = { revision: 1, appearance: { ...servers.first.appearance, theme: "dark" } };
  await preferences.connect();
  refuse = true;
  await preferences.resolve("remote");
  assert.equal(preferences.status.get().phase, "storage");
  assert.equal(view.get().theme, "light");
  assert.equal(JSON.parse(disk[key]).owner, "first");
  await preferences.refresh();
  assert.equal(preferences.status.get().phase, "conflict");
  refuse = false;
  await preferences.resolve("remote");
  assert.equal(JSON.parse(disk[key]).owner, "second");
  await preferences.disconnect();
  owner = "first";
  const restarted = await load("/src/ui/session.ts?disk=restored");
  await restarted.preferences.connect();
  assert.equal(restarted.preferences.status.get().phase, "conflict");
  assert.equal(servers.first.appearance.theme, "light");

  delete disk.skydocked;
  owner = "second";
  servers.second = { revision: 1, appearance: { ...servers.second.appearance, theme: "light" } };
  const checkpoint = JSON.parse(disk[key]);
  checkpoint.snapshot = servers.second;
  disk[key] = JSON.stringify(checkpoint);
  owner = null;
  answers.home_sync_status = () => owner ? { session: owner, key: owner } : null;
  const offline = await load("/src/ui/session.ts?disk=disconnected");
  await offline.preferences.connect();
  await offline.saveNow();
  owner = "second";
  const recovering = await load("/src/ui/session.ts?disk=recovery");
  assert.notEqual(recovering.view.get().theme, "light");
  await recovering.preferences.connect();
  assert.equal(recovering.preferences.status.get().phase, "conflict");
  assert.equal(servers.second.appearance.theme, "light");
});

test("an undo with an unchanged checkpoint must reach disk before reporting success", async () => {
  const disk = {};
  let refuse = false;
  let server = { revision: 0, appearance: null };
  answers.load_documents = () => ({ ...disk });
  answers.save_document = ({ key, text }) => {
    if (refuse) throw Error("Disk full");
    disk[key] = text;
  };
  answers.home_sync_status = () => ({ session: "one", key: "owner" });
  answers.home_sync = ({ snapshot }) => {
    if (snapshot) server = { ...snapshot, revision: server.revision + 1 };
    return structuredClone(server);
  };
  const { view, preferences, saveNow } = await load("/src/ui/session.ts?disk=undo");
  view.set({ theme: "light" });
  await preferences.connect();
  await preferences.resolve("local");
  view.set({ theme: "dark" });
  await saveNow();
  refuse = true;
  view.set({ theme: "light" });
  await saveNow();
  await preferences.refresh();
  assert.equal(preferences.status.get().phase, "storage");
  refuse = false;
  await preferences.refresh();
  assert.equal(JSON.parse(disk.skydocked).value.view.theme, "light");
  assert.equal(preferences.status.get().phase, "current");
});

test("a failed local preimage save cannot turn an old disk value into an edit after downloading", async () => {
  const disk = {};
  let refuse = false;
  let server = { revision: 0, appearance: null };
  answers.load_documents = () => ({ ...disk });
  answers.save_document = ({ key, text }) => {
    if (refuse && key === "skydocked") throw Error("Disk full");
    disk[key] = text;
  };
  answers.home_sync_status = () => ({ session: "one", key: "owner" });
  answers.home_sync = ({ snapshot }) => {
    if (snapshot) server = { ...snapshot, revision: server.revision + 1 };
    return structuredClone(server);
  };
  const { view, preferences, saveNow } = await load("/src/ui/session.ts?disk=download");
  view.set({ theme: "light" });
  await preferences.connect();
  await preferences.resolve("local");
  view.set({ theme: "dark" });
  await saveNow();
  refuse = true;
  view.set({ theme: "light" });
  await saveNow();
  server = { revision: 2, appearance: { ...server.appearance, theme: "system" } };
  await preferences.refresh();
  assert.equal(preferences.status.get().phase, "storage");
  refuse = false;
  const reopened = await load("/src/ui/session.ts?disk=download-restart");
  await reopened.preferences.connect();
  assert.equal(server.appearance.theme, "system");
  assert.equal(reopened.preferences.status.get().phase, "conflict");
});

for (const upload of [false, true]) {
  test("a saved undo survives a failed final checkpoint after " + (upload ? "a mixed merge" : "a download"), async () => {
    const disk = {};
    let failFinal = false;
    let server = { revision: 0, appearance: null };
    answers.load_documents = () => ({ ...disk });
    answers.save_document = ({ key, text }) => {
      if (failFinal && key === "home-preferences" && !JSON.parse(text).attempt) throw Error("Disk full");
      disk[key] = text;
    };
    answers.home_sync_status = () => ({ session: "one", key: "owner" });
    answers.home_sync = ({ snapshot }) => {
      if (snapshot) server = { ...snapshot, revision: server.revision + 1 };
      return structuredClone(server);
    };
    const { preferences, view, saveNow } = await load("/src/ui/session.ts?final=" + upload);
    view.set({ theme: "light" });
    await preferences.connect();
    await preferences.resolve("local");
    if (upload) view.set({ prefs: { ...view.get().prefs, accent: "Pink" } });
    server = { revision: 2, appearance: { ...server.appearance, theme: "dark" } };
    failFinal = true;
    await preferences.refresh();
    assert.equal(preferences.status.get().phase, "storage");
    assert.equal(JSON.parse(disk.skydocked).value.view.theme, "dark");
    if (upload) assert.equal(server.appearance.accent, "Pink");
    view.set({ theme: "light" });
    await saveNow();
    assert.equal(JSON.parse(disk.skydocked).value.view.theme, "light");
    failFinal = false;
    const reopened = await load("/src/ui/session.ts?final-restart=" + upload);
    await reopened.preferences.connect();
    assert.equal(reopened.view.get().theme, "light");
    assert.equal(reopened.preferences.status.get().phase, "conflict");
    assert.equal(server.appearance.theme, "dark");
    await reopened.preferences.resolve("local");
    assert.equal(server.appearance.theme, "light");
    assert.equal(reopened.preferences.status.get().phase, "current");
  });
}
