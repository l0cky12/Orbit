import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { conversation, checkRoute, spokenSentences } = await load("/src/core/voice/call.ts");
const { firstSpeech } = await load("/src/core/voice/read-aloud.ts");
const tick = () => new Promise(setImmediate);

function fixture(t) {
  const sent = [], stops = [], heard = [], failed = [], statuses = [];
  const call = conversation({
    send(id, text, owner) {
      const request = Promise.withResolvers();
      sent.push({ id, text, owner, ...request });
      return request.promise;
    },
    async stop(id) { stops.push(id); },
    play(sentences, ended) {
      const clip = { sentences, ended, paused: false, pause() { this.paused = true; }, resume() { this.paused = false; }, stopped: false, stop() { this.stopped = true; } };
      heard.push(clip);
      return clip;
    },
    fail(error) { failed.push(error.message); call.close(); },
    status(value) { statuses.push(value); },
  });
  t.after(call.close);
  let seq = 0;
  const event = (kind, data) => call.event({ kind, seq: ++seq, ...data });
  const say = (text) => call.input({ kind: "transcript", text });
  const start = (turnId = sent.at(-1).id) => event("turn_started", { turnId });
  const answer = (text) => event("assistant_message", { content: [{ type: "thinking", text: "internal" }, { type: "text", text }] });
  const end = (status = "completed") => event("turn_ended", { status });
  return { call, sent, stops, heard, failed, statuses, event, say, start, answer, end };
}

test("offline calls reject external stages, unknown executables and system voices", () => {
  assert.equal(firstSpeech(true), "kokoro");
  assert.equal(firstSpeech(false), "system");
  for (const runtime of ["server", "file", "cloud"]) assert.throws(() => checkRoute("offline", { runtime }, "kokoro"));
  for (const output of ["system", "xai", "deepgram", "gemini", "elevenlabs", "off"]) assert.throws(() => checkRoute("offline", { runtime: "model" }, output));
  checkRoute("offline", { runtime: "model" }, "kokoro");
  checkRoute("standard", { runtime: "cloud" }, "deepgram");
});

test("speak short sentences without links, code blocks or markdown", () => {
  assert.deepEqual(spokenSentences("**Good!** See [details](https://example.org).\n```sh\nrm file\n```"), ["Good!", "See details."]);
  assert.deepEqual(spokenSentences("!!!"), []);
});

test("four hands-free turns, replay, barge-in, stale audio and hangup", (t) => {
  const { call, say, start, answer, end, sent, heard, stops } = fixture(t);
  say("My dog's name is Pepper.");
  start("history"); answer("Old reply"); end();
  start(); answer("I remember."); end();
  assert.deepEqual(heard.map((a) => a.sentences), [["I remember."]]);
  call.input({ kind: "speech" });
  assert.ok(heard[0].paused);
  say("What was her name?"); start(); answer("Pepper."); answer("Nice name."); end();
  heard[0].ended();
  assert.equal(heard.length, 2);
  heard[1].ended();
  assert.deepEqual(heard[2].sentences, ["Nice name."]);
  say("What if it rains?"); start(); answer("Pack a towel.");
  call.input({ kind: "speech" });
  assert.ok(heard[3].paused);
  say("What about her paws?");
  assert.ok(heard[3].stopped);
  assert.equal(sent.length, 3);
  answer("Late"); end("cancelled");
  assert.equal(sent.length, 4);
  assert.deepEqual(stops, [sent[2].id]);
  start(); answer("Dry them."); end();
  assert.equal(heard.length, 5);
  call.close(); say("gone"); answer("gone");
  assert.ok(heard[4].stopped);
  assert.equal(sent.length, 4);
  assert.equal(new Set(sent.map((s) => s.id)).size, 4);
});

test("cancellation before acknowledgement targets just that request, even after hangup", async (t) => {
  const { call, say, stops, sent } = fixture(t);
  say("one"); call.input({ kind: "speech" }); call.close();
  assert.deepEqual(stops, []);
  sent[0].resolve(); await tick();
  assert.deepEqual(stops, [sent[0].id]);
});

test("approval stays visible and spoken consent cannot grant it", (t) => {
  const { call, say, start, event, sent, stops } = fixture(t);
  say("Write a note"); start();
  event("waiting_approval", { callId: "write" });
  call.input({ kind: "speech" }); say("yes"); call.close();
  assert.equal(sent.length, 1);
  assert.deepEqual(stops, []);
});

test("a daemon-approved action does not ask for review in a voice call", (t) => {
  const { say, start, event, statuses } = fixture(t);
  say("Write a note"); start();
  event("tool_call", { callId: "write", access: "needs_approval", policyReason: "Allowed by the tool rule" });
  assert.equal(statuses.includes("Review in chat"), false);
  event("tool_call", { callId: "other", access: "needs_approval" });
  assert.equal(statuses.at(-1), "Review in chat");
});

test("silence, muted audio and device loss never send a transcript", (t) => {
  const { call, say, sent, failed } = fixture(t);
  call.input({ kind: "silence" }); say("  ");
  call.mute(true); say("muted"); call.mute(false);
  call.input({ kind: "error", message: "microphone disconnected" });
  say("late");
  assert.equal(sent.length, 0);
  assert.deepEqual(failed, ["microphone disconnected"]);
});

test("a refused turn is never retried", async (t) => {
  const { sent, say, failed } = fixture(t);
  say("write once");
  sent[0].reject(new Error("network lost")); await tick();
  assert.deepEqual(failed, ["network lost"]);
  assert.equal(sent.length, 1);
});

test("false starts preserve thinking, queued replies and current sound", (t) => {
  const { call, say, start, answer, end, heard, stops } = fixture(t);
  say("wait"); start();
  call.input({ kind: "speech" });
  answer("Still here."); end();
  assert.equal(heard.length, 0);
  call.input({ kind: "silence" });
  assert.equal(heard.length, 1);
  call.input({ kind: "speech" });
  assert.ok(heard[0].paused);
  call.input({ kind: "silence" });
  assert.ok(!heard[0].paused && !heard[0].stopped);
  assert.deepEqual(stops, []);
});

test("an unrelated tool result cannot release outstanding approvals", (t) => {
  const { call, say, start, event, sent, stops } = fixture(t);
  say("Do two things"); start();
  for (const callId of ["a", "b"]) event("waiting_approval", { callId });
  event("approval_decided", { callId: "a", decision: "deny" });
  event("tool_result", { callId: "other" });
  say("yes"); call.close();
  assert.deepEqual(stops, []);
  assert.equal(sent.length, 1);
});

test("new installs default to Heart and existing Maple installs retain their speaker", async () => {
  const { localSpeech, recommendedPack } = await load("/src/core/voice/local-speech.ts");
  assert.deepEqual(localSpeech({ voicePack: "legacy" }), { pack: "legacy", voice: "af_maple" });
  assert.deepEqual(localSpeech({}), { pack: "kokoro", voice: "af_heart" });
  assert.deepEqual(localSpeech({ voicePack: "piper", speaker: "bm_george" }), { pack: "piper", voice: "kristin" });
  assert.deepEqual(localSpeech({ voicePack: "kokoro", speaker: "af_bella" }), { pack: "kokoro", voice: "af_bella" });
  assert.deepEqual(localSpeech({ voicePack: "kitten", speaker: "af_bella" }), { pack: "kitten", voice: "Jasper" });
  assert.deepEqual(localSpeech({ voicePack: "kitten", kittenSpeaker: "Luna" }), { pack: "kitten", voice: "Luna" });
  assert.equal(recommendedPack({ cores: 4, physicalCores: 2, memory: 16_000 }), "piper");
  assert.equal(recommendedPack({ cores: 24, physicalCores: 12, memory: 4_000 }), "piper");
  assert.equal(recommendedPack({ cores: 8, physicalCores: 4, memory: 8_000 }), "kokoro");
  assert.equal(recommendedPack({ cores: 24, physicalCores: 12, memory: 65_000 }), "kokoro");
  assert.equal(recommendedPack({ cores: 4, memory: 8_000 }), "kokoro");
  assert.equal(recommendedPack({ cores: 0, memory: 0 }), "kokoro");
});

test("voice storage includes the runtime for the detected architecture", async () => {
  const { storageOf } = await load("/src/core/voice/local-speech.ts");
  assert.equal(storageOf("kitten", false, "x86_64"), "41 MB download · 78 MB on disk.");
  assert.equal(storageOf("kitten", true, "aarch64"), "85 MB on disk.");
  assert.equal(storageOf("kokoro", false), "360 to 363 MB download · 434 to 441 MB on disk.");
});

test("read the label or say link without spelling out tracking parameters", () => {
  assert.deepEqual(spokenSentences("## Look here!\n- See https://example.org/a?x=1&b=2. Then try [Skydocked](https://example.org)."), ["Look here!", "See link.", "Then try Skydocked."]);
  assert.deepEqual(spokenSentences("Try <https://example.org/test>. Is 5 > 2?"), ["Try link.", "Is 5 > 2?"]);
});

test("Kokoro keeps a brief opening with its reply without buffering a long answer", async () => {
  const { callPhrases } = await load("/src/core/voice/local-speech.ts");
  assert.deepEqual(callPhrases(["Pebble!", "That's your cat's name.", "What's next?"]), ["Pebble! That's your cat's name.", "What's next?"]);
  const longer = ["Sure.", "The train arrives at the station in time for your connecting bus."];
  assert.equal(callPhrases(longer), longer);
  assert.deepEqual(callPhrases(["Yes."]), ["Yes."]);
});

test("common titles do not add a pause before a name", () => {
  assert.deepEqual(spokenSentences("Dr. Green lives in St. Louis. Is it 3.5 miles away?"), ["Dr. Green lives in St. Louis.", "Is it 3.5 miles away?"]);
});

test("a tool stays with its caller while a second reply plays, even if the tool finishes first", t => {
  const { say, start, event, sent, heard, stops, failed } = fixture(t);
  say("Read notes"); start();
  const owner = sent[0].id;
  event("tool_started", { turnId: owner, callId: "read" });
  say("Capital of France?"); start();
  const second = sent[1].id;
  assert.equal(sent[1].owner, owner);
  assert.deepEqual(stops, []);
  const answer = (turnId, text) => event("assistant_message", { turnId, content: [{ type: "text", text }] });
  answer("another-call", "Wrong call.");
  event("tool_result", { turnId: owner, callId: "read", status: "ok" });
  answer(owner, "Blue heron.");
  event("turn_ended", { turnId: owner, status: "completed" });
  assert.equal(heard.length, 0);
  answer(second, "Paris.");
  event("turn_ended", { turnId: second, status: "completed" });
  heard[0].ended();
  answer(owner, "Blue heron.");
  assert.deepEqual(heard.map(clip => clip.sentences), [["Paris."], ["Blue heron."]]);
  assert.deepEqual(failed, []);
});

test("barge-in stops only the side answer and hang-up stops both owned turns without late playback", t => {
  const { call, say, start, event, sent, heard, stops } = fixture(t);
  say("Read notes"); start();
  const owner = sent[0].id;
  event("tool_started", { turnId: owner, callId: "read" });
  say("Capital of France?"); start();
  say("Actually, Spain?");
  assert.deepEqual(stops, [sent[1].id]);
  event("turn_ended", { turnId: sent[1].id, status: "cancelled" });
  start();
  assert.equal(sent[2].owner, owner);
  call.close();
  assert.deepEqual(stops, [sent[1].id, sent[2].id, owner]);
  event("assistant_message", { turnId: owner, content: [{ type: "text", text: "late" }] });
  assert.equal(heard.length, 0);
});

test("an unrelated question leaves the approval on screen after the answer and hang-up", t => {
  const { call, say, start, event, sent, heard, stops, statuses } = fixture(t);
  say("Write a note"); start();
  event("waiting_approval", { turnId: sent[0].id, callId: "write" });
  say("Capital of France?"); start();
  assert.equal(sent[1].owner, sent[0].id);
  event("assistant_message", { turnId: sent[1].id, content: [{ type: "text", text: "Paris." }] });
  event("turn_ended", { turnId: sent[1].id, status: "completed" });
  heard[0].ended();
  assert.equal(statuses.at(-1), "Review in chat");
  say("yes");
  call.close();
  assert.equal(sent.length, 2);
  assert.deepEqual(stops, []);
});
