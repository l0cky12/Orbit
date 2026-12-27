import { localSpeech, localSpeed, type LocalSpeech } from "../core/voice/local-speech";
import type { HostedSpeech, SpeechProvider } from "../core/voice/read-aloud";
import { shell, troubleOf } from "./bridge";

export interface Speaking {
  pause(): void;
  resume(): void;
  stop(): void;
}

interface SpeakingEvents {
  onPassage(index: number): void;
  onReady?(seconds: number, audioSeconds: number): void;
  onEnd(): void;
  onTrouble(trouble: string, missingPack?: boolean): void;
}

const VOICES_MS = 1_500;
export const NO_VOICES = "Orbit found no voice on this computer. Install a system voice, or choose another speech provider in Voice settings.";
const NO_SOUND = "Orbit could not start the sound. Check the sound output of this computer.";

/** WebKitGTK only has voices of this computer, but reports `localService: false` for each of them. */
const isWebKitGtk = () => /Linux.*AppleWebKit(?!.*Chrome)/.test(navigator.userAgent);

function localVoice(): SpeechSynthesisVoice | undefined {
  const voices = speechSynthesis.getVoices().filter(({ localService }) => localService || isWebKitGtk());
  const here = voices.filter(({ lang }) => lang === navigator.language);
  const related = voices.filter(({ lang }) => lang.slice(0, 2) === navigator.language.slice(0, 2));
  return here.find((voice) => voice.default) ?? here[0] ?? related[0] ?? voices[0];
}

/** A browser can list its voices only after the first request for them. */
async function findVoice(): Promise<SpeechSynthesisVoice | undefined> {
  if (speechSynthesis.getVoices().length > 0) return localVoice();
  await new Promise<void>((resolve) => {
    speechSynthesis.addEventListener("voiceschanged", () => resolve(), { once: true });
    setTimeout(resolve, VOICES_MS);
  });
  return localVoice();
}

export async function hasSystemVoice() {
  return "speechSynthesis" in window && !!await findVoice();
}

function createHold() {
  let release = () => {};
  let released = Promise.resolve();
  return {
    isOn: false,
    get released() {
      return released;
    },
    start() {
      this.isOn = true;
      released = new Promise((resolve) => (release = resolve));
    },
    end() {
      this.isOn = false;
      release();
    },
  };
}

function speakHere(passages: readonly string[], speed: number, { onPassage, onEnd, onTrouble }: SpeakingEvents): Speaking {
  if (!("speechSynthesis" in window)) {
    onTrouble(NO_VOICES);
    return { pause() {}, resume() {}, stop() {} };
  }
  const hold = createHold();
  let isOver = false;
  const finish = (say: () => void) => {
    if (isOver) return;
    isOver = true;
    speechSynthesis.cancel();
    say();
  };
  const speakFrom = async (index: number, voice: SpeechSynthesisVoice) => {
    await hold.released;
    if (isOver) return;
    const text = passages[index];
    if (text === undefined) return finish(onEnd);
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = speed;
    utterance.voice = voice;
    utterance.onstart = () => !isOver && onPassage(index);
    utterance.onerror = () => finish(() => onTrouble(NO_SOUND));
    /* WebKitGTK never ends an utterance that it gets before the `end` event of the last one is over. */
    utterance.onend = () => setTimeout(() => void speakFrom(index + 1, voice));
    speechSynthesis.speak(utterance);
  };
  speechSynthesis.cancel();
  void findVoice().then((voice) => (voice ? speakFrom(0, voice) : finish(() => onTrouble(NO_VOICES))));
  return {
    pause: () => {
      hold.start();
      speechSynthesis.pause();
    },
    resume: () => {
      hold.end();
      speechSynthesis.resume();
    },
    stop: () => {
      finish(() => {});
      hold.end();
      /* A synthesizer that is stopped while it is paused stays paused for the next text. */
      speechSynthesis.resume();
    },
  };
}

// The worker returns the model's native PCM. Web Audio resamples for the output device.
const SAMPLE_RATE = 24_000;
const PIPER_RATE = 22_050;

function bufferOf(context: AudioContext, pcm: ArrayBuffer, rate: number): AudioBuffer {
  const view = new DataView(pcm);
  const samples = Float32Array.from({ length: Math.floor(pcm.byteLength / 2) }, (_, at) => view.getInt16(at * 2, true) / 32_768);
  const buffer = context.createBuffer(1, Math.max(samples.length, 1), rate);
  buffer.copyToChannel(samples, 0);
  return buffer;
}

const play = (context: AudioContext, buffer: AudioBuffer, speed: number) =>
  new Promise<void>((resolve) => {
    const source = new AudioBufferSourceNode(context, { buffer, playbackRate: speed });
    source.connect(context.destination);
    source.onended = () => resolve();
    source.start();
  });

const START_MS = 3_000;

function speakPcm(provider: HostedSpeech | "kokoro", passages: readonly string[], speed: number, { onPassage, onReady, onEnd, onTrouble }: SpeakingEvents, local: LocalSpeech): Speaking {
  const context = new AudioContext();
  const rate = provider === "kokoro" && local.pack === "piper" ? PIPER_RATE : SAMPLE_RATE;
  let isOver = false;
  const hold = createHold();
  const started = Promise.race([context.resume(), new Promise((resolve) => setTimeout(resolve, START_MS))]);

  let pending: string | null = null;
  const ask = (index: number) => {
    const text = passages[index];
    if (text === undefined) return null;
    let audio: Promise<ArrayBuffer>;
    if (provider === "kokoro") {
      pending = crypto.randomUUID();
      audio = shell.speakKokoro(text, local, localSpeed(speed), pending);
    } else audio = shell.synthesizeSpeech(provider, text);
    return audio.finally(() => { pending = null; }).then((pcm) => ({ pcm }), (error: unknown) => ({ error }));
  };

  async function run() {
    const start = performance.now();
    let next = ask(0);
    await started;
    if (context.state !== "running" && !hold.isOn && !isOver) throw new Error(NO_SOUND);
    for (let index = 0; next && !isOver; index++) {
      const answer = await next;
      await hold.released;
      if (isOver) return;
      if ("error" in answer) throw answer.error;
      if (index === 0) onReady?.((performance.now() - start) / 1000, answer.pcm.byteLength / (rate * 2));
      next = ask(index + 1);
      onPassage(index);
      await play(context, bufferOf(context, answer.pcm, rate), provider === "kokoro" ? 1 : speed);
    }
  }

  const finish = (say: () => void) => {
    if (isOver) return;
    isOver = true;
    void context.close();
    if (pending) void shell.cancelKokoroSpeech(pending).catch(() => {});
    say();
  };
  run().then(() => finish(onEnd), (error: unknown) => finish(() => {
    const missing = provider === "kokoro" && typeof error === "object" && error !== null && "kind" in error && error.kind === "missing";
    onTrouble(troubleOf(error), missing);
  }));
  return {
    pause: () => {
      hold.start();
      void context.suspend();
    },
    resume: () => {
      hold.end();
      void context.resume();
    },
    stop: () => {
      finish(() => {});
      hold.end();
    },
  };
}

export const speak = (provider: Exclude<SpeechProvider, "off">, passages: readonly string[], speed: number, events: SpeakingEvents, local = localSpeech({})): Speaking =>
  provider === "system" ? speakHere(passages, speed, events) : speakPcm(provider, passages, speed, events, local);
