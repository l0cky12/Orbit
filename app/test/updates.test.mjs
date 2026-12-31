import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { createUpdates, explain } = await load("/src/native/updates.ts");

const memory = () => {
  const texts = new Map();
  return { getItem: (key) => texts.get(key) ?? null, setItem: (key, text) => void texts.set(key, text), removeItem: (key) => void texts.delete(key) };
};
const OFFER = { version: "0.3.0", notes: "Faster start", date: "2026-12-20T10:00:00Z" };
const service = (change) => ({
  installedVersion: async () => "0.2.0",
  checkForUpdate: async () => null,
  installUpdate: () => new Promise(() => {}),
  ...change,
});
const open = (change, storage = memory(), staged = Boolean(change.cachedUpdate)) =>
  createUpdates({ staged, service: service(change), storage: () => storage, onTrouble: () => {}, troubleOf: (error) => error.message });

test("the channel starts on Stable and the choice survives a restart", () => {
  const storage = memory();
  assert.equal(open({}, storage).get().channel, "stable");
  open({}, storage).choose("nightly");
  assert.equal(open({}, storage).get().channel, "nightly");
});

test("the installed version comes from the shell, and stays empty if the shell cannot say", async () => {
  const updates = open({});
  await updates.load();
  assert.equal(updates.get().version, "0.2.0");
  const silent = open({ installedVersion: () => Promise.reject(new Error("no shell")) });
  await silent.load();
  assert.equal(silent.get().version, null);
});

test("a check asks the chosen channel and says up to date or which version is available", async () => {
  const asked = [];
  let offer = null;
  const updates = open({ checkForUpdate: async (channel) => (asked.push(channel), offer) });
  await updates.check();
  assert.deepEqual(updates.get().step, { step: "current" });
  updates.choose("nightly");
  offer = OFFER;
  await updates.check();
  assert.deepEqual(updates.get().step, { step: "available", offer: OFFER });
  assert.deepEqual(asked, ["stable", "nightly"]);
});

test("a failed check keeps the kind of problem the shell reported", async () => {
  const failing = (error) => open({ checkForUpdate: () => Promise.reject(error) });
  for (const [error, kind] of [
    [{ kind: "offline", message: "error sending request" }, "offline"],
    [{ kind: "unconfigured", message: "no public key" }, "unconfigured"],
    [{ kind: "unpublished", message: "release not found" }, "unpublished"],
    [new Error("Command check_for_update not allowed"), "failed"],
    [{ kind: "something new", message: "?" }, "failed"],
  ]) {
    const updates = failing(error);
    await updates.check();
    assert.deepEqual(updates.get().step, { step: "failed", problem: { kind, message: error.message } });
  }
});

test("each problem reads as a sentence, and a missing release names its channel", () => {
  assert.equal(explain({ kind: "unpublished", message: "" }, "nightly"), "No nightly release has been published yet.");
  assert.match(explain({ kind: "signature", message: "" }, "stable"), /signature did not verify\. Nothing was installed/);
  assert.match(explain({ kind: "unconfigured", message: "" }, "stable"), /without the key that verifies them/);
  assert.match(explain({ kind: "offline", message: "" }, "stable"), /cannot reach the release server/);
  assert.equal(explain({ kind: "failed", message: "disk full" }, "stable"), "The update did not work: disk full");
});

test("an answer for a channel the user has left does not show", async () => {
  let answer;
  const updates = open({ checkForUpdate: () => new Promise((resolve) => (answer = resolve)) });
  const checking = updates.check();
  assert.deepEqual(updates.get().step, { step: "checking" });
  updates.choose("nightly");
  answer(OFFER);
  await checking;
  assert.deepEqual(updates.get().step, { step: "idle" });
});

test("an install asks for the version the user read, shows the download, and says why it failed", async () => {
  let progress;
  let fail;
  const requests = [];
  const updates = open({
    checkForUpdate: async () => OFFER,
    installUpdate: (channel, version, onProgress) => {
      requests.push([channel, version]);
      progress = onProgress;
      return new Promise((_, reject) => (fail = reject));
    },
  });
  await updates.check();
  const installing = updates.install();
  assert.deepEqual(updates.get().step, { step: "installing", offer: OFFER, progress: null });
  progress({ done: 512, total: 1024 });
  assert.deepEqual(updates.get().step.progress, { done: 512, total: 1024 });
  updates.choose("nightly");
  assert.equal(updates.get().channel, "stable", "the channel while an update installs");
  fail({ kind: "signature", message: "InvalidSignature" });
  await installing;
  assert.deepEqual(updates.get().step, { step: "failed", problem: { kind: "signature", message: "InvalidSignature" } });
  assert.deepEqual(requests, [["stable", "0.3.0"]]);
});

test("there is nothing to install before a check offers a release", async () => {
  const requests = [];
  const updates = open({ installUpdate: async (...request) => void requests.push(request) });
  await updates.install();
  await updates.check();
  await updates.install();
  assert.deepEqual(requests, []);
});

test("Nightly downloads once, keeps a ready version pinned, and only installs on request", async () => {
  const downloads = [];
  const installs = [];
  let latest = OFFER;
  const updates = open({
    cachedUpdate: async () => null,
    checkForUpdate: async () => latest,
    downloadUpdate: async (version, progress) => {
      downloads.push(version);
      progress({ done: 1, total: 2 });
      assert.equal(updates.get().step.step, "downloading");
      assert.equal(updates.get().step.progress.done, 1);
      return latest;
    },
    installUpdate: async (_, version) => void installs.push(version),
  });
  updates.choose("nightly");
  await Promise.all([updates.check("auto"), updates.check("auto")]);
  latest = { ...OFFER, version: "0.3.1" };
  await updates.check("auto");
  assert.deepEqual(downloads, ["0.3.0"]);
  assert.deepEqual(installs, []);
  assert.deepEqual(updates.get().step, { step: "ready", offer: OFFER, newer: latest });
  await updates.download();
  assert.deepEqual(downloads, ["0.3.0", "0.3.1"]);
  await updates.install();
  assert.deepEqual(installs, ["0.3.1"]);
});

test("a saved download survives offline launch and failed replacement", async () => {
  let offline = true;
  const updates = open({
    cachedUpdate: async () => OFFER,
    checkForUpdate: async () => {
      if (offline) throw { kind: "offline", message: "offline" };
      return { ...OFFER, version: "0.3.1" };
    },
    downloadUpdate: async () => { throw { kind: "signature", message: "wrong key" }; },
  });
  updates.choose("nightly");
  await updates.check("auto");
  assert.equal(updates.get().step.warning.kind, "offline");
  offline = false;
  await updates.check();
  await updates.download();
  assert.equal(updates.get().step.warning.kind, "signature");
  assert.equal(updates.get().step.offer.version, OFFER.version);
});

test("a Bot that starts working after the click keeps the download ready for another try", async () => {
  let busy = true;
  const installs = [];
  const updates = open({
    cachedUpdate: async () => OFFER,
    installUpdate: async (_, version) => {
      if (busy) throw { kind: "busy", message: "A Bot is working" };
      installs.push(version);
    },
  });
  updates.choose("nightly");
  await updates.check("restore");
  await updates.install();
  assert.deepEqual(updates.get().step, { step: "ready", offer: OFFER, warning: { kind: "busy", message: "A Bot is working" } });
  busy = false;
  await updates.install();
  assert.deepEqual(installs, [OFFER.version]);
});

test("manual Nightly checks and cache restoration never start a download or install", async () => {
  const calls = [];
  const updates = open({
    cachedUpdate: async () => (calls.push("cache"), null),
    checkForUpdate: async () => (calls.push("check"), OFFER),
    downloadUpdate: async () => (calls.push("download"), OFFER),
    installUpdate: async () => void calls.push("install"),
  });
  updates.choose("nightly");
  await updates.check("restore");
  assert.deepEqual(calls, ["cache"]);
  await updates.check();
  await updates.install();
  assert.deepEqual(calls, ["cache", "check"]);
  await updates.download();
  assert.equal(updates.get().step.step, "ready");
});

test("the change guide covers skipped builds, persists across reopens and labels unknown history", async () => {
  const { installedGuide } = await load("/src/native/guide.ts");
  const storage = memory();
  const openBuild = (...shas) => installedGuide({ revision: shas[0], changes: shas.map((sha) => ({ sha, internal: sha === "private" })) }, () => storage);
  openBuild("first").remember();
  const next = openBuild("third", "private", "second", "first");
  assert.equal(next.complete, true);
  assert.deepEqual(next.changes.map((change) => change.sha), ["third", "second"]);
  next.remember();
  const again = openBuild("third", "private", "second", "first");
  assert.equal(again.fresh, false);
  assert.deepEqual(again.changes, next.changes);
  assert.equal(openBuild("unrelated").complete, false);
});

test("Preview preferences migrate to Nightly and each channel restores only its own download", async () => {
  const storage = memory();
  storage.setItem("update_channel", JSON.stringify({ version: 1, value: "preview" }));
  const calls = [];
  const updates = open({
    cachedUpdate: async (channel) => (calls.push(channel), channel === "nightly" ? OFFER : null),
    checkForUpdate: async () => OFFER,
    downloadUpdate: async (_, __, channel) => (calls.push(channel), OFFER),
  }, storage);
  assert.equal(updates.get().channel, "nightly");
  await updates.check("restore");
  assert.equal(updates.get().step.step, "ready");
  updates.choose("stable");
  assert.equal(updates.get().step.step, "idle");
  await updates.check("auto");
  assert.deepEqual(calls, ["nightly", "stable", "stable"]);
  assert.equal(updates.get().step.step, "ready");
});

test("the two Windows installers keep separate channels even with an old preference", () => {
  for (const defaultChannel of ["stable", "nightly"]) {
    const storage = memory();
    const other = defaultChannel === "stable" ? "nightly" : "stable";
    open({}, storage).choose(other);
    const updates = createUpdates({ service: service({}), storage: () => storage, defaultChannel, fixedChannel: true });
    updates.choose(other);
    assert.equal(updates.get().channel, defaultChannel);
  }
});
