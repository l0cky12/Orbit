import type { HostedSpeech, SpeechProvider } from "../core/voice/read-aloud";
import { shell, troubleOf } from "./bridge";

export interface Speaking {
  pause(): void;
  resume(): void;
  stop(): void;
}

interface SpeakingEvents {
  onPassage(index: number): void;
  onEnd(): void;
  onTrouble(trouble: string): void;
}

const VOICES_MS = 1_500;
const NO_VOICES = "Orbit found no voice on this computer. Install a system voice, or choose another speech provider in Voice settings.";
const NO_SOUND = "Orbit could not start the sound. Check the sound output of this computer.";

/** A browser can list its voices only after the first request for them. */
async function hasVoices(): Promise<boolean> {
  if (speechSynthesis.getVoices().length > 0) return true;
  await new Promise<void>((resolve) => {
    speechSynthesis.addEventListener("voiceschanged", () => resolve(), { once: true });
    setTimeout(resolve, VOICES_MS);
  });
  return speechSynthesis.getVoices().length > 0;
}

function speakHere(passages: readonly string[], speed: number, { onPassage, onEnd, onTrouble }: SpeakingEvents): Speaking {
  if (!("speechSynthesis" in window)) {
    onTrouble(NO_VOICES);
    return { pause() {}, resume() {}, stop() {} };
  }
  let isOver = false;
  const finish = (say: () => void) => {
    if (isOver) return;
    isOver = true;
    speechSynthesis.cancel();
    say();
  };
  const utterances = passages.map((text, index) => {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = speed;
    utterance.onstart = () => !isOver && onPassage(index);
    utterance.onerror = () => finish(() => onTrouble(NO_SOUND));
    utterance.onend = () => index === passages.length - 1 && finish(onEnd);
    return utterance;
  });
  speechSynthesis.cancel();
  void hasVoices().then((found) => {
    if (!found) finish(() => onTrouble(NO_VOICES));
    if (!isOver) utterances.forEach((utterance) => speechSynthesis.speak(utterance));
  });
  return {
    pause: () => speechSynthesis.pause(),
    resume: () => speechSynthesis.resume(),
    stop: () => {
      finish(() => {});
      /* A synthesizer that is stopped while it is paused stays paused for the next text. */
      speechSynthesis.resume();
    },
  };
}

const SAMPLE_RATE = 24_000;

/** agentd answers with 16-bit little-endian samples of one channel. */
function bufferOf(context: AudioContext, pcm: ArrayBuffer): AudioBuffer {
  const view = new DataView(pcm);
  const samples = Float32Array.from({ length: Math.floor(pcm.byteLength / 2) }, (_, at) => view.getInt16(at * 2, true) / 32_768);
  const buffer = context.createBuffer(1, Math.max(samples.length, 1), SAMPLE_RATE);
  buffer.copyToChannel(samples, 0);
  return buffer;
}

const play = (context: AudioContext, buffer: AudioBuffer) =>
  new Promise<void>((resolve) => {
    const source = new AudioBufferSourceNode(context, { buffer });
    source.connect(context.destination);
    source.onended = () => resolve();
    source.start();
  });

const START_MS = 3_000;

function speakHosted(provider: HostedSpeech, passages: readonly string[], { onPassage, onEnd, onTrouble }: SpeakingEvents): Speaking {
  /* The page may play sound only when the context starts during the click. */
  const context = new AudioContext();
  let isOver = false;
  let isPaused = false;
  const started = Promise.race([context.resume(), new Promise((resolve) => setTimeout(resolve, START_MS))]);

  const ask = (index: number) => {
    const text = passages[index];
    const answer = text === undefined ? null : shell.synthesizeSpeech(provider, text);
    /* This answer is awaited one passage later, and a failure must wait until then. */
    answer?.catch(() => {});
    return answer;
  };

  async function run() {
    let next = ask(0);
    await started;
    if (context.state !== "running" && !isPaused && !isOver) throw new Error(NO_SOUND);
    for (let index = 0; next && !isOver; index++) {
      const pcm = await next;
      if (isOver) return;
      next = ask(index + 1);
      onPassage(index);
      await play(context, bufferOf(context, pcm));
    }
  }

  const finish = (say: () => void) => {
    if (isOver) return;
    isOver = true;
    void context.close();
    say();
  };
  run().then(() => finish(onEnd), (error: unknown) => finish(() => onTrouble(troubleOf(error))));
  return {
    pause: () => {
      isPaused = true;
      void context.suspend();
    },
    resume: () => {
      isPaused = false;
      void context.resume();
    },
    stop: () => finish(() => {}),
  };
}

export const speak = (provider: Exclude<SpeechProvider, "off">, passages: readonly string[], speed: number, events: SpeakingEvents): Speaking =>
  provider === "system" ? speakHere(passages, speed, events) : speakHosted(provider, passages, events);
