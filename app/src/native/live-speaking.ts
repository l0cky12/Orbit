import type { CallVoice } from "../core/voice/call";
import { localSpeed, type LocalSpeech } from "../core/voice/local-speech";
import { hostedOf, packOf, speechOf, type BotVoice } from "../core/voice/voices";
import { shell } from "./bridge";
import { bufferOf, NO_SOUND, silenceBefore, speak, START_MS, type Speaking } from "./speaking";

interface LiveEvents {
  /** The voice started to speak, or has nothing left to say. */
  onChange(): void;
  onTrouble(trouble: unknown, missingPack?: boolean): void;
}

export interface LiveVoice extends CallVoice {
  /** The RMS of what is heard right now, from 0 to 1. Null when the voice does not tell. */
  level(): number | null;
  close(): void;
}

/** One sentence. `from` and `to` are times of the sound output, and stay open until its sound is known. */
interface Clip {
  readonly text: string;
  readonly voice: BotVoice;
  from: number | null;
  to: number;
  isWhole: boolean;
}

/** Stopping the offline voice in the middle of a sentence unloads its model. A short sentence ends sooner than a model loads. */
const WORTH_STOPPING_CHARS = 80;
/** Leaves room to schedule the first sound. */
const LEAD_S = 0.02;
const partOf = (text: string, share: number) => {
  const words = text.split(" ");
  return words.slice(0, Math.floor(words.length * share)).join(" ");
};

/**
 * Speaks sentences as they arrive. The voice of the Bot can change during a call, also between this computer's own voice
 * and the others. One answer keeps the voice it began with.
 */
export function liveVoice(voiceNow: () => BotVoice, events: LiveEvents): LiveVoice {
  let chosen: BotVoice | null = null;
  const voice = () => (chosen ??= voiceNow());
  const samples = pcmVoice(voice, events);
  const system = systemVoice(voice, events);
  const both = [samples, system];
  let current: LiveVoice = samples;
  return {
    get wasHeard() {
      return current.wasHeard;
    },
    get isBusy() {
      return current.isBusy;
    },
    say(sentences) {
      if (!chosen) current = voice().source === "system" ? system : samples;
      current.say(sentences);
    },
    pause: () => both.forEach((each) => each.pause()),
    resume: () => both.forEach((each) => each.resume()),
    cut: () => current.cut(),
    level: () => current.level(),
    next() {
      chosen = null;
      both.forEach((each) => each.next());
    },
    close: () => both.forEach((each) => each.close()),
  };
}

const openSound = () => new AudioContext({ latencyHint: "interactive" });
let spare: AudioContext | null = null;

/** Opening the sound output can block the page for seconds. So one can wait for the next call, silent and suspended. */
export function warmSound() {
  if (spare) return;
  spare = openSound();
  void spare.suspend();
}

export function dropSound() {
  void spare?.close();
  spare = null;
}

/** One sound output stays open for the whole call. */
function pcmVoice(voice: () => BotVoice, { onChange, onTrouble }: LiveEvents): LiveVoice {
  const context = spare ?? openSound();
  spare = null;
  const started = Promise.race([context.resume(), new Promise((resolve) => setTimeout(resolve, START_MS))]);
  let clips: Clip[] = [];
  let sources = new Set<AudioBufferSourceNode>();
  let free = 0;
  let epoch = 0;
  let isMaking = false;
  let isHeld = false;
  let isClosed = false;
  let pending: { readonly id: string; readonly text: string } | null = null;

  let meter: AnalyserNode | null = null;
  const samples = new Float32Array(1024);

  /** All sound goes through one meter to the speakers. */
  function output() {
    if (meter) return meter;
    meter = new AnalyserNode(context, { fftSize: samples.length });
    meter.connect(context.destination);
    return meter;
  }

  const isPlaying = () => sources.size > 0;
  const isBusy = () => clips.some(({ isWhole }) => !isWhole) || isPlaying();

  function schedule(clip: Clip, buffer: AudioBuffer, mine: number) {
    // An offline voice was already told how fast to speak.
    const rate = packOf(clip.voice.source) ? 1 : clip.voice.speed;
    const source = new AudioBufferSourceNode(context, { buffer, playbackRate: rate });
    source.connect(output());
    // Between sentences, the silence is the pause that the voice wants.
    const skipped = clip.from === null && !isPlaying() ? silenceBefore(buffer) : 0;
    const at = Math.max(free, context.currentTime + LEAD_S);
    free = at + (buffer.duration - skipped) / rate;
    clip.from ??= at;
    clip.to = free;
    sources.add(source);
    source.onended = () => {
      sources.delete(source);
      if (mine === epoch && !isPlaying()) onChange();
    };
    source.start(at, skipped);
    onChange();
  }

  async function make(clip: Clip, mine: number) {
    const hosted = hostedOf(clip.voice.source);
    if (!hosted) {
      pending = { id: crypto.randomUUID(), text: clip.text };
      const pcm = await shell.speakKokoro(clip.text, speechOf(clip.voice) as LocalSpeech, localSpeed(clip.voice.speed), pending.id).finally(() => { pending = null; });
      if (mine === epoch) schedule(clip, bufferOf(context, pcm, true), mine);
      return;
    }
    await shell.streamSpeech(hosted, clip.voice.id, clip.text, (pcm) => {
      if (mine === epoch && !isClosed) schedule(clip, bufferOf(context, pcm, false), mine);
    });
  }

  async function run() {
    if (isMaking) return;
    isMaking = true;
    let isLocal = false;
    try {
      await started;
      if (context.state !== "running" && !isHeld && !isClosed) throw new Error(NO_SOUND);
      for (let clip = clips.find(({ isWhole }) => !isWhole); clip && !isClosed; clip = clips.find(({ isWhole }) => !isWhole)) {
        const mine = epoch;
        isLocal = packOf(clip.voice.source) !== null;
        try {
          await make(clip, mine);
        } catch (error) {
          if (mine === epoch) throw error;
        }
        clip.isWhole = true;
      }
      onChange();
    } catch (error) {
      const missing = isLocal && typeof error === "object" && error !== null && "kind" in error && error.kind === "missing";
      if (!isClosed) onTrouble(error, missing);
    } finally {
      isMaking = false;
    }
  }

  const heardNow = () => {
    const now = context.currentTime;
    return clips.flatMap(({ text, from, to, isWhole }) => {
      if (from === null || now <= from) return [];
      if (isWhole && now >= to) return [text];
      const part = partOf(text, Math.min(1, (now - from) / (to - from)));
      return part ? [part] : [];
    }).join(" ");
  };

  return {
    get wasHeard() {
      return clips.some(({ from }) => from !== null && context.currentTime > from);
    },
    get isBusy() {
      return isBusy();
    },
    say(sentences) {
      clips.push(...sentences.map((text) => ({ text, voice: voice(), from: null, to: 0, isWhole: false })));
      void run();
    },
    pause() {
      isHeld = true;
      void context.suspend();
    },
    resume() {
      isHeld = false;
      if (!isClosed) void context.resume();
    },
    cut() {
      const heard = isBusy() ? heardNow() : null;
      epoch++;
      for (const source of sources) {
        source.onended = null;
        source.stop();
      }
      sources = new Set();
      free = 0;
      for (const clip of clips) clip.isWhole = true;
      if (pending && (isClosed || pending.text.length > WORTH_STOPPING_CHARS)) void shell.cancelKokoroSpeech(pending.id).catch(() => {});
      return heard;
    },
    next() {
      clips = [];
    },
    level() {
      if (!meter || !isPlaying() || isHeld) return 0;
      meter.getFloatTimeDomainData(samples);
      return Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
    },
    close() {
      isClosed = true;
      this.cut();
      void context.close();
    },
  };
}

/** The voices of the web view speak one text at a time, and only report which sentence they reached. */
function systemVoice(voice: () => BotVoice, { onChange, onTrouble }: LiveEvents): LiveVoice {
  let waiting: string[] = [];
  let heard: string[] = [];
  let speaking: Speaking | null = null;
  let isHeld = false;

  function run() {
    if (speaking || isHeld || waiting.length === 0) return;
    const batch = waiting;
    waiting = [];
    speaking = speak("system", batch, voice().speed, {
      onPassage(index) {
        heard.push(batch[index] ?? "");
        onChange();
      },
      onEnd() {
        speaking = null;
        run();
        onChange();
      },
      onTrouble,
    });
  }

  return {
    get wasHeard() {
      return heard.length > 0;
    },
    get isBusy() {
      return speaking !== null || waiting.length > 0;
    },
    say(sentences) {
      waiting.push(...sentences);
      run();
    },
    pause() {
      isHeld = true;
      speaking?.pause();
    },
    resume() {
      isHeld = false;
      speaking?.resume();
      run();
    },
    cut() {
      const said = this.isBusy ? heard.join(" ") : null;
      waiting = [];
      speaking?.stop();
      speaking = null;
      return said;
    },
    next() {
      heard = [];
    },
    level: () => null,
    close() {
      this.cut();
    },
  };
}
