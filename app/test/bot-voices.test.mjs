import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/");
globalThis.window = globalThis;
globalThis.document = { getElementById: () => ({}), querySelectorAll: () => [] };
globalThis.requestAnimationFrame = () => 0;
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
const { botVoice, CATALOG, defaultVoice, isConversationVoice, providerOf, speechOf, newBotVoice, readyVoices, SAMPLE_LINE, troubleWith, voiceModelOf, VOICE_SOURCES } = await load("/src/core/voice/voices.ts");
const { firstView, parseView } = await load("/src/ui/state.ts");
const { parseBot } = await load("/src/core/saved.ts");
const { freshBot } = await load("/src/core/mock.ts");

const source = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const reopened = (prefs) => parseView(JSON.parse(JSON.stringify({ ...firstView, prefs: { ...firstView.prefs, ...prefs } }))).prefs;
const old = { name: "Marisol", speed: 1.3 };
const short = ({ source: from, id, speed }) => `${from}/${id} ${speed}`;

test("a Bot from before it had its own voice keeps the shared one and its own speed", () => {
  const keeps = (prefs, voice) => assert.equal(short(botVoice(old, reopened(prefs), true)), `${voice} 1.3`);
  keeps({}, "kokoro/af_heart");
  keeps({ speech: "kokoro", voicePack: "kokoro", speaker: "bm_george" }, "kokoro/bm_george");
  keeps({ speech: "kokoro", voicePack: "kitten", kittenSpeaker: "Luna", speaker: "bm_george" }, "kitten/Luna");
  keeps({ voicePack: "piper" }, "piper/kristin");
  keeps({ voicePack: "legacy" }, "legacy/af_maple");
  keeps({ speech: "xai" }, "xai/eve");
  keeps({ speech: "gemini" }, "gemini/Kore");
  keeps({ speech: "elevenlabs" }, "elevenlabs/JBFqnCBsd6RMkjVDRZzb");
  keeps({ speech: "deepgram" }, "deepgram/aura-2-thalia-en");
  keeps({ speech: "system" }, "system/system");
  keeps({ speech: "off", voicePack: "kitten", kittenSpeaker: "Kiki" }, "kitten/Kiki");
  assert.equal(short(botVoice(old, firstView.prefs, false)), "system/system 1.3", "in a browser");
});

test("another voice model in use reaches new Bots only", () => {
  const prefs = reopened({ speech: "kokoro", voicePack: "piper", voiceModel: "xai" });
  assert.equal(voiceModelOf(prefs, true), "xai");
  assert.equal(short(botVoice(old, prefs, true)), "piper/kristin 1.3");
  assert.deepEqual(newBotVoice(prefs, true), { source: "xai", id: "eve", name: "Eve", speed: 1 });
  assert.deepEqual(newBotVoice(reopened({ voicePack: "kokoro", speaker: "bf_emma" }), true), { source: "kokoro", id: "af_heart", name: "Heart", speed: 1 });
});

test("a Bot's own voice survives a restart, and a source from a newer Skydocked does not lose the Bot", () => {
  const bot = freshBot("a", { name: "A", shape: "gem", color: "pink", voice: { source: "xai", id: "rex", name: "Rex", speed: 0.8 } });
  assert.deepEqual(parseBot(JSON.parse(JSON.stringify(bot))).voice, bot.voice);
  assert.deepEqual(parseBot({ ...bot, voice: { ...bot.voice, source: "tomorrow" } }).voice, { name: "Rex", speed: 0.8 });
  assert.equal(short(botVoice(bot.voice, reopened({ speech: "deepgram" }), true)), "xai/rex 0.8");
});

const found = (change) => ({ packs: [], keys: {}, system: false, listed: {}, ...change });
test("only voices that can speak now are offered, with the account's own list where there is one", () => {
  assert.deepEqual(readyVoices(found({ packs: null, system: null })), []);
  assert.deepEqual(readyVoices(found({ packs: ["piper"] })).map(({ name }) => name), ["Kristin"]);
  assert.equal(readyVoices(found({ packs: ["piper", "kitten", "kokoro"], keys: { xai: true, gemini: false } })).length, 38);
  const listed = { elevenlabs: [{ id: "mine", name: "My clone" }, { id: "CwhRBWXzGAHq8TQ4Fs17", name: "Roger" }] };
  assert.deepEqual(readyVoices(found({ keys: { elevenlabs: true }, listed })).map(({ name, note }) => [name, note]), [["My clone", ""], ["Roger", "Casual, easygoing"]]);
});

test("a voice that went away says why, and nothing is said before Skydocked has looked", () => {
  const rex = { source: "xai", id: "rex", name: "Rex" };
  const emma = { source: "kokoro", id: "bf_emma", name: "Emma" };
  assert.equal(troubleWith(rex, found({})), null);
  assert.equal(troubleWith(emma, found({ packs: null })), null);
  assert.equal(troubleWith(rex, found({ keys: { xai: false } })), "Rex needs an API key for xAI.");
  assert.equal(troubleWith(emma, found({ packs: ["piper"] })), "Emma needs Kokoro, which is not downloaded.");
  assert.equal(troubleWith(emma, found({ packs: ["kokoro"] })), null);
  assert.equal(troubleWith(rex, found({ keys: { xai: true }, listed: { xai: [{ id: "eve", name: "Eve" }] } })), "xAI no longer has the voice Rex.");
  assert.equal(troubleWith(rex, found({ keys: { xai: true }, listed: { xai: [{ id: "Rex", name: "Rex" }] } })), null);
});

test("the catalog has one entry per voice and short notes, and matches what the engines accept", () => {
  for (const from of VOICE_SOURCES) {
    const voices = CATALOG[from];
    assert.equal(new Set(voices.map(({ id }) => id)).size, voices.length, from);
    for (const { name, note } of voices) assert.ok(name && note.split(/,? /).length <= (from === "system" ? 4 : 2), `${from} ${name}: ${note}`);
  }
  const rust = source("src-tauri/src/kokoro.rs");
  const accepted = [...rust.slice(rust.indexOf("fn speaker("), rust.indexOf("fn pauses(")).matchAll(/\("(\w+)", (?:\d+)\)/g)].map(([, id]) => id);
  const local = ["legacy", "paradee", "pico", "northern", "supertonic", "piper", "kitten", "kokoro"].flatMap((pack) => CATALOG[pack].map(({ id }) => id));
  assert.deepEqual(accepted, local);
  const hosted = source("src/voice/speech.ts");
  for (const from of ["xai", "gemini", "elevenlabs", "deepgram"]) assert.ok(hosted.includes(`${from}: '${defaultVoice(from).id}'`), `the first voice of ${from}`);
  assert.ok(source("src/voice/voices.ts").includes(`'${SAMPLE_LINE}'`), "agentd and the page say the same line");
});

test("the conversation filter keeps the nine exact offline speakers and their saved pack IDs", () => {
  const packs = ["kokoro", "paradee", "supertonic", "pico", "northern", "kitten", "piper"];
  const picks = readyVoices(found({ packs, keys: { gemini: true, elevenlabs: true } })).filter(isConversationVoice);
  assert.deepEqual(picks.map(({ source, id }) => source + "/" + id).sort(), [
    "kokoro/bf_emma", "kokoro/bm_george", "northern/northern_english_male", "paradee/am_puck", "paradee/bm_fable",
    "pico/Otis", "supertonic/F1", "supertonic/F5", "supertonic/M4",
  ]);
  for (const { source, id, name } of picks) {
    const voice = { source, id, name, speed: 1 };
    assert.equal(providerOf(source), "kokoro");
    assert.deepEqual(speechOf(voice), { pack: source, voice: id });
    const bot = freshBot("a", { name: "A", shape: "gem", color: "pink", voice });
    assert.deepEqual(parseBot(JSON.parse(JSON.stringify(bot))).voice, voice);
    assert.equal(newBotVoice(reopened({ voiceModel: source }), true).source, source);
  }
  assert.equal(readyVoices(found({ packs: ["supertonic"] })).filter(isConversationVoice).length, 3);
});

test("Kokoro never offers the retired voices, even with another pack installed", () => {
  for (const packs of [["kokoro"], ["kokoro", "kitten"], ["paradee", "kokoro"]]) {
    const kokoro = readyVoices(found({ packs })).filter(voice => voice.source === "kokoro");
    assert.ok(kokoro.some(voice => voice.id === "bf_emma"));
    for (const id of ["am_santa", "bm_fable"]) assert.ok(!kokoro.some(voice => voice.id === id), id);
  }
});
