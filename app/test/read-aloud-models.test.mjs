import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { openWindow } from "./shell.mjs";
import { load } from "./vite.mjs";

openWindow("");
const { ReadAloudModels } = await load("/src/components/dialogs/voice-read-aloud.tsx");
const { found } = await load("/src/ui/bot-voices.ts");
found.set({ packs: [], system: true });
const x64 = { arch: "x86_64", cpu: "CPU", cores: 8, memory: 16_000 };
const render = (hardware) => renderToStaticMarkup(createElement(ReadAloudModels, { hardware }));

test("Read aloud waits for the native runtime check and keeps system and hosted voices on Windows", () => {
  for (const hardware of [null, { ...x64, offlineVoices: false }]) {
    const html = render(hardware);
    assert.doesNotMatch(html, /data-download-pack|Recommended for this device/);
    assert.match(html, /data-use-voices="system"/);
    for (const provider of ["xai", "gemini", "elevenlabs", "deepgram"]) assert.ok(html.includes(`data-voice-key="${provider}"`));
  }
  assert.match(render({ ...x64, offlineVoices: false }), /Offline voices are unavailable/);
});

test("Read aloud offers and recommends offline packs on supported Linux computers", () => {
  const html = render({ ...x64, offlineVoices: true });
  for (const pack of ["kokoro", "kitten", "piper"]) assert.ok(html.includes(`data-download-pack="${pack}"`));
  assert.match(html, /Kokoro<span[^>]*>Recommended for this device/);
});
