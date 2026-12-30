import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { createSampleSkills } = await load("/src/core/skills/sample.ts");
const { createMarket } = await load("/src/core/skills/market.ts");
const { hasUpdate, matchesPack, packChange, packEntries, visibleToBot } = await load("/src/core/skills/packs.ts");

async function fixture() {
  const service = createSampleSkills();
  const market = await service.listSkillPacks();
  const entry = packEntries(market).find(({ pack }) => pack.id === "pstack");
  const selected = { skills: ["sharpen"], bots: ["ada"] };
  const download = packChange(entry, selected, false);
  return { service, market, entry, selected, download };
}

const troubleOf = (error) => error.message;

test("search finds a pack by title, author, individual skill or category", async () => {
  const { entry, market } = await fixture();
  for (const query of ["P-Stack", "pstack", "p stack", "p_Stack", "sharpen", "Tan developer", "plan regression"]) {
    assert.equal(matchesPack(query, entry), true, query);
  }
  const found = (query) => packEntries(market).filter((pack) => matchesPack(query, pack)).map(({ pack }) => pack.name);
  assert.deepEqual(found("Humanizer"), ["Humanizer"]);
  assert.deepEqual(found("Matt Pocock"), ["Matt Pocock Skills"]);
  assert.deepEqual(found("Grilling"), ["Matt Pocock Skills"]);
  assert.deepEqual(found("unrelated"), []);
});

test("a whole-pack decision includes every skill and all bots", async () => {
  const { entry, service } = await fixture();
  const all = { bots: null, skills: entry.pack.skills.map(({ id }) => id) };
  assert.deepEqual(packChange(entry, all, false), {
    repository: entry.repository, packId: entry.pack.id, version: entry.pack.version, kind: "download", previous: null, ...all,
  });
  assert.equal(packChange(entry, { ...all, bots: [] }, false), null);
  assert.equal(packChange(entry, { ...all, skills: [] }, false), null);
  assert.deepEqual((await service.listSkillPacks()).downloads, []);
});

test("preview does not download a skill, and approval changes only the chosen bot's picker", async () => {
  const { service, entry, selected, download } = await fixture();
  const changes = [];
  const market = createMarket(service, troubleOf, async () => changes.push((await service.listSkills()).skills));
  await market.refresh(true);
  const preview = await market.preview({ ...download, skillId: "sharpen" });
  assert.match(preview.source, /Sharpen/);
  assert.deepEqual(changes, []);
  assert.deepEqual(market.get().market.downloads, []);
  await market.change(download);
  const slugs = (bot) => visibleToBot(changes.at(-1).filter(({ provider, pack }) => !provider || pack), bot).map(({ slug }) => slug);
  assert.deepEqual(slugs("ada"), ["meeting-notes", "pstack-sharpen", "weekly-report"]);
  assert.deepEqual(slugs("bo"), ["meeting-notes", "weekly-report"]);
  const reopened = packEntries(market.get().market).find(({ pack }) => pack.id === entry.pack.id);
  assert.equal(packChange(reopened, selected, false), null);
  const grant = packChange(reopened, { ...selected, bots: null }, false);
  assert.equal(grant.kind, "access");
  await market.change(grant);
  assert.ok(slugs("future-bot").includes("pstack-sharpen"));
  assert.ok(!slugs("future-bot").includes("pstack-unslop"));
  const saved = market.get().market.downloads[0];
  await market.change({ repository: entry.repository, kind: "remove", packId: entry.pack.id, previous: saved.revision });
  assert.deepEqual(slugs("ada"), ["meeting-notes", "weekly-report"]);
  assert.equal(changes.length, 3);
});

test("new skills require a download, while access changes work offline", async () => {
  const { download, selected, service } = await fixture();
  const approved = await service.changeSkillPack(download);
  const extra = { ...selected, skills: ["sharpen", "architect"] };
  const [online] = packEntries(approved).filter(({ download }) => download);
  assert.equal(packChange(online, extra, false).kind, "download");
  const [offline] = packEntries({ ...approved, catalogs: [] });
  assert.ok(offline.offline);
  assert.equal(packChange(offline, extra, false), null);
  assert.deepEqual(packChange(offline, { ...selected, bots: ["bo"] }, false), {
    kind: "access", packId: download.packId, repository: download.repository, previous: offline.download.revision,
    skills: ["sharpen"], bots: ["bo"],
  });
});

test("an approved provider copy stays visible to bots outside a restricted pack", () => {
  const provider = { slug: "pstack-sharpen", name: "Provider copy", provider: "Studio" };
  const pack = { slug: provider.slug, name: "Pack copy", provider: "P-Stack", pack: { bots: ["ada"] } };
  for (const list of [[provider, pack], [pack, provider]]) {
    assert.deepEqual(visibleToBot(list, "ada"), [pack]);
    assert.deepEqual(visibleToBot(list, "bo"), [provider]);
  }
});

test("an update never widens the chosen skills or replaces a saved copy during an access edit", async () => {
  const { download, selected, service, entry } = await fixture();
  const { downloads } = await service.changeSkillPack(download);
  const pack = { ...entry.pack, version: "changed", skills: [...entry.pack.skills, { id: "new-skill" }] };
  const [updated] = packEntries({ catalogs: [{ repository: entry.repository, packs: [pack], templates: [] }], downloads, problems: [] });
  assert.equal(hasUpdate(updated), true);
  assert.equal(packChange(updated, selected, false), null);
  assert.equal(packChange(updated, { ...selected, skills: ["new-skill"] }, false), null);
  const access = packChange(updated, { ...selected, bots: null }, false);
  assert.equal(access.kind, "access");
  assert.equal(access.version, undefined);
  assert.deepEqual(packChange(updated, selected, true), { ...download, version: "changed", previous: downloads[0].revision });
});

test("matching IDs in different catalogs keep separate approvals when one catalog goes offline", async () => {
  const { download, service, entry } = await fixture();
  const { downloads } = await service.changeSkillPack(download);
  const other = { repository: "studio/skills", packs: [entry.pack], templates: [] };
  const entries = packEntries({ downloads, catalogs: [other], problems: [] });
  assert.deepEqual(entries.map(({ repository, offline, download }) => [repository, offline, !!download]), [
    [entry.repository, true, true], ["studio/skills", false, false],
  ]);
});

test("updates and saved packs stay within reach in a large catalog, even after a rename", async () => {
  const { entry, download, service } = await fixture();
  const { downloads: [saved] } = await service.changeSkillPack(download);
  const packs = Array.from({ length: 99 }, (_, i) => ({ ...entry.pack, name: `Pack ${i}`, id: `pack-${i}` }));
  const renamed = { ...entry.pack, version: "updated", name: "New title", skills: entry.pack.skills.slice(1) };
  const results = packEntries({
    catalogs: [{ repository: entry.repository, packs: [...packs, renamed], templates: [] }],
    downloads: [{ ...saved, pack: packs.at(-1) }, saved],
    problems: [],
  });
  assert.deepEqual(results.slice(0, 4).map(({ pack }) => pack.name), ["New title", "Pack 98", "Pack 0", "Pack 1"]);
  assert.equal(matchesPack("sharpen", results[0]), true);
  assert.equal(matchesPack("new title", results[0]), true);
  assert.equal(results[0].download, saved);
});

test("a slow refresh cannot overwrite a decision, and a failed refresh keeps local copies", async () => {
  const { service, download, market: before } = await fixture();
  const gate = Promise.withResolvers();
  const market = createMarket({ ...service, refreshSkillPacks: () => gate.promise }, troubleOf, async () => {});
  const refreshing = market.refresh();
  await market.change(download);
  gate.resolve(before);
  await refreshing;
  assert.equal(market.get().market.downloads.length, 1);
  assert.equal(market.get().loading, false);
  const offline = createMarket({ ...service, refreshSkillPacks: async () => { throw new Error("No connection"); } }, troubleOf, async () => {});
  await offline.refresh(true);
  assert.equal(offline.get().market.downloads.length, 1);
  assert.equal(offline.get().trouble, "No connection");
  assert.equal(offline.get().loading, false);
});

test("checking another GitHub account keeps approved downloads and hides the previous index", async () => {
  const { service, download } = await fixture();
  const approved = await service.changeSkillPack(download);
  const gate = Promise.withResolvers();
  let initial = true;
  const market = createMarket({
    ...service,
    refreshSkillPacks: () => initial ? Promise.resolve(approved) : gate.promise,
  }, troubleOf, async () => {});
  await market.refresh(true);
  assert.equal(market.get().market.catalogs.length, 1);

  initial = false;
  const next = market.refresh(true);
  assert.deepEqual(market.get().market.catalogs, []);
  await Promise.resolve();
  assert.deepEqual(market.get().market.catalogs, []);
  assert.deepEqual(market.get().market.downloads, approved.downloads);

  gate.reject(new Error("GitHub is offline"));
  await next;
  assert.equal(market.get().trouble, "GitHub is offline");
  assert.deepEqual(market.get().market.catalogs, []);
  assert.equal(packEntries(market.get().market)[0].offline, true);
});

test("the Docker listing matches the daemon, survives an offline refresh and adds all eleven to the picker", async () => {
  const { readFile } = await import("node:fs/promises");
  const { catalog } = JSON.parse(await readFile(new URL("../../src/skills/docker.json", import.meta.url), "utf8"));
  const service = createSampleSkills();
  const market = createMarket({ ...service, refreshSkillPacks: async () => { throw new Error("Offline"); } }, troubleOf, async () => {});
  await market.refresh(true);
  assert.deepEqual(market.get().market.builtIn, [catalog]);
  const [entry] = packEntries(market.get().market);
  assert.equal(matchesPack("docker sandboxes env", entry), true);
  const selection = { bots: null, skills: entry.pack.skills.map(({ id }) => id) };
  await market.change(packChange(entry, selection, false));
  const docker = visibleToBot((await service.listSkills()).skills, "ada").filter(({ provider }) => provider === "Docker");
  assert.equal(docker.length, 11);
  assert.deepEqual(docker.map(({ slug }) => slug), entry.pack.skills.map(({ name }) => name));
});
