/** Headless Chromium has no voices. */
function standIn() {
  const waiting = [];
  let current = null;
  const next = () => {
    if (current || globalThis.voiceOf.paused || !waiting.length) return;
    current = waiting.shift();
    globalThis.voiceOf.said.push(current.text);
    current.onstart?.();
    end(current);
  };
  const end = (utterance) => setTimeout(() => {
    if (current !== utterance) return;
    if (globalThis.voiceOf.paused || globalThis.voiceOf.held) return end(utterance);
    current = null;
    utterance.onend?.();
    next();
  }, globalThis.voiceOf.ms);
  globalThis.voiceOf = { said: [], ms: 150, paused: false, held: false, voices: [{ name: "Sample voice", lang: "en-US", localService: true }] };
  globalThis.SpeechSynthesisUtterance = class {
    constructor(text) {
      this.text = text;
    }
  };
  Object.defineProperty(globalThis, "speechSynthesis", {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      getVoices: () => globalThis.voiceOf.voices,
      speak(utterance) {
        waiting.push(utterance);
        setTimeout(next);
      },
      cancel() {
        waiting.length = 0;
        current = null;
      },
      pause: () => void (globalThis.voiceOf.paused = true),
      resume() {
        globalThis.voiceOf.paused = false;
        next();
      },
    }),
  });
}
export const standInSpeech = `(${standIn})()`;
