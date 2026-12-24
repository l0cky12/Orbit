import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { createSampleSkills } = await load("/src/core/skills/sample.ts");
const { findSkills, skillIn, withSkill } = await load("/src/core/skills/pick.ts");
const { slugOf } = await load("/src/core/skills/slug.ts");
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
