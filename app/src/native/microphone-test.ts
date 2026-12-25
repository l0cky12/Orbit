import { holdMicrophone, newRecordingId } from "./dictation";
import { shell, troubleOf } from "./bridge";

export const TEST_SECONDS = 10;

export type TestStep =
  | { readonly step: "opening" | "loading" | "playing" }
  | { readonly step: "recording"; readonly seconds: number };

interface Listener {
  /** Null when the test is over, however it ended. */
  onStep(step: TestStep | null): void;
  onTrouble(reason: string): void;
}

export interface MicrophoneTest {
  /** Ends the recording or the playback early. */
  next(): void;
  cancel(): void;
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function play(wav: ArrayBuffer, stopped: Promise<void>) {
  const context = new AudioContext();
  try {
    const source = context.createBufferSource();
    source.buffer = await context.decodeAudioData(wav);
    source.connect(context.destination);
    const ended = new Promise<void>((resolve) => source.addEventListener("ended", () => resolve(), { once: true }));
    source.start();
    await Promise.race([ended, stopped]);
  } finally {
    await context.close();
  }
}

/** Records, then plays the sound back. Nothing is written or sent anywhere. */
export function testMicrophone(microphones: readonly string[], { onStep, onTrouble }: Listener): MicrophoneTest {
  const id = newRecordingId();
  let isOver = false;
  let next = () => {};
  const untilNext = () => new Promise<void>((resolve) => { next = resolve; });
  const release = () => shell.cancelDictation(id).catch(() => {});
  const end = () => {
    isOver = true;
    onStep(null);
  };

  const run = async () => {
    onStep({ step: "opening" });
    await shell.startMicrophoneTest(id, microphones);
    if (isOver) return release();
    let isRecorded = false;
    const recorded = untilNext().then(() => { isRecorded = true; });
    for (let seconds = 0; seconds < TEST_SECONDS && !isRecorded; seconds++) {
      onStep({ step: "recording", seconds });
      await Promise.race([pause(1000), recorded]);
    }
    if (isOver) return;
    onStep({ step: "loading" });
    const wav = await shell.finishMicrophoneTest(id);
    if (isOver) return;
    const stopped = untilNext();
    onStep({ step: "playing" });
    await play(wav, stopped);
  };

  const test: MicrophoneTest = {
    next: () => next(),
    cancel() {
      if (isOver) return;
      end();
      next();
      void release();
    },
  };
  holdMicrophone(test);
  run().then(
    () => !isOver && end(),
    (error: unknown) => {
      if (isOver) return;
      end();
      onTrouble(troubleOf(error));
    },
  );
  return test;
}
