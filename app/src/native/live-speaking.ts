import type { CallVoice } from "../core/voice/call";
import { localSpeed, type LocalSpeech } from "../core/voice/local-speech";
import type { HostedSpeech, SpeechProvider } from "../core/voice/read-aloud";
import { shell } from "./bridge";
import { bufferOf, NO_SOUND, speak, START_MS, type Speaking } from "./speaking";

interface LiveEvents {
  /** The voice started to speak, or has nothing left to say. */
  onChange(): void;
  onTrouble(trouble: unknown, missingPack?: boolean): void;
}

export interface LiveVoice extends CallVoice {
  close(): void;
}

/** One sentence. `from` and `to` are times of the sound output, and stay open until its sound is known. */
interface Clip {
  readonly text: string;
  from: number | null;
  to: number;
  isWhole: boolean;
}

/** Stopping the offline voice in the middle of a sentence unloads its model. A short sentence ends sooner than a model loads. */
const WORTH_STOPPING_CHARS = 80;
/** Leaves room to schedule the first sound. */
const LEAD_S = 0.02;
/** Voices begin with up to a quarter of a second of silence, which only delays an answer. */
const SILENT = 0.004;
const KEPT_SILENCE_S = 0.03;

function silenceBefore(buffer: AudioBuffer): number {
  const first = buffer.getChannelData(0).findIndex((sample) => Math.abs(sample) > SILENT);
  return first < 0 ? 0 : Math.max(0, first / buffer.sampleRate - KEPT_SILENCE_S);
}

const partOf = (text: string, share: number) => {
  const words = text.split(" ");
  return words.slice(0, Math.floor(words.length * share)).join(" ");
};

/** Speaks sentences as they arrive, over one sound output that stays open for the whole call. */
export function liveVoice(provider: Exclude<SpeechProvider, "off">, speed: number, local: () => LocalSpeech, events: LiveEvents): LiveVoice {
  return provider === "system" ? systemVoice(speed, events) : pcmVoice(provider, speed, local, events);
}

function pcmVoice(provider: HostedSpeech | "kokoro", speed: number, local: () => LocalSpeech, { onChange, onTrouble }: LiveEvents): LiveVoice {
  const context = new AudioContext({ latencyHint: "interactive" });
  const started = Promise.race([context.resume(), new Promise((resolve) => setTimeout(resolve, START_MS))]);
  const rate = provider === "kokoro" ? 1 : speed;
  let clips: Clip[] = [];
  let sources = new Set<AudioBufferSourceNode>();
  let free = 0;
  let epoch = 0;
  let isMaking = false;
  let isHeld = false;
  let isClosed = false;
  let pending: { readonly id: string; readonly text: string } | null = null;

  const isPlaying = () => sources.size > 0;
  const isBusy = () => clips.some(({ isWhole }) => !isWhole) || isPlaying();

  function schedule(clip: Clip, buffer: AudioBuffer, mine: number) {
    const source = new AudioBufferSourceNode(context, { buffer, playbackRate: rate });
    source.connect(context.destination);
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
    if (provider === "kokoro") {
      pending = { id: crypto.randomUUID(), text: clip.text };
      const pcm = await shell.speakKokoro(clip.text, local(), localSpeed(speed), pending.id).finally(() => { pending = null; });
      if (mine === epoch) schedule(clip, bufferOf(context, pcm, true), mine);
      return;
    }
    await shell.streamSpeech(provider, clip.text, (pcm) => {
      if (mine === epoch && !isClosed) schedule(clip, bufferOf(context, pcm, false), mine);
    });
  }

  async function run() {
    if (isMaking) return;
    isMaking = true;
    try {
      await started;
      if (context.state !== "running" && !isHeld && !isClosed) throw new Error(NO_SOUND);
      for (let clip = clips.find(({ isWhole }) => !isWhole); clip && !isClosed; clip = clips.find(({ isWhole }) => !isWhole)) {
        const mine = epoch;
        try {
          await make(clip, mine);
        } catch (error) {
          if (mine === epoch) throw error;
        }
        clip.isWhole = true;
      }
      onChange();
    } catch (error) {
      const missing = provider === "kokoro" && typeof error === "object" && error !== null && "kind" in error && error.kind === "missing";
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
      clips.push(...sentences.map((text) => ({ text, from: null, to: 0, isWhole: false })));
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
    close() {
      isClosed = true;
      this.cut();
      void context.close();
    },
  };
}

/** The voices of the web view speak one text at a time, and only report which sentence they reached. */
function systemVoice(speed: number, { onChange, onTrouble }: LiveEvents): LiveVoice {
  let waiting: string[] = [];
  let heard: string[] = [];
  let speaking: Speaking | null = null;
  let isHeld = false;

  function run() {
    if (speaking || isHeld || waiting.length === 0) return;
    const batch = waiting;
    waiting = [];
    speaking = speak("system", batch, speed, {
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
    close() {
      this.cut();
    },
  };
}
