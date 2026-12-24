import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://orbit.test/");
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.requestAnimationFrame = () => 0;
const { search } = await load("/src/components/dialogs/palette.tsx");

const routine = (id, title, on = true) => ({ id, title, when: "Daily at 07:30", on });
const bot = (id, name, routines = [], more = {}) => ({ id, name, preview: "", routines, ...more });
const skill = (slug, name, description) => ({ slug, name, description });
const says = (id, md) => ({ id, kind: "text", from: "bot", md });
const find = (query, { bots = [], skills = [], conversations = {}, library = {} }) => search(query, { bots, skills, conversations, library });
const rows = (results) => results.map(({ group, label, note }) => [group, label, note]);
const labels = (results, group) => results.filter((result) => result.group === group).map(({ label }) => label);

const picks = [
  skill("meeting-notes", "Meeting notes", "Use for a transcript."),
  skill("status", "Weekly report", "Use for the Friday summary."),
];

test("a skill is found by a part of its name or its slug, in any letter case", () => {
  assert.deepEqual(rows(find("EETING", { skills: picks })), [["Skills", "Meeting notes", "Use for a transcript."]]);
  assert.deepEqual(rows(find("  meeting-n ", { skills: picks })), [["Skills", "Meeting notes", "Use for a transcript."]]);
  assert.deepEqual(rows(find("status", { skills: picks })), [["Skills", "Weekly report", "Use for the Friday summary."]]);
});

test("a skill that only its description matches comes after everything else", () => {
  const skills = [skill("key-audit", "Key audit", "Use for a vault."), skill("vault", "Vault rules", "Use for keys.")];
  const found = find("vault", { skills });
  assert.deepEqual(found.map(({ group, label }) => [group, label]), [["Skills", "Vault rules"], ["Settings", "Vault"], ["Skills · by description", "Key audit"]]);
});

test("a routine shows its Bot and whether it is paused, across Bots and hidden ones", () => {
  const bots = [
    bot("pip", "Pip", [routine("r1", "Morning brief"), routine("r2", "Friday brief", false)]),
    bot("quill", "Quill", [routine("r3", "News digest"), routine("r4", "Brief for Monday")], { hidden: true }),
  ];
  assert.deepEqual(rows(find("brief", { bots })), [
    ["Routines", "Morning brief", "Pip"],
    ["Routines", "Friday brief", "Pip · Paused"],
    ["Routines", "Brief for Monday", "Quill"],
  ]);
});

test("the groups that were there keep their order, and names come before messages", () => {
  const found = find("settings", {
    bots: [bot("s", "Settings Bot", [routine("r1", "Check settings")])],
    skills: [skill("tidy", "Tidy settings", "Use to tidy."), skill("other", "Other", "Use for settings.")],
    conversations: { s: { phase: "ready", items: [says("m1", "Your settings are saved")] } },
    library: { s: [{ name: "settings.json" }] },
  });
  const groups = found.map(({ group }) => group).filter((group, i, all) => group !== all[i - 1]);
  assert.deepEqual(groups, ["Bots", "Skills", "Routines", "Messages", "Library", "Settings", "Skills · by description"]);
});

test("long lists stop at five rows in each group", () => {
  const nine = Array.from({ length: 9 }, (_, i) => i);
  const found = find("tide", {
    bots: [bot("pip", "Pip", nine.map((i) => routine(`r${i}`, `Tide ${i}`)))],
    skills: [...nine.map((i) => skill(`tide-${i}`, `Tide ${i}`, "Use.")), ...nine.map((i) => skill(`sea-${i}`, `Sea ${i}`, "Use for a tide."))],
  });
  const first = ["Tide 0", "Tide 1", "Tide 2", "Tide 3", "Tide 4"];
  assert.deepEqual(labels(found, "Skills"), first);
  assert.deepEqual(labels(found, "Skills · by description"), []);
  assert.deepEqual(labels(found, "Routines"), first);
});

test("the names and the descriptions of skills share the five rows", () => {
  const skills = Array.from({ length: 9 }, (_, i) => (i % 2 ? skill(`s${i}`, `Tide ${i}`, "Use.") : skill(`s${i}`, `Sea ${i}`, "Use for a tide.")));
  const found = find("tide", { skills });
  assert.deepEqual(labels(found, "Skills"), ["Tide 1", "Tide 3", "Tide 5", "Tide 7"]);
  assert.deepEqual(labels(found, "Skills · by description"), ["Sea 0"]);
});

test("an empty query shows no skills and no routines", () => {
  const found = find("  ", { bots: [bot("pip", "Pip", [routine("r1", "Morning brief")])], skills: picks });
  assert.deepEqual([...new Set(found.map(({ group }) => group))], ["Bots", "Commands"]);
});

test("nothing is found when no name matches", () => {
  assert.deepEqual(find("zzzz", { bots: [bot("pip", "Pip", [routine("r1", "Morning brief")])], skills: picks }), []);
});
