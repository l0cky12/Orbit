import type { SpeechEngine } from "../core/voice/config";
import { createStore } from "../lib/store";
import { shell, troubleOf } from "./bridge";

export type DictationPhase = "opening" | "listening" | "writing";

interface Listener {
  /** Null when the dictation is over, however it ended. */
  onPhase(phase: DictationPhase | null): void;
  onText(text: string): void;
  onTrouble(reason: string): void;
}

export interface Dictation {
  finish(): void;
  cancel(): void;
}

/** The shell stops recording a minute later, so a long dictation is written instead of cut. */
const LONGEST_MS = 5 * 60_000;

const silence = Array<number>(48).fill(0);
export const dictationLevels = createStore({ history: silence });

let active: { cancel(): void } | null = null;

/** Also ends a microphone test. */
export const cancelActiveRecording = () => active?.cancel();

/** The microphone serves one recording at a time, so a new one ends the one before it. */
export function holdMicrophone(recording: { cancel(): void }) {
  cancelActiveRecording();
  active = recording;
}

/** A count would start again with each page, and the shell can still be ending a recording of the page before. */
export const newRecordingId = () => crypto.getRandomValues(new Uint32Array(1))[0]!;

/** The shell runs one dictation at a time. Gives at most one text or trouble, and none after a cancel. */
export function dictate(engine: SpeechEngine, microphones: readonly string[], { onPhase, onText, onTrouble }: Listener): Dictation {
  cancelActiveRecording();
  const id = newRecordingId();
  let phase: DictationPhase | null = "opening";
  let isOpen = false;
  let limit: ReturnType<typeof setTimeout> | undefined;

  const enter = (next: DictationPhase | null) => {
    phase = next;
    if (next !== "listening") dictationLevels.set({ history: silence });
    onPhase(next);
  };
  const end = (tell?: () => void) => {
    if (!phase) return;
    clearTimeout(limit);
    enter(null);
    tell?.();
  };
  const fail = (error: unknown) => end(() => onTrouble(troubleOf(error)));

  const write = async () => {
    if (!phase) return;
    const text = await shell.finishDictation(id);
    end(() => onText(text));
  };
  const finish = () => {
    if (phase === "writing" || !phase) return;
    enter("writing");
    clearTimeout(limit);
    opened.then(write).catch(fail);
  };

  enter("opening");
  const opened = shell.startDictation(id, engine, microphones, (rms) => {
    if (phase !== "opening" && phase !== "listening") return;
    const history = dictationLevels.get().history;
    dictationLevels.set({ history: [...history.slice(1), rms] });
  });
  opened.then(() => {
    isOpen = true;
    if (phase !== "opening") return;
    enter("listening");
    limit = setTimeout(finish, LONGEST_MS);
  }, fail);

  const dictation: Dictation = {
    finish,
    cancel() {
      if (!phase) return;
      end();
      const cancel = () => shell.cancelDictation(id).catch(() => {});
      void cancel();
      // The shell can read this cancel before the start that it belongs to.
      if (!isOpen) void opened.then(cancel, () => {});
    },
  };
  holdMicrophone(dictation);
  return dictation;
}
