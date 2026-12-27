import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { createSampleSkills } = await load("/src/core/skills/sample.ts");
const { findSkills, skillIn, withSkill } = await load("/src/core/skills/pick.ts");
const { slugOf } = await load("/src/core/skills/slug.ts");
const { createPulledSkills, pendingIn } = await load("/src/core/skills/pulled.ts");
const { createSkills } = await load("/src/core/skills/store.ts");

const troubleOf = (error) => error.message;
const text = { name: "Trip plan", description: "Use for travel.", instructions: "Ask for the dates." };
const slugsIn = (skills) => skills.get().list.skills.map(({ slug }) => slug);

test("a name becomes a folder name that agentd accepts", () => {
  assert.equal(slugOf("Weekly report"), "weekly-report");
  assert.equal(slugOf("  Résumé & CV (v2)! "), "resume-cv-v2");
  assert.equal(slugOf("../../etc"), "etc");
  assert.equal(slugOf("週報"), "");
  assert.equal(slugOf(`${"a".repeat(63)} b`), "a".repeat(63));
});

const picks = [
  { slug: "meeting-notes", name: "Meeting notes", description: "Use for a transcript or the weekly call." },
  { slug: "status", name: "Weekly report", description: "Use for the Friday summary." },
];
const found = (query) => findSkills(picks, query).map(({ slug }) => slug);

test("a search looks in the name, the slug and the description, and puts names first", () => {
  assert.deepEqual(found("  "), ["meeting-notes", "status"]);
  assert.deepEqual(found("STATUS"), ["status"]);
  assert.deepEqual(found("transcript"), ["meeting-notes"]);
  assert.deepEqual(found("weekly"), ["status", "meeting-notes"]);
  assert.deepEqual(found(" friday  report "), ["status"]);
  assert.deepEqual(found("weekly invoice"), []);
});

test("a message names one skill, and another choice keeps the rest of the draft", () => {
  const draft = withSkill("what shipped?\nBe short.", "weekly-report");
  assert.equal(draft, "Use the weekly-report skill: what shipped?\nBe short.");
  assert.equal(skillIn(draft), "weekly-report");
  assert.equal(withSkill(draft, "weekly-report"), draft);
  assert.equal(withSkill(draft, "meeting-notes"), "Use the meeting-notes skill: what shipped?\nBe short.");
  assert.equal(skillIn("Please use the weekly-report skill: now"), null);
});

test("a skill is created, read, changed and deleted, and the list follows", async () => {
  const skills = createSkills(createSampleSkills(), troubleOf);
  await skills.load();
  assert.deepEqual(slugsIn(skills), ["meeting-notes", "weekly-report"]);
  await skills.create("trip-plan", text);
  assert.deepEqual(slugsIn(skills), ["meeting-notes", "trip-plan", "weekly-report"]);
  await skills.save("trip-plan", { ...text, name: "Travel plan" });
  assert.equal(skills.get().list.skills[1].name, "Travel plan");
  assert.deepEqual(await skills.read("trip-plan"), { slug: "trip-plan", ...text, name: "Travel plan", files: [] });
  await skills.remove("trip-plan");
  assert.deepEqual(slugsIn(skills), ["meeting-notes", "weekly-report"]);
});

test("a change keeps the helper files, and a new skill never replaces one", async () => {
  const skills = createSkills(createSampleSkills(), troubleOf);
  await skills.save("meeting-notes", text);
  assert.deepEqual((await skills.read("meeting-notes")).files, ["example.md"]);
  await assert.rejects(skills.create("meeting-notes", text), /already exists/);
});

test("a list that fails says why and keeps the skills that were shown", async () => {
  const service = createSampleSkills();
  const skills = createSkills(service, troubleOf);
  await skills.load();
  service.listSkills = () => Promise.reject(new Error("agentd did not answer"));
  await skills.load();
  assert.equal(skills.get().trouble, "agentd did not answer");
  assert.equal(skills.get().loading, false);
  assert.equal(slugsIn(skills).length, 2);
});

test("an old answer never replaces a newer list", async () => {
  const answers = [];
  const service = { listSkills: () => new Promise((resolve) => answers.push(resolve)) };
  const skills = createSkills(service, troubleOf);
  const both = [skills.load(), skills.load()];
  const newer = { skills: [{ slug: "new", name: "New", description: "Newer." }], broken: [] };
  answers[1](newer);
  answers[0]({ skills: [], broken: [] });
  await Promise.all(both);
  assert.deepEqual(skills.get().list, newer);
});

const pulledStates = (pulled) => Object.fromEntries(pulled.get().list.skills.map(({ slug, state }) => [slug, state]));
function bothStores(service = createSampleSkills()) {
  const skills = createSkills(service, troubleOf);
  return { skills, pulled: createPulledSkills(service, troubleOf, skills.load) };
}

test("a pulled skill reaches the Bots after the approval, and a rejection takes it away", async () => {
  const { skills, pulled } = bothStores();
  await skills.load();
  await pulled.load();
  assert.deepEqual(pulledStates(pulled), { "meeting-notes": "pending", "release-notes": "pending" });
  assert.deepEqual(slugsIn(skills), ["meeting-notes", "weekly-report"]);
  assert.equal(await pulled.decide("claude-release-notes", "approve"), true);
  assert.equal(pulledStates(pulled)["release-notes"], "approved");
  assert.equal(skills.get().list.skills.find(({ slug }) => slug === "release-notes").provider, "Claude Code");
  await pulled.decide("claude-release-notes", "reject");
  assert.deepEqual(slugsIn(skills), ["meeting-notes", "weekly-report"]);
});

test("the user's own skill wins over an approved one with the same folder name", async () => {
  const { skills, pulled } = bothStores();
  await pulled.decide("codex-meeting-notes", "approve");
  assert.equal(skills.get().list.skills.find(({ slug }) => slug === "meeting-notes").name, "Meeting notes");
});

test("a refresh adds the skills installed since the last one, and they wait for approval", async () => {
  const { pulled } = bothStores();
  await pulled.load();
  assert.equal(await pulled.refresh(), true);
  assert.equal(pulledStates(pulled)["bug-report"], "pending");
  assert.equal(pendingIn(pulled.get().list).length, 3);
});

test("a decision that fails says why and keeps the list, and the next one still runs", async () => {
  const { pulled } = bothStores();
  await pulled.load();
  const [gone, approved] = await Promise.all([pulled.decide("gone", "approve"), pulled.decide("claude-release-notes", "approve")]);
  assert.deepEqual([gone, approved], [false, true]);
  assert.equal(pulledStates(pulled)["release-notes"], "approved");
  assert.equal(pulled.get().loading, false);
  await pulled.decide("gone", "approve");
  assert.match(pulled.get().trouble, /no longer installed/);
  assert.equal(pulled.get().list.skills.length, 2);
});

test("Obsidian ignores duplicate clicks, reports installation errors and allows retry", async () => {
  const service = createSampleSkills();
  const change = service.setObsidianSkills;
  let attempts = 0;
  service.setObsidianSkills = async (installed) => {
    if (++attempts === 1) throw new Error("Cannot save the selection");
    await change(installed);
  };
  const skills = createSkills(service, troubleOf);
  await skills.load();
  await Promise.all([skills.setObsidian(true), skills.setObsidian(true)]);
  assert.equal(attempts, 1);
  assert.equal(skills.get().trouble, "Cannot save the selection");
  assert.equal(skills.get().changingObsidian, false);
  await skills.setObsidian(true);
  assert.equal(skills.get().trouble, null);
  assert.equal(skills.get().list.obsidian, true);
  assert.equal(slugsIn(skills).includes("knap"), true);
  await skills.setObsidian(false);
  assert.deepEqual(slugsIn(skills), ["meeting-notes", "weekly-report"]);
});
