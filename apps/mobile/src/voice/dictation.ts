import { createStore, type Store } from '../state/store';
import { PHONE } from '../lib/phone';

export type RecognizerEvent =
  | { kind: 'level'; level: number }
  | { kind: 'text'; transcript: string; isFinal: boolean }
  | { kind: 'error'; code: string }
  | { kind: 'end' };

/** Records and transcribes in one native session. `level` is between 0 and 1. */
export type Recognizer = {
  requestPermission(): Promise<boolean>;
  start(): void;
  stop(): void;
  abort(): void;
  listen(onEvent: (event: RecognizerEvent) => void): () => void;
};

export type Voice = { kind: 'idle'; notice: string | null } | { kind: 'starting' } | { kind: 'listening'; levels: readonly number[] } | { kind: 'finishing' };

export type Dictation = {
  store: Store<{ voice: Voice }>;
  start(): Promise<void>;
  stop(): void;
  cancel(): void;
  dismiss(): void;
  connect(onHeard: (text: string) => void): () => void;
};

export const BARS = 28;

export const notices = {
  denied: 'Skydocked cannot use the microphone. Allow Microphone and Speech Recognition for Skydocked in Settings. You can still type.',
  silent: 'Skydocked did not hear anything. Try again.',
  offline: `Speech recognition needs the internet on this ${PHONE}. Connect and try again.`,
  busy: 'The microphone is in use. Try again in a moment.',
  language: `Speech recognition does not support the language of this ${PHONE}.`,
  unavailable: 'Speech recognition is not available right now. You can still type.',
};

const noticeFor = (code: string): string =>
  ({
    'not-allowed': notices.denied,
    'service-not-allowed': notices.denied,
    'no-speech': notices.silent,
    'speech-timeout': notices.silent,
    network: notices.offline,
    'audio-capture': notices.busy,
    busy: notices.busy,
    interrupted: notices.busy,
    'language-not-supported': notices.language,
  })[code] ?? notices.unavailable;

const join = (...parts: string[]) =>
  parts
    .map((part) => part.trim())
    .filter(Boolean)
    .join(' ');

export function createDictation(recognizer: Recognizer): Dictation {
  const store = createStore<{ voice: Voice }>({ voice: { kind: 'idle', notice: null } });
  const voice = () => store.get().voice;
  let heard = { done: '', pending: '' };
  let onHeard: ((text: string) => void) | null = null;
  let unlisten = () => {};

  const settle = (notice: string | null) => {
    unlisten();
    unlisten = () => {};
    store.set({ voice: { kind: 'idle', notice } });
  };

  const finish = (notice: string) => {
    const text = join(heard.done, heard.pending);
    settle(text && notice === notices.silent ? null : notice);
    if (text) onHeard?.(text);
  };

  const handle = (event: RecognizerEvent) => {
    const now = voice();
    if (now.kind !== 'listening' && now.kind !== 'finishing') return;
    switch (event.kind) {
      case 'level':
        if (now.kind === 'listening') store.set({ voice: { kind: 'listening', levels: [...now.levels.slice(1), Math.min(1, Math.max(0, event.level))] } });
        return;
      case 'text':
        heard = event.isFinal ? { done: join(heard.done, event.transcript), pending: '' } : { done: heard.done, pending: event.transcript };
        return;
      case 'error':
        if (event.code !== 'aborted') finish(noticeFor(event.code));
        return;
      case 'end':
        finish(notices.silent);
    }
  };

  const cancel = () => {
    const was = voice().kind;
    if (was === 'idle') return;
    settle(null);
    if (was !== 'starting') recognizer.abort();
  };

  return {
    store,
    async start() {
      if (voice().kind !== 'idle') return;
      store.set({ voice: { kind: 'starting' } });
      const isAllowed = await recognizer.requestPermission().catch(() => false);
      if (voice().kind !== 'starting') return;
      if (!isAllowed) return settle(notices.denied);
      heard = { done: '', pending: '' };
      unlisten = recognizer.listen(handle);
      store.set({ voice: { kind: 'listening', levels: Array<number>(BARS).fill(0) } });
      try {
        recognizer.start();
      } catch {
        settle(notices.unavailable);
      }
    },
    stop() {
      if (voice().kind !== 'listening') return;
      store.set({ voice: { kind: 'finishing' } });
      recognizer.stop();
    },
    cancel,
    dismiss() {
      const now = voice();
      if (now.kind === 'idle' && now.notice !== null) store.set({ voice: { kind: 'idle', notice: null } });
    },
    connect(listener) {
      onHeard = listener;
      return () => {
        cancel();
        onHeard = null;
      };
    },
  };
}

export type Selection = { start: number; end: number };

/** Puts `heard` in place of the selection, or after the text when nothing was selected, with a space on each side where a word touches it. */
export function insertHeard(text: string, selection: Selection | null, heard: string): { text: string; cursor: number } {
  const clamp = (at: number) => Math.min(Math.max(at, 0), text.length);
  const start = clamp(selection?.start ?? text.length);
  const end = Math.max(start, clamp(selection?.end ?? text.length));
  const before = text.slice(0, start);
  const after = text.slice(end);
  const words = `${before === '' || /\s$/.test(before) ? '' : ' '}${heard.trim()}`;
  const inserted = `${words}${after === '' || /^\s/.test(after) ? '' : ' '}`;
  return { text: before + inserted + after, cursor: start + words.length };
}
