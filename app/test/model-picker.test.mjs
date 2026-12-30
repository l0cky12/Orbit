import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { answers, channel, openUsedWindow } from "./shell.mjs";
import { load } from "./vite.mjs";

await openUsedWindow("");
Object.assign(globalThis, { HTMLSelectElement: class {}, HTMLInputElement: class {} });
const requests = [];
answers.follow = ({ updates }) => channel(updates)({ kind: "opening", lastSeq: 0 });
answers.send_message = ({ selection }) => void requests.push(selection);
answers.save_document = () => {};

const { core, start, view } = await load("/src/ui/session.ts");
const { selectBot, sendMessage } = await load("/src/ui/actions.ts");
const models = await load("/src/ui/models.ts");
const { ModelPicker } = await load("/src/components/models/ModelPicker.tsx");
const { PickerTrigger } = await load("/src/components/models/PickerTrigger.tsx");
const { sampleOverview } = await load("/src/core/providers/sample.ts");
const { modelsOf } = await load("/src/core/providers/catalog.ts");
await start();

const own = { provider: "codex-cli", model: "gpt-6.3-astra", effort: "low" };
const botId = core.createBot({ name: "Pip", color: "purple", shape: "crest" });
core.updateBot({ botId, patch: { selection: own } });
selectBot(botId);
const configured = { ...sampleOverview.configured, effort: "high" };
const overview = { ...sampleOverview, configured };
models.providers.set({ overview });
const row = modelsOf(overview).find((model) => model.isConfigured);
const trigger = () => renderToStaticMarkup(createElement(PickerTrigger));

test("choosing the configured row explicitly overrides the Bot until cleared", () => {
  view.set({ prefs: { ...view.get().prefs, picksModel: true } });
  assert.match(trigger(), /Model: GPT-6.3-Astra, Low reasoning/);
  models.chooseModel(row, null);
  assert.match(trigger(), /Model: Claude Opus 5.6, High reasoning/);
  assert.match(renderToStaticMarkup(createElement(ModelPicker)), /Use Bot defaults/);
  assert.doesNotMatch(renderToStaticMarkup(createElement(ModelPicker, { cleanup: { choice: undefined, onPick() {} } })), /Use Bot defaults/);
  sendMessage("Override");
  assert.deepEqual(requests.pop(), configured);
  models.clearModel();
  assert.match(trigger(), /Model: GPT-6.3-Astra, Low reasoning/);
  sendMessage("Default");
  assert.deepEqual(requests.pop(), own);
});

test("IME confirmation leaves the picker alone until the next Enter", () => {
  view.set({ prefs: { ...view.get().prefs, favorites: [row.key], picksModel: true } });
  let keyDown;
  function ReadPicker() {
    const picker = ModelPicker({});
    keyDown = picker.props.onKeyDown;
    return picker;
  }
  const html = renderToStaticMarkup(createElement(ReadPicker));
  assert.match(html, /data-model="anthropic:claude-opus-5-6" aria-pressed="false"/);
  const before = view.get().prefs;
  let prevented = 0;
  const press = (key, isComposing, ctrlKey = false) => keyDown({
    key, ctrlKey, target: new HTMLInputElement(), currentTarget: { querySelector: () => null }, nativeEvent: { isComposing },
    preventDefault: () => prevented++, stopPropagation() {},
  });
  for (const key of ["Enter", "1", "ArrowDown", "ArrowUp"]) {
    for (const ctrl of [false, true]) {
      press(key, true, ctrl);
      assert.equal(view.get().prefs, before);
      assert.equal(prevented, 0);
    }
  }
  press("Enter", false);
  assert.equal(prevented, 1);
  assert.equal(view.get().prefs.model.provider, "anthropic");
});
