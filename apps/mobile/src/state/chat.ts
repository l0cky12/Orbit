import { DaemonError, problemText, type DaemonClient } from '../api/client';
import type { Selection, Settlement } from '../api/schema';
import { NEW_CHAT, retryDelay, type Unsent } from './connection';
import { createStore, type Store } from './store';
import { addEvents, emptyTranscript, type Transcript } from './transcript';

/** Shown on a message that was still on its way when the chat or the app closed. Orbit drops a turn it already has, so sending it again is safe. */
const UNCONFIRMED = 'It may not have reached Orbit.';

export type Outgoing = { turnId: string; text: string; problem: string | null };
export type ChatState = {
  sessionId: string | null;
  phase: 'new' | 'loading' | 'ready' | 'failed';
  link: 'live' | 'reconnecting';
  transcript: Transcript;
  outgoing: Outgoing | null;
  stopping: boolean;
  deciding: readonly string[];
  /** Undefined until you choose one here, so that the chat keeps the model of its last turn. */
  chosen: Selection | null | undefined;
  problem: string | null;
};

type ChatClient = Pick<DaemonClient, 'session' | 'createSession' | 'post' | 'stop' | 'decide' | 'settleQuestionCard' | 'stream'>;
type UnsentMessages = Pick<Unsent, 'store' | 'keep'>;
type Options = {
  client: ChatClient;
  sessionId: string | null;
  unsent: UnsentMessages;
  selection?: Selection | null;
  newId?: () => string;
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  random?: () => number;
};

export type Chat = {
  store: Store<ChatState>;
  /** Connects while the app is in front, because iOS cuts connections in the background. */
  resume(): void;
  pause(): void;
  /** Tries again at once instead of after the wait, for when the computer answers again. */
  reconnect(): void;
  send(text: string): Promise<void>;
  retry(): Promise<void>;
  discard(): string;
  stop(): Promise<void>;
  decide(callId: string, decision: 'approve' | 'deny'): Promise<void>;
  settleQuestionCard(callId: string, settlement: Settlement): Promise<void>;
  choose(selection: Selection | null): void;
  dismissProblem(): void;
};
export type Chats = { open(options: Omit<Options, 'unsent'>): Chat };

export const selectionOf = ({ chosen, transcript }: ChatState): Selection | null => (chosen === undefined ? transcript.selection : chosen);

export const titleFrom = (text: string): string => {
  const line = text.replace(/[*`~]+|^[#>\s]+/gm, '').trim().split('\n')[0]?.trim() ?? '';
  return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line;
};

const randomId = () => `phone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

const pauseFor = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });

export function createChat({ client, sessionId, unsent, selection, newId = randomId, wait = pauseFor, random = Math.random }: Options): Chat {
  const restored = unsent.store.get().byChat[sessionId ?? NEW_CHAT];
  const store = createStore<ChatState>({
    sessionId,
    phase: sessionId === null ? 'new' : 'loading',
    link: 'live',
    transcript: emptyTranscript,
    outgoing: restored ? { ...restored, problem: restored.problem ?? UNCONFIRMED } : null,
    stopping: false,
    deciding: [],
    chosen: sessionId === null ? (selection ?? null) : undefined,
    problem: null,
  });
  let following: AbortController | null = null;
  let isShown = false;
  const savedAs = () => store.get().sessionId ?? NEW_CHAT;

  function apply(events: Parameters<typeof addEvents>[1], readyAt: number) {
    const state = store.get();
    const transcript = addEvents(state.transcript, events);
    const arrived = state.outgoing !== null && transcript.entries.some((entry) => entry.kind === 'user' && entry.turnId === state.outgoing?.turnId);
    const isReady = transcript.lastSeq >= readyAt;
    store.set({
      transcript,
      link: 'live',
      phase: isReady ? 'ready' : state.phase,
      problem: isReady && state.phase === 'loading' ? null : state.problem,
      outgoing: arrived ? null : state.outgoing,
      stopping: state.stopping && transcript.turnId !== null,
    });
    if (arrived) unsent.keep(savedAs(), null);
  }

  async function follow(id: string, signal: AbortSignal) {
    let attempt = 0;
    while (!signal.aborted) {
      try {
        const { lastSeq } = await client.session(id);
        if (signal.aborted) return;
        apply([], lastSeq);
        for await (const events of client.stream(id, store.get().transcript.lastSeq, signal)) {
          if (signal.aborted) return;
          attempt = 0;
          apply(events, lastSeq);
        }
      } catch (error) {
        if (signal.aborted) return;
        const isFinal = error instanceof DaemonError && (error.problem === 'refused' || error.problem === 'unproven' || error.status === 404);
        if (isFinal) return store.set({ phase: 'failed', problem: problemText(error) });
        if (store.get().phase === 'loading') store.set({ problem: problemText(error) });
      }
      store.set({ link: 'reconnecting' });
      await wait(retryDelay(attempt, random), signal);
      attempt += 1;
    }
  }

  function pause() {
    isShown = false;
    following?.abort();
    following = null;
  }

  function resume() {
    isShown = true;
    startFollowing();
  }

  function startFollowing() {
    const { sessionId: id } = store.get();
    if (!isShown || id === null || following) return;
    if (store.get().phase === 'failed') store.set({ phase: 'loading', problem: null });
    following = new AbortController();
    void follow(id, following.signal);
  }

  /** Keeps the message on the phone from the moment it leaves until the computer accepts it, even if the chat is closed by then. */
  async function deliver({ turnId, text }: Outgoing) {
    const sending = { turnId, text, problem: null };
    store.set({ outgoing: sending });
    unsent.keep(savedAs(), sending);
    try {
      let id = store.get().sessionId;
      if (id === null) {
        id = (await client.createSession(titleFrom(text))).id;
        unsent.keep(NEW_CHAT, null);
        store.set({ sessionId: id });
        unsent.keep(id, sending);
      }
      await client.post(id, { text, turnId, selection: selectionOf(store.get()) ?? undefined });
      unsent.keep(id, null);
      startFollowing();
    } catch (error) {
      if (store.get().outgoing?.turnId !== turnId) return;
      const failed = { turnId, text, problem: problemText(error) };
      store.set({ outgoing: failed });
      unsent.keep(savedAs(), failed);
    }
  }

  async function sendOnce(callId: string, send: (sessionId: string) => Promise<unknown>) {
    const { sessionId: id, deciding } = store.get();
    if (id === null || deciding.includes(callId)) return;
    store.set({ deciding: [...deciding, callId], problem: null });
    try {
      await send(id);
    } catch (error) {
      store.set({ problem: problemText(error) });
    }
    store.set((state) => ({ deciding: state.deciding.filter((other) => other !== callId) }));
  }

  return {
    store,
    resume,
    pause,
    reconnect() {
      if (!following || store.get().link !== 'reconnecting') return;
      pause();
      resume();
    },
    async send(typed) {
      const text = typed.trim();
      const { outgoing, transcript } = store.get();
      if (!text || outgoing || transcript.turnId !== null) return;
      await deliver({ turnId: newId(), text, problem: null });
    },
    async retry() {
      const { outgoing } = store.get();
      if (outgoing?.problem) await deliver(outgoing);
    },
    discard() {
      const { outgoing } = store.get();
      store.set({ outgoing: null });
      unsent.keep(savedAs(), null);
      return outgoing?.text ?? '';
    },
    async stop() {
      const { sessionId: id, transcript, stopping } = store.get();
      if (id === null || transcript.turnId === null || stopping) return;
      store.set({ stopping: true, problem: null });
      try {
        await client.stop(id, transcript.turnId);
      } catch (error) {
        store.set({ stopping: false, problem: `Could not stop it. ${problemText(error)}` });
      }
    },
    decide: (callId, decision) => sendOnce(callId, (id) => client.decide(id, callId, decision)),
    settleQuestionCard: (callId, settlement) => sendOnce(callId, (id) => client.settleQuestionCard(id, callId, settlement)),
    choose: (chosen) => store.set({ chosen }),
    dismissProblem: () => store.set({ problem: null }),
  };
}

/**
 * Hands out the chat that already has a message on its way or not sent, so that opening that conversation again shows
 * the message instead of a second copy that could send it twice.
 */
export function createChats(unsent: UnsentMessages): Chats {
  const busy = new Map<string, { client: ChatClient; chat: Chat }>();
  return {
    open(options) {
      const kept = busy.get(options.sessionId ?? NEW_CHAT);
      if (kept?.client === options.client) return kept.chat;
      const chat = createChat({ ...options, unsent });
      const entry = { client: options.client, chat };
      const track = () => {
        const { sessionId, outgoing } = chat.store.get();
        for (const [key, other] of busy) if (other === entry) busy.delete(key);
        if (outgoing) busy.set(sessionId ?? NEW_CHAT, entry);
      };
      chat.store.subscribe(track);
      track();
      return chat;
    },
  };
}
