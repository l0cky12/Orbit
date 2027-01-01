import { movedKey } from "../../lib/storage";

interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { readonly results: ArrayLike<ArrayLike<{ readonly transcript: string }>> }) => void) | null;
  onerror: ((event: { readonly error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type Recognizer = new () => Recognition;

export interface Listener {
  readonly onText: (text: string) => void;
  /** Runs once, with everything that was heard. */
  readonly onDone: (text: string) => void;
  readonly onUnavailable: () => void;
}
export interface Listening {
  readonly stop: () => void;
  readonly cancel: () => void;
}

const HARMLESS = new Set(["no-speech", "aborted"]);

/** WebKitGTK has no speech recognition, so the desktop app often ends up in `onUnavailable`. */
export function listen({ onText, onDone, onUnavailable }: Listener): Listening | null {
  const speech = globalThis as { SpeechRecognition?: Recognizer; webkitSpeechRecognition?: Recognizer };
  const Recognizer = speech.SpeechRecognition ?? speech.webkitSpeechRecognition;
  if (!Recognizer) {
    onUnavailable();
    return null;
  }
  const recognition = new Recognizer();
  let heard = "";
  let over = false;
  const finish = (report: () => void) => {
    if (over) return;
    over = true;
    report();
  };
  recognition.lang = globalThis.navigator?.language ?? "";
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.onresult = ({ results }) => {
    heard = Array.from(results, (result) => result[0]?.transcript ?? "").join("").trim();
    if (!over) onText(heard);
  };
  recognition.onerror = ({ error }) => {
    if (!HARMLESS.has(error)) finish(onUnavailable);
  };
  recognition.onend = () => finish(() => onDone(heard));
  try {
    recognition.start();
  } catch {
    finish(onUnavailable);
    return null;
  }
  return {
    stop: () => recognition.stop(),
    cancel() {
      over = true;
      recognition.abort();
    },
  };
}

export const canSpeak = () => "speechSynthesis" in globalThis;
export const hush = () => {
  if (canSpeak()) speechSynthesis.cancel();
};
export function speak(text: string) {
  hush();
  if (canSpeak()) speechSynthesis.speak(new SpeechSynthesisUtterance(text));
}

const READ_ALOUD = movedKey(() => localStorage, "orbit-read-aloud", "skydocked-read-aloud");
export function readsAloud(): boolean {
  try {
    return localStorage.getItem(READ_ALOUD) === "yes";
  } catch {
    return false;
  }
}
export function keepReadingAloud(on: boolean) {
  try {
    localStorage.setItem(READ_ALOUD, on ? "yes" : "no");
  } catch {
    // A browser that blocks storage still reads this answer aloud.
  }
}
