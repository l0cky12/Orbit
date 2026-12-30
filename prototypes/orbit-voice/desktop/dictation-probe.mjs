// Test build only. Copy beside main.tsx and import it there in an isolated fixture build.
// The fixture profile must have documents/dictation-fixture.json containing true.
// Records synthetic transcripts. Never use this build with a personal profile.
import { shell } from "./native/bridge";

const now = () => performance.now();
const input = () => document.getElementById("composer-input");
const status = () => document.querySelector(".dictation-status")?.title;
const save = (row) => shell.saveDocument("dictation-result", JSON.stringify(row));

function install() {
  let row;
  let start;
  let stop;

  // Observe the actual IPC promises, including failure, without replacing their results.
  for (const name of ["startDictation", "listDictionary", "finishDictation", "cleanTranscript"]) {
    const original = shell[name];
    shell[name] = (...args) => {
      const sample = row;
      const began = now();
      const result = original(...args);
      if (sample) {
        if (name === "startDictation") sample.id = args[0];
        if (name === "cleanTranscript") sample.cleanupStart = began - stop;
        result.then((value) => {
          sample[name] = now() - began;
          if (name === "finishDictation") sample.heard = value;
          if (name === "cleanTranscript") sample.cleaned = value;
        }, (error) => {
          sample.error = String(error);
          void save(sample);
        });
      }
      return result;
    };
  }

  document.addEventListener("keydown", (event) => {
    if (event.key.toLowerCase() !== "d" || !event.ctrlKey || event.repeat) return;
    if (!status()) {
      start = now();
      row = { draft: input()?.value };
      return;
    }
    if (!status().startsWith("Listening") || !row) return;
    stop = now();
    const sample = row;
    const frame = () => {
      if (sample !== row) return;
      if (status() === "Writing the text") sample.writing ??= now() - stop;
      if (status() === "Cleaning up the text") sample.cleaning ??= now() - stop;
      const box = input();
      if (!status() && box && !box.readOnly && document.activeElement === box && box.getClientRects().length) {
        // The second callback confirms a rendering opportunity for the editable draft.
        requestAnimationFrame(() => {
          sample.total = now() - stop;
          sample.final = box.value;
          if (!sample.cleaned || box.value !== [sample.draft, sample.cleaned].filter(Boolean).join(" ") ||
              document.activeElement !== box || box.readOnly) sample.error ??= "Missing cleanup or wrong draft";
          void save(sample);
        });
      } else if (now() - stop < 65000) requestAnimationFrame(frame);
      else void save({ ...sample, error: "No editable result" });
    };
    sample.recording = stop - start;
    requestAnimationFrame(frame);
  }, true);
  void save({ ready: true });
}

if (window.__TAURI_INTERNALS__) {
  void shell.loadDocuments().then((docs) => {
    if (docs["dictation-fixture"] === "true") install();
  });
}
