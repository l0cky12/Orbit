import { createStore } from '../state/store';
import type { Chat } from '../state/chat';
import { notices } from './dictation';
import { IS_ANDROID, PHONE } from '../lib/phone';

/** `model` comes only from Android, which downloads the speech of a language on demand. */
type Failure = 'denied' | 'unavailable' | 'model' | 'busy' | 'interrupted';
export type Input =
  | { kind: 'level'; rms: number; ms: number; playing: boolean }
  | { kind: 'text'; text: string; final: boolean }
  | { kind: 'noSpeech' }
  | { kind: 'error'; reason: Failure };

export type CallAudio = {
  start(): Promise<'ready' | Failure>;
  speak(text: string): Promise<void>;
  interrupt(): Promise<void>;
  stop(): Promise<void>;
  addListener(name: 'input', handle: (event: Input) => void): { remove(): void };
};

const failures = {
  ...notices,
  unavailable: `${IS_ANDROID ? 'Calls need Android 13 or later, with speech recognition and a voice for your language on the phone.' : `On-device recognition is unavailable for this language on this ${PHONE}.`} Calls will not switch to cloud recognition.`,
  model: 'This phone first has to download speech recognition for your language, and asked Android for it. Start the call again when the download is done.',
  interrupted: 'The call was interrupted. Start again when the microphone is free.',
};

/** A microphone that works gives some noise, also in a quiet room. */
const NO_SOUND_RMS = 0.0005;
const NO_SOUND_MS = 5000;

const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function activity(threshold = 0.025, holdMs = 60) {
  let voiced = 0;
  return (rms: number, ms: number) => {
    voiced = rms >= threshold ? voiced + ms : 0;
    return voiced >= holdMs;
  };
}

export function createCall(audio: CallAudio, permission: () => Promise<boolean>, chat: Pick<Chat, 'store' | 'sendSpoken'>) {
  const store = createStore<{ active: boolean; status: string; notice: string | null }>({ active: false, status: '', notice: null });
  let epoch = 0;
  let asking = false;
  let disconnect = () => {};
  const end = (notice: string | null = null) => {
    if (!store.get().active) return;
    epoch++;
    disconnect();
    disconnect = () => {};
    void audio.stop().catch(() => {});
    store.set({ active: false, status: '', notice });
  };

  async function start(test = false) {
    if (store.get().active) return;
    const token = ++epoch;
    const current = () => token === epoch;
    const fail = () => { if (current()) end(failures.busy); };
    store.set({ active: true, status: 'Starting call…', notice: null });
    try {
      let allowed: boolean;
      asking = true;
      try { allowed = await permission(); } finally { asking = false; }
      if (!current()) return;
      if (!allowed) return end(failures.denied);
      let turn: string | null = null;
      let lastReply = '';
      let playing = false;
      let interrupted = false;
      let heard = false;
      let silentMs = 0;
      let isSilent = false;
      let echoUntil = 0;
      let detectsVoice = activity();
      let partial = '';
      let capturedReply = '';
      const resetInput = () => {
        heard = false;
        partial = '';
        capturedReply = '';
        detectsVoice = activity();
      };
      const matchesReply = (text: string) => !!text && (' ' + capturedReply + ' ').includes(' ' + text + ' ');
      const interrupt = () => {
        if (!heard || !partial || !playing || interrupted || matchesReply(partial)) return;
        interrupted = true;
        void audio.interrupt().catch(fail);
      };
      const speak = (text: string) => {
        lastReply = words(text);
        interrupted = false;
        void audio.speak(text).catch(fail);
      };
      const input = audio.addListener('input', (event) => {
        if (!current()) return;
        if (event.kind === 'error') return end(failures[event.reason]);
        if (event.kind === 'noSpeech') return resetInput();
        if (event.kind === 'level') {
          silentMs = event.rms < NO_SOUND_RMS ? silentMs + event.ms : 0;
          const wasSilent = isSilent;
          isSilent = silentMs >= NO_SOUND_MS;
          if (event.playing !== playing || isSilent !== wasSilent) {
            playing = event.playing;
            store.set({ status: isSilent ? 'No sound from your microphone' : playing ? 'Speaking · Talk to interrupt' : turn ? 'Waiting for reply' : 'Listening' });
          }
          const now = Date.now();
          if (playing) echoUntil = now + 1200;
          if (detectsVoice(event.rms, event.ms)) {
            // The recognizer can finalize well after the speaker tail has ended.
            if (now < echoUntil) capturedReply = lastReply;
            heard = true;
            interrupt();
          }
          return;
        }
        const text = event.text.trim();
        partial = words(text);
        if (!event.final) return interrupt();
        const accepted = heard && partial && !matchesReply(partial);
        if (accepted) interrupt();
        resetInput();
        if (!accepted) return;
        if (test) {
          speak('I heard you. You can interrupt this local test again.');
          return;
        }
        turn = chat.sendSpoken(text);
        store.set({ status: 'Waiting for reply', notice: null });
      });
      const unsubscribe = chat.store.subscribe(() => {
        if (!current() || !turn) return;
        const { transcript, outgoing } = chat.store.get();
        if (outgoing?.turnId === turn && outgoing.problem) return end(outgoing.problem);
        const outcome = transcript.outcomes.get(turn);
        if (!outcome) return;
        const finished = turn;
        turn = null;
        if (outcome === 'completed') {
          // A message before a tool call may just be a preamble.
          for (let i = transcript.entries.length - 1; i >= 0; i--) {
            const entry = transcript.entries[i];
            if (entry?.kind === 'assistant' && entry.turnId === finished) return speak(entry.text);
          }
        }
        const notice = outcome === 'failed' ? 'The request failed.' : outcome === 'cancelled' ? 'The request was cancelled.' : 'The request finished without a spoken reply.';
        store.set({ status: 'Listening', notice });
      });
      disconnect = () => { input.remove(); unsubscribe(); };
      const result = await audio.start();
      if (!current()) return;
      if (result !== 'ready') return end(failures[result]);
      store.set({ status: test ? 'Local audio test' : 'Listening' });
      if (test) speak('This is a local voice test. Start talking while I speak to interrupt me.');
    } catch { fail(); }
  }

  /** Android also reports the background while its permission dialog covers the app. */
  const background = () => { if (!asking) end(); };

  return { store, start, end, background, dismiss: () => store.set({ notice: null }) };
}
