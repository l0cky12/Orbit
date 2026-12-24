import type { LocalEngine } from "../core/voice/config";
import { shell, troubleOf } from "./bridge";

export type Listening = "opening" | "listening" | "writing";

interface Listener {
  onPhase(phase: Listening): void;
  onText(text: string): void;
  onTrouble(reason: string): void;
}

export interface Dictation {
  finish(): void;
  cancel(): void;
}

/** The shell stops recording a minute later, so a long dictation is written instead of cut. */
const LONGEST_MS = 5 * 60_000;

let lastId = 0;

/** Tells the listener exactly one end, a text or a trouble, and nothing after a cancel. */
export function dictate(engine: LocalEngine, { onPhase, onText, onTrouble }: Listener): Dictation {
  const id = ++lastId;
  let phase: Listening | "over" = "opening";
  let limit: ReturnType<typeof setTimeout> | undefined;

  const enter = (next: Listening) => {
    phase = next;
    onPhase(next);
  };
  const end = (tell?: () => void) => {
    if (phase === "over") return;
    phase = "over";
    clearTimeout(limit);
    tell?.();
  };
  const fail = (error: unknown) => end(() => onTrouble(troubleOf(error)));

  const write = async () => {
    const text = await shell.finishDictation(id);
    end(() => onText(text));
  };
  const finish = () => {
    if (phase === "writing" || phase === "over") return;
    enter("writing");
    clearTimeout(limit);
    opened.then(write).catch(fail);
  };

  enter("opening");
  const opened = shell.startDictation(id, engine);
  opened.then(() => {
    if (phase !== "opening") return;
    enter("listening");
    limit = setTimeout(finish, LONGEST_MS);
  }, fail);

  return {
    finish,
    cancel() {
      if (phase === "over") return;
      end();
      opened.then(() => shell.cancelDictation(id)).catch(() => {});
    },
  };
}
