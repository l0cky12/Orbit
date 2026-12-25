import type { LocalEngine } from "../core/voice/config";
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

let active: Dictation | null = null;

export const cancelActiveDictation = () => active?.cancel();

/** The shell runs one dictation at a time. Gives at most one text or trouble, and none after a cancel. */
export function dictate(engine: LocalEngine, { onPhase, onText, onTrouble }: Listener): Dictation {
  active?.cancel();
  // A count would start again with each page, and the shell can still be ending a dictation of the page before.
  const id = crypto.getRandomValues(new Uint32Array(1))[0]!;
  let phase: DictationPhase | null = "opening";
  let isOpen = false;
  let limit: ReturnType<typeof setTimeout> | undefined;

  const enter = (next: DictationPhase | null) => {
    phase = next;
    onPhase(next);
  };
  const end = (tell?: () => void) => {
    if (!phase) return;
    clearTimeout(limit);
    active = null;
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
  const opened = shell.startDictation(id, engine);
  opened.then(() => {
    isOpen = true;
    if (phase !== "opening") return;
    enter("listening");
    limit = setTimeout(finish, LONGEST_MS);
  }, fail);

  active = {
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
  return active;
}
