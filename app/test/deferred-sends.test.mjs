import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, channel, openUsedWindow, settled } from "./shell.mjs";
import { load } from "./vite.mjs";

await openUsedWindow("");
Object.assign(document, { querySelectorAll: () => [], getElementById: () => ({}), querySelector: () => null });
answers.follow = ({ updates }) => {
  const update = channel(updates);
  update({ kind: "opening", lastSeq: 23 });
  update({ kind: "events", events: [17, 23].map((seq) => ({
    seq, at: new Date().toISOString(), kind: "assistant_message", content: [{ type: "text", text: "Question" }],
  })) });
};
answers.save_document = () => {};

const { core, start, view } = await load("/src/ui/session.ts");
const { deleteBot, selectBot, sendMessage, startOver, writeMessage } = await load("/src/ui/actions.ts");
const { providers } = await load("/src/ui/models.ts");
const { sampleOverview, signedOutOverview } = await load("/src/core/providers/sample.ts");
const { pending } = await load("/src/core/attachments/pending.ts");
const { sendWithFiles } = await load("/src/components/chat/attachments.ts");
await start();

function setup() {
  const id = core.createBot({ name: "Ray", color: "blue", shape: "crest" });
  selectBot(id);
  view.set({ prefs: { ...view.get().prefs, picksModel: true }, replyTargets: { [id]: "t17" } });
  writeMessage(id, "Answer");
  providers.set({ overview: null, configured: null });
  const lookup = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const sent = [];
  answers.provider_overview = () => lookup.promise;
  answers.forget_bot = answers.reset_conversations = () => gate.promise;
  answers.send_message = (request) => void sent.push(request);
  return { id, gate, lookup, sent };
}

for (const reset of [false, true]) {
  for (const providerFirst of [false, true]) {
    for (const accepted of [false, true]) {
      test(`${reset ? "Reset" : "Delete"} ${accepted ? "cancels" : "resumes"} deferred sends when providers finish ${providerFirst ? "first" : "last"}`, async () => {
        const { id, gate, lookup, sent } = setup();
        sendMessage("Answer");
        sendMessage("Second");
        const loaded = providers.load();
        const changing = reset ? startOver() : deleteBot(id);
        if (providerFirst) {
          lookup.resolve(sampleOverview);
          await loaded;
          await settled();
        }
        assert.equal(view.get().drafts[id], "");
        assert.deepEqual(sent, []);
        if (accepted) gate.resolve();
        else gate.reject(new Error("Offline"));
        await changing;
        if (!providerFirst) {
          assert.deepEqual(sent, []);
          lookup.resolve(sampleOverview);
          await loaded;
          await settled();
        }
        assert.deepEqual(sent.map(({ botId, text, replyTo }) => [botId, text, replyTo]),
          accepted ? [] : [[id, "> Question\n\nAnswer", "t17"], [id, "Second", undefined]]);
        assert.ok(!view.get().drafts[id]);
      });
    }
  }
}

test("after refused deletion a missing provider restores the attachment and reply for retry", async () => {
  const { id, gate, lookup, sent } = setup();
  const file = { path: "attachments/a.txt", file: { type: "text/plain", size: 5 } };
  pending.set({ files: { [id]: [file] } });
  await sendWithFiles(id, "Answer");
  const loaded = providers.load();
  const changing = deleteBot(id);
  lookup.resolve(signedOutOverview);
  await loaded;
  await settled();
  assert.deepEqual(pending.get().files[id], []);
  gate.reject(new Error("Offline"));
  await changing;
  assert.deepEqual(sent, []);
  assert.equal(view.get().drafts[id], "Answer");
  assert.equal(view.get().replyTargets[id], "t17");
  assert.deepEqual(pending.get().files[id], [file]);
  providers.set({ overview: sampleOverview });
  await sendWithFiles(id, view.get().drafts[id]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].replyTo, "t17");
  assert.match(sent[0].text, /^> Question\n\nAnswer\n\nAttached file: attachments\/a.txt/);
});

for (const newer of [null, "t23"]) {
  test(`a missing provider restores the reply unless a newer one was chosen (${newer})`, async () => {
    const { id, lookup, sent } = setup();
    sendMessage("Answer");
    const loaded = providers.load();
    if (newer) view.set({ replyTargets: { [id]: newer } });
    lookup.resolve(signedOutOverview);
    await loaded;
    await settled();
    assert.equal(view.get().drafts[id], "Answer");
    assert.equal(view.get().replyTargets[id], newer ?? "t17");
    providers.set({ overview: sampleOverview });
    sendMessage(view.get().drafts[id]);
    assert.deepEqual(sent.map(({ replyTo }) => replyTo), [newer ?? "t17"]);
  });
}

test("a reply to a missing message needs review before the draft can be sent", () => {
  const { id, sent } = setup();
  providers.set({ overview: sampleOverview });
  view.set({ replyTargets: { [id]: "t9999" } });
  sendMessage("Answer");
  assert.deepEqual(sent, []);
  assert.equal(view.get().replyTargets[id], undefined);
  assert.equal(view.get().drafts[id], "Answer");
});
