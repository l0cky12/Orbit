import { localSpeech, localSpeed, type LocalSpeech } from "../core/voice/local-speech";
import type { HostedSpeech, SpeechProvider } from "../core/voice/read-aloud";
import { SAMPLE_LINE } from "../core/voice/voices";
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
export const NO_VOICES = "Skydocked found no voice on this computer. Install a system voice, or choose another speech provider in Voice settings.";
export const NO_SOUND = "Skydocked could not start the sound. Check the sound output of this computer.";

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

// speak_kokoro prefixes its mono PCM with the native sample rate. Hosted PCM is raw 24 kHz.
export function bufferOf(context: AudioContext, pcm: ArrayBuffer, local: boolean): AudioBuffer {
  const offset = local ? 4 : 0;
  if (pcm.byteLength <= offset || pcm.byteLength % 2) throw new Error("Skydocked received an incomplete audio clip.");
  const rate = local ? new DataView(pcm).getUint32(0, true) : 24_000;
  if (rate < 8_000 || rate > 96_000) throw new Error("Skydocked received an invalid audio sample rate.");
  const view = new DataView(pcm, offset);
  const buffer = context.createBuffer(1, view.byteLength / 2, rate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32_768;
  return buffer;
}

/** Keep a short lead-in so quiet consonants survive while excess initial silence is skipped. */
const SILENT = 0.004;
const KEPT_SILENCE_S = 0.03;

export function silenceBefore(buffer: AudioBuffer): number {
  const first = buffer.getChannelData(0).findIndex((sample) => Math.abs(sample) > SILENT);
  return first < 0 ? 0 : Math.max(0, first / buffer.sampleRate - KEPT_SILENCE_S);
}

const play = (context: AudioContext, buffer: AudioBuffer, speed: number, offset: number) =>
  new Promise<void>((resolve) => {
    const source = new AudioBufferSourceNode(context, { buffer, playbackRate: speed });
    source.connect(context.destination);
    source.onended = () => resolve();
    source.start(0, offset);
  });

export const START_MS = 3_000;

/** A `sample` says a fixed line, and agentd keeps its sound. */
export interface HostedVoice {
  readonly voice: string;
  readonly sample?: boolean;
}

// Only the fixed audition line is retained. Replaying it should not evict the active call's model.
const previews = new Map<string, { pcm: ArrayBuffer; seconds: number }>();
const MAX_PREVIEWS = 12;

function speakPcm(provider: HostedSpeech | "kokoro", passages: readonly string[], speed: number, { onPassage, onReady, onEnd, onTrouble }: SpeakingEvents, voice: LocalSpeech | HostedVoice): Speaking {
  const preview = provider === "kokoro" && "pack" in voice && "sample" in voice && voice.sample
    && passages.length === 1 && passages[0] === SAMPLE_LINE ? voice : null;
  const context = new AudioContext({ latencyHint: "interactive" });
  let isOver = false;
  const hold = createHold();
  const started = Promise.race([context.resume().catch(() => {}), new Promise((resolve) => setTimeout(resolve, START_MS))]);

  let pending: string | null = null;
  const ask = (index: number) => {
    const text = passages[index];
    if (text === undefined) return null;
    let audio: Promise<ArrayBuffer>;
    if (provider === "kokoro") {
      pending = crypto.randomUUID();
      const { pack, voice: id } = voice as LocalSpeech;
      audio = shell.speakKokoro(text, { pack, voice: id }, localSpeed(speed), pending);
    } else audio = "sample" in voice && voice.sample ? shell.voiceSample(provider, voice.voice) : shell.synthesizeSpeech(provider, voice.voice, text);
    return audio.finally(() => { pending = null; }).then((pcm) => ({ pcm }), (error: unknown) => ({ error }));
  };

  async function run() {
    const key = preview && `${preview.pack}/${preview.voice}/${localSpeed(speed)}`;
    const saved = key ? previews.get(key) : undefined;
    if (preview) {
      // Time synthesis separately from startup, as calls already load the voice while connecting.
      if (saved) {
        if (!await shell.kokoroInstalled(preview.pack)) throw new Error("This voice is no longer installed.");
      } else await shell.prepareKokoro(preview.pack);
      if (isOver) return;
    }
    const start = performance.now();
    let next = saved ? Promise.resolve({ pcm: saved.pcm }) : ask(0);
    await started;
    if (context.state !== "running" && !hold.isOn && !isOver) throw new Error(NO_SOUND);
    for (let index = 0; next && !isOver; index++) {
      const answer = await next;
      await hold.released;
      if (isOver) return;
      if ("error" in answer) throw answer.error;
      const buffer = bufferOf(context, answer.pcm, provider === "kokoro");
      const skipped = index === 0 && provider === "kokoro" ? silenceBefore(buffer) : 0;
      if (index === 0) {
        const seconds = saved?.seconds ?? (performance.now() - start) / 1000;
        if (key && !saved && answer.pcm.byteLength <= 512 * 1024) {
          if (previews.size >= MAX_PREVIEWS) previews.delete(previews.keys().next().value!);
          previews.set(key, { pcm: answer.pcm, seconds });
        }
        onReady?.(seconds, buffer.length / buffer.sampleRate - skipped);
      }
      next = ask(index + 1);
      onPassage(index);
      await play(context, buffer, provider === "kokoro" ? 1 : speed, skipped);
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

export const speak = (provider: Exclude<SpeechProvider, "off">, passages: readonly string[], speed: number, events: SpeakingEvents, voice: LocalSpeech | HostedVoice = localSpeech({})): Speaking =>
  provider === "system" ? speakHere(passages, speed, events) : speakPcm(provider, passages, speed, events, voice);
