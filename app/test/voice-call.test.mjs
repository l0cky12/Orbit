import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { conversation, checkRoute, spokenSentences } = await load("/src/core/voice/call.ts");
const { firstSpeech } = await load("/src/core/voice/read-aloud.ts");
const tick = () => new Promise(setImmediate);

/** A voice that the test plays by hand: `hear(n)` finishes the next n sentences. */
function createVoice() {
  let queue = [], heard = [];
  return {
    said: [], cuts: 0, isPaused: false,
    say(sentences) { queue.push(...sentences); this.said.push(...sentences); },
    pause() { this.isPaused = true; },
    resume() { this.isPaused = false; },
    cut() { this.cuts++; const left = queue.length > 0; queue = []; return left ? heard.join(" ") : null; },
    next() { heard = []; },
    hear(count = queue.length) { heard.push(...queue.splice(0, count)); },
    get wasHeard() { return heard.length > 0; },
    get isBusy() { return queue.length > 0; },
  };
}

function fixture(t, { hearsItself = false } = {}) {
  const sent = [], failed = [], statuses = [], voice = createVoice();
  const call = conversation({
    voice,
    hearsItself: () => hearsItself,
    send(turn) {
      const request = Promise.withResolvers();
      sent.push({ ...turn, ...request });
      return request.promise;
    },
    hangUp() { call.close(); },
    fail(error) { failed.push(error.message); call.close(); },
    status(value) { statuses.push(value); },
  });
  t.after(call.close);
  const update = (kind, data = {}, turnId = sent.at(-1).turnId) => call.update({ kind, turnId, ...data });
  const speak = (text, goesOn = false) => { call.input({ kind: "speech" }); call.input({ kind: "transcript", text, goesOn }); };
  const answer = (text) => update("say", { text });
  const end = (status = "completed") => update("ended", { status });
  return { call, sent, failed, statuses, voice, update, speak, answer, end };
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

test("each sentence is spoken as it arrives, and only for the current turn", (t) => {
  const { speak, sent, voice, answer, end, update, statuses } = fixture(t);
  speak("Can you hear me?");
  assert.deepEqual(sent.map(({ text, heard, joins }) => [text, heard, joins]), [["Can you hear me?", undefined, undefined]]);
  assert.equal(statuses.at(-1), "Thinking");
  answer("Yes, I can hear you. ");
  assert.deepEqual(voice.said, ["Yes, I can hear you."]);
  assert.equal(statuses.at(-1), "Speaking");
  update("say", { text: "Old reply." }, "another turn");
  answer("What do **you** need?");
  assert.deepEqual(voice.said, ["Yes, I can hear you.", "What do you need?"]);
  end();
  voice.hear();
  speak("Nothing.");
  assert.equal(sent.at(-1).heard, undefined);
  assert.equal(statuses.includes("Listening"), false);
});

test("words after a pause in a sentence join it while nothing was heard", (t) => {
  const { speak, sent, voice, answer } = fixture(t);
  speak("I want to book a table.");
  answer("For how many? ");
  speak("I want to book a table for Friday night.", true);
  assert.deepEqual(sent.map(({ text, joins, heard }) => ({ text, joins, heard })), [
    { text: "I want to book a table.", joins: undefined, heard: undefined },
    { text: "I want to book a table for Friday night.", joins: true, heard: undefined },
  ]);
  assert.equal(voice.isBusy, false);
  speak("At seven.");
  assert.equal(sent.at(-1).text, "I want to book a table for Friday night. At seven.");
});

test("a noise after a sentence changes nothing, and new words after an answer stand alone", (t) => {
  const { speak, sent, voice, answer } = fixture(t);
  speak("Tell me a story.");
  speak("Tell me a story.", true);
  assert.equal(sent.length, 1);
  answer("Once there was a fox. ");
  voice.hear(1);
  speak("Tell me a story. No, stop.", true);
  assert.deepEqual([sent.length, sent.at(-1).text, sent.at(-1).joins], [2, "No, stop.", undefined]);
});

test("an interruption cuts the voice at once and tells what was heard", (t) => {
  const { call, speak, sent, voice, answer, end, update } = fixture(t);
  speak("Tell me a story");
  answer("Once there was a fox. It lived in a wood. ");
  end();
  voice.hear(1);
  call.input({ kind: "speech" });
  assert.ok(!voice.isPaused, "the answer goes on until the words are known");
  call.input({ kind: "transcript", text: "Stop." });
  assert.deepEqual([sent.at(-1).text, sent.at(-1).heard, sent.at(-1).joins], ["Stop.", "Once there was a fox.", undefined]);
  update("say", { text: "Late." }, sent[0].turnId);
  assert.equal(voice.said.includes("Late."), false);
});

test("a request cuts the answer off, and the Bot learns what was heard", (t) => {
  for (const words of ["Hey, change your report to use bullet points.", "What was its name?", "No, the other one."]) {
    const { speak, sent, voice, answer } = fixture(t);
    speak("Tell me a story");
    answer("Once there was a fox. It lived in a wood. ");
    voice.hear(1);
    if (words === "No.") { speak(words); assert.equal(voice.isBusy, true, "a lone word can be a nod"); continue; }
    speak(words);
    assert.deepEqual([sent.at(-1).text, sent.at(-1).heard, voice.isBusy], [words, "Once there was a fox.", false]);
  }
});

test("a sentence that began with a nod cuts the answer with all of its words", (t) => {
  const { speak, sent, voice, answer } = fixture(t);
  speak("Tell me a story");
  answer("Once there was a fox. It lived in a wood. ");
  voice.hear(1);
  speak("Right.");
  speak("Okay");
  assert.equal(sent.length, 1);
  speak("Okay, change the ending.", true);
  assert.deepEqual([sent.length, sent[1].text], [2, "Right. Okay, change the ending."]);
});

test("a nod does not cut the answer that the caller hears, and is taken after it", (t) => {
  const { call, speak, sent, voice, answer, end, statuses } = fixture(t);
  speak("Tell me a story");
  answer("Once there was a fox. ");
  voice.hear(1);
  answer("It lived in a wood. Shall I go on? ");
  call.input({ kind: "speech" });
  assert.ok(!voice.isPaused);
  assert.equal(statuses.at(-1), "Speaking");
  call.input({ kind: "transcript", text: "Uh-huh." });
  speak("Okay, got it.");
  end();
  assert.equal(voice.cuts, 1, "only the first turn clears the voice");
  assert.equal(sent.length, 1);
  voice.hear();
  call.spoke();
  assert.deepEqual([sent.length, sent[1].text, sent[1].heard, sent[1].joins], [2, "Uh-huh. Okay, got it.", undefined, undefined]);
  assert.equal(statuses.at(-1), "Thinking");
  speak("Okay, got it. And its age?", true);
  assert.deepEqual([sent[2].text, sent[2].joins], ["Uh-huh. Okay, got it. And its age?", true]);
});

test("a question in the words of the bot is answered when echo is cancelled", (t) => {
  const { speak, sent, voice, answer, end } = fixture(t);
  speak("What is the plan?");
  answer("The car is ready. At two, the design review starts. ");
  end();
  voice.hear(1);
  speak("Who is at the design review?");
  assert.equal(sent.at(-1).text, "Who is at the design review?");
});

test("a nod to a statement and a stray word of the bot are no message, and another word is", (t) => {
  const { call, speak, sent, voice, answer, end } = fixture(t);
  speak("Tell me a story");
  answer("Once there was a fox. It lived in a wood. ");
  end();
  voice.hear(1);
  for (const word of ["Mm-hmm.", "Yeah.", "Fox."]) speak(word);
  voice.hear();
  call.spoke();
  assert.equal(sent.length, 1);
  speak("Tell me more about it");
  answer("It was red. It ran. ");
  end();
  voice.hear(1);
  speak("Louder.");
  voice.hear();
  call.spoke();
  assert.equal(sent.at(-1).text, "Louder.");
});

test("words that wait are kept while the caller still talks, and grow with their sentence", (t) => {
  const { call, speak, sent, voice, answer, end } = fixture(t);
  speak("Tell me a story");
  answer("Once there was a fox. ");
  voice.hear(0);
  answer("It slept. ");
  voice.hear(1);
  end();
  speak("Yeah.");
  call.input({ kind: "speech" });
  voice.hear();
  call.spoke();
  assert.equal(sent.length, 1);
  call.input({ kind: "transcript", text: "Yeah. What was its name?", goesOn: true });
  assert.deepEqual(sent.map(({ text }) => text), ["Tell me a story", "Yeah. What was its name?"]);
});

test("a microphone without echo cancellation that hears the bot never makes a turn", (t) => {
  const { call, speak, sent, voice, answer, end } = fixture(t, { hearsItself: true });
  speak("Can you hear me?");
  answer("Yes, I can hear you. ");
  voice.hear(0);
  answer("What would you like to talk about today? ");
  end();
  voice.hear(1);
  speak("yes I can hear you");
  speak("What would you like to walk about today?");
  call.input({ kind: "speech" });
  voice.hear();
  call.spoke();
  call.input({ kind: "transcript", text: "talk about today" });
  assert.equal(sent.length, 1);
  speak("Talk about today.");
  assert.equal(sent.at(-1).text, "Talk about today.", "the same words count once the bot is quiet");
});

test("a stop word ends an answer at once, with the words after it", (t) => {
  for (const words of ["Wait, I meant Friday.", "Okay, stop.", "hold on", "Never mind."]) {
    const { speak, sent, voice, answer } = fixture(t);
    speak("Book a table");
    answer("For Thursday then. ");
    voice.hear(0);
    answer("At seven. ");
    voice.hear(1);
    speak(words);
    assert.deepEqual([sent.at(-1).text, sent.at(-1).heard, voice.isBusy], [words, "For Thursday then.", false]);
  }
});

test("a noise or a nod while the Bot thinks does not start its work over", (t) => {
  const { call, speak, sent, voice, answer, statuses } = fixture(t);
  speak("What should I pack for a walk?");
  call.input({ kind: "speech" });
  call.input({ kind: "silence" });
  for (const words of ["Mm.", "Uh", "Thank you.", "Okay.", "Yeah."]) speak(words);
  // The whole sentence is recognized again when a noise follows it closely.
  for (const words of ["What should I pack, for a walk?", "What should I pack for a walk? Mm.", "What should I pack for a walk? Thank you."]) speak(words, true);
  assert.deepEqual(sent.map(({ text }) => text), ["What should I pack for a walk?"]);
  assert.equal(statuses.at(-1), "Thinking");
  answer("Bring water.");
  assert.deepEqual(voice.said, ["Bring water."]);
});

test("real words while the Bot thinks still join the question or replace it", (t) => {
  const { speak, sent } = fixture(t);
  speak("What should I pack for a walk?");
  speak("What should I pack for a walk tomorrow?", true);
  speak("Yeah, and for the dog?");
  speak("Louder.");
  assert.deepEqual(sent.map(({ text }) => text), [
    "What should I pack for a walk?",
    "What should I pack for a walk tomorrow?",
    "What should I pack for a walk tomorrow? Yeah, and for the dog?",
    "What should I pack for a walk tomorrow? Yeah, and for the dog? Louder.",
  ]);
});

test("a noise only holds the voice", (t) => {
  const { call, speak, sent, voice, answer } = fixture(t);
  speak("Hello");
  answer("Hi there. ");
  call.input({ kind: "speech" });
  assert.ok(voice.isPaused);
  call.input({ kind: "silence" });
  assert.ok(!voice.isPaused);
  assert.ok(voice.isBusy);
  assert.equal(sent.length, 1);
});

test("approval stays visible and spoken consent cannot grant it", (t) => {
  const { speak, sent, update, statuses } = fixture(t);
  speak("Write a note");
  update("waiting");
  assert.equal(statuses.at(-1), "Review in chat");
  speak("yes");
  assert.equal(sent.length, 1);
  assert.equal(statuses.at(-1), "Review in chat");
  update("resumed");
  assert.equal(statuses.at(-1), "Thinking");
  speak("and close the window");
  assert.equal(sent.length, 2);
});

test("only an unmuted standalone end call stops the conversation, even during an approval", (t) => {
  const { call, speak, sent, update, failed } = fixture(t);
  call.mute(true);
  speak("End call");
  call.mute(false);
  speak("What does end call mean?");
  update("waiting");
  speak("  END CALL! ");
  speak("Still there?");
  assert.deepEqual(sent.map(({ text }) => text), ["What does end call mean?"]);
  assert.deepEqual(failed, []);
});

test("silence, muted audio and device loss never send a transcript", (t) => {
  const { call, speak, sent, failed } = fixture(t);
  call.input({ kind: "speech" }); call.input({ kind: "silence" }); speak("  ");
  call.mute(true); speak("muted"); call.mute(false);
  call.input({ kind: "error", message: "microphone disconnected" });
  speak("late");
  assert.equal(sent.length, 0);
  assert.deepEqual(failed, ["microphone disconnected"]);
});

for (const extra of [0, 1, 600_000]) {
  test(`a silence of ${90_000 + extra} ms shows as work and never ends the call`, (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { speak, update, answer, statuses, failed, voice } = fixture(t);
    speak("Do deep research on this");
    t.mock.timers.tick(89_999);
    assert.equal(statuses.at(-1), "Thinking");
    t.mock.timers.tick(1);
    assert.equal(statuses.at(-1), "Still working");
    t.mock.timers.tick(extra);
    assert.equal(statuses.at(-1), "Still working");
    update("acting");
    assert.equal(statuses.at(-1), "Thinking");
    answer("Bell Rock.");
    assert.deepEqual([failed, voice.said], [[], ["Bell Rock."]]);
  });
}

test("thanks and goodbye leave work alone, and only new wishes replace it", (t) => {
  const { speak, sent, voice, answer, end } = fixture(t);
  speak("Do deep research on this");
  answer("On it. ");
  voice.hear();
  for (const words of ["Thanks.", "Okay, great, thank you! Bye.", "Perfect", "Thanks, bye bye.", "All right, talk to you later."]) speak(words);
  assert.equal(sent.length, 1);
  speak("Thanks. Bye. But only the first one", true);
  assert.deepEqual([sent.length, sent.at(-1).text], [2, "Thanks. Bye. But only the first one"]);
  end();
  speak("Thanks.");
  assert.equal(sent.at(-1).text, "Thanks.");
});

test("thanks over an answer never become a message, and what was held before them is not lost", (t) => {
  const { speak, sent, voice, answer, end, call } = fixture(t);
  speak("Name the lighthouses");
  answer("Bell Rock. Fastnet. ");
  voice.hear(1);
  for (const words of ["Perfect", "Thanks, bye."]) speak(words);
  assert.deepEqual([sent.length, voice.cuts], [1, 1], "the answer goes on");
  end();
  voice.hear();
  call.spoke();
  assert.equal(sent.length, 1);

  speak("And the tallest?");
  answer("Fastnet. Which one next?");
  voice.hear(1);
  for (const words of ["Skerryvore", "Thanks."]) speak(words);
  end();
  voice.hear();
  call.spoke();
  assert.deepEqual([sent.length, sent.at(-1).text], [3, "Skerryvore Thanks."]);
});

test("a refused turn is never retried, and a replaced one is not a failure", async (t) => {
  const { sent, speak, failed } = fixture(t);
  speak("one"); speak("two");
  sent[0].reject(new Error("replaced")); await tick();
  assert.deepEqual(failed, []);
  sent[1].reject(new Error("network lost")); await tick();
  assert.deepEqual(failed, ["network lost"]);
  assert.equal(sent.length, 2);
});

test("a failed answer and a call that agentd ended stop the voice", (t) => {
  const first = fixture(t);
  first.speak("Hello"); first.answer("Hi. "); first.end("failed");
  assert.equal(first.failed.length, 1);
  assert.equal(first.voice.isBusy, false);
  const second = fixture(t);
  second.call.update({ kind: "over" });
  assert.match(second.failed[0], /call ended/);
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
  assert.equal(storageOf("supertonic", false, "x86_64", true), "495 MB download · 423 MB on disk.");
  assert.equal(storageOf("paradee", true, "x86_64", true), "32 MB on disk.");
  assert.equal(storageOf("kitten", false, "x86_64"), "41 MB download · 78 MB on disk.");
  assert.equal(storageOf("kitten", true, "aarch64"), "85 MB on disk.");
  assert.equal(storageOf("kokoro", false), "360 to 363 MB download · 434 to 441 MB on disk.");
});

test("read the label or say link without spelling out tracking parameters", () => {
  assert.deepEqual(spokenSentences("## Look here!\n- See https://example.org/a?x=1&b=2. Then try [Skydocked](https://example.org)."), ["Look here!", "See link.", "Then try Skydocked."]);
  assert.deepEqual(spokenSentences("Try <https://example.org/test>. Is 5 > 2?"), ["Try link.", "Is 5 > 2?"]);
});

test("common titles do not add a pause before a name", () => {
  assert.deepEqual(spokenSentences("Dr. Green lives in St. Louis. Is it 3.5 miles away?"), ["Dr. Green lives in St. Louis.", "Is it 3.5 miles away?"]);
});

test("an action goes on while its caller asks something else, and its answer waits for its turn", (t) => {
  const { speak, sent, voice, update, answer, end, failed } = fixture(t);
  speak("Read notes");
  const owner = sent[0].turnId;
  update("acting");
  speak("Capital of France?");
  assert.deepEqual([sent[1].aside, sent[1].joins, voice.cuts > 0], [true, undefined, true]);
  update("say", { text: "Wrong call." }, "another call");
  update("resumed", {}, owner);
  update("say", { text: "Blue heron." }, owner);
  update("ended", { status: "completed" }, owner);
  assert.deepEqual(voice.said, []);
  answer("Paris.");
  end();
  assert.deepEqual(voice.said, ["Paris.", "Blue heron."]);
  voice.hear();
  speak("Thanks.");
  assert.deepEqual([sent[2].aside, sent[2].heard], [undefined, undefined]);
  assert.deepEqual(failed, []);
});

test("new words replace only the answer on the side, and a spoken stop ends the action", (t) => {
  const { speak, sent, update, answer } = fixture(t);
  speak("Read notes");
  update("acting");
  speak("Capital of France?");
  speak("Actually, Spain?");
  assert.deepEqual([sent[2].aside, sent[2].joins, sent[2].text], [true, true, "Capital of France? Actually, Spain?"]);
  answer("Madrid.");
  speak("Stop that.");
  assert.equal(sent[3].aside, undefined);
});

test("a question on the side leaves the approval on screen, and yes or no never answers it", (t) => {
  const { speak, sent, voice, update, answer, end, statuses, call } = fixture(t);
  speak("Write a note");
  const owner = sent[0].turnId;
  update("waiting");
  for (const word of ["yes", "No.", "Approve", "cancel"]) speak(word);
  assert.equal(sent.length, 1);
  speak("Capital of France?");
  assert.equal(sent[1].aside, true);
  answer("Paris.");
  end();
  voice.hear();
  call.spoke();
  assert.equal(statuses.at(-1), "Review in chat");
  speak("yes");
  assert.equal(sent.length, 2);
  update("resumed", {}, owner);
  assert.equal(statuses.at(-1), "Thinking");
});

test("a failed answer on the side does not end the call while the action goes on", (t) => {
  const { speak, sent, update, end, failed, voice } = fixture(t);
  speak("Read notes");
  const owner = sent[0].turnId;
  update("acting");
  speak("Capital of France?");
  end("failed");
  assert.deepEqual(failed, []);
  update("say", { text: "Blue heron." }, owner);
  assert.deepEqual(voice.said, ["Blue heron."]);
});
