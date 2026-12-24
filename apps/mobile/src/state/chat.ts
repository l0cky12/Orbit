import { DaemonError, problemText, type DaemonClient } from '../api/client';
import type { Selection } from '../api/schema';
import { createStore, type Store } from './store';
import { addEvents, emptyTranscript, type Transcript } from './transcript';

const FIRST_RETRY_MS = 1_000;
const LAST_RETRY_MS = 15_000;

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

type ChatClient = Pick<DaemonClient, 'session' | 'createSession' | 'post' | 'stop' | 'decide' | 'stream'>;
type Options = { client: ChatClient; sessionId: string | null; selection?: Selection | null; newId?: () => string; wait?: (ms: number, signal: AbortSignal) => Promise<void> };

export type Chat = {
  store: Store<ChatState>;
  /** Connects while the app is in front, because iOS cuts connections in the background. */
  resume(): void;
  pause(): void;
  send(text: string): Promise<void>;
  retry(): Promise<void>;
  discard(): string;
  stop(): Promise<void>;
  decide(callId: string, decision: 'approve' | 'deny'): Promise<void>;
  choose(selection: Selection | null): void;
  dismissProblem(): void;
};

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

export function createChat({ client, sessionId, selection, newId = randomId, wait = pauseFor }: Options): Chat {
  const store = createStore<ChatState>({
    sessionId,
    phase: sessionId === null ? 'new' : 'loading',
    link: 'live',
    transcript: emptyTranscript,
    outgoing: null,
    stopping: false,
    deciding: [],
    chosen: sessionId === null ? (selection ?? null) : undefined,
    problem: null,
  });
  let following: AbortController | null = null;
  let isShown = false;

  function apply(events: Parameters<typeof addEvents>[1], readyAt: number) {
    store.set((state) => {
      const transcript = addEvents(state.transcript, events);
      const isRunning = transcript.turnId !== null;
      const arrived = transcript.entries.some((entry) => entry.kind === 'user' && entry.turnId === state.outgoing?.turnId);
      const isReady = transcript.lastSeq >= readyAt;
      return {
        transcript,
        link: 'live',
        phase: isReady ? 'ready' : state.phase,
        problem: isReady && state.phase === 'loading' ? null : state.problem,
        outgoing: arrived ? null : state.outgoing,
        stopping: state.stopping && isRunning,
      };
    });
  }

  async function follow(id: string, signal: AbortSignal) {
    let delay = FIRST_RETRY_MS;
    while (!signal.aborted) {
      try {
        const { lastSeq } = await client.session(id);
        if (signal.aborted) return;
        apply([], lastSeq);
        for await (const events of client.stream(id, store.get().transcript.lastSeq, signal)) {
          if (signal.aborted) return;
          delay = FIRST_RETRY_MS;
          apply(events, lastSeq);
        }
      } catch (error) {
        if (signal.aborted) return;
        const isFinal = error instanceof DaemonError && (error.problem === 'refused' || error.problem === 'unproven' || error.status === 404);
        if (isFinal) return store.set({ phase: 'failed', problem: problemText(error) });
        if (store.get().phase === 'loading') store.set({ problem: problemText(error) });
      }
      store.set({ link: 'reconnecting' });
      await wait(delay, signal);
      delay = Math.min(delay * 2, LAST_RETRY_MS);
    }
  }

  function startFollowing() {
    const { sessionId: id } = store.get();
    if (!isShown || id === null || following) return;
    if (store.get().phase === 'failed') store.set({ phase: 'loading', problem: null });
    following = new AbortController();
    void follow(id, following.signal);
  }

  async function deliver({ turnId, text }: Outgoing) {
    store.set({ outgoing: { turnId, text, problem: null } });
    try {
      const id = store.get().sessionId ?? (await client.createSession(titleFrom(text))).id;
      store.set({ sessionId: id });
      await client.post(id, { text, turnId, selection: selectionOf(store.get()) ?? undefined });
      startFollowing();
    } catch (error) {
      store.set(({ outgoing }) => (outgoing?.turnId === turnId ? { outgoing: { turnId, text, problem: problemText(error) } } : {}));
    }
  }

  return {
    store,
    resume() {
      isShown = true;
      startFollowing();
    },
    pause() {
      isShown = false;
      following?.abort();
      following = null;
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
    async decide(callId, decision) {
      const { sessionId: id, deciding } = store.get();
      if (id === null || deciding.includes(callId)) return;
      store.set({ deciding: [...deciding, callId], problem: null });
      try {
        await client.decide(id, callId, decision);
      } catch (error) {
        store.set({ problem: problemText(error) });
      }
      store.set((state) => ({ deciding: state.deciding.filter((other) => other !== callId) }));
    },
    choose: (chosen) => store.set({ chosen }),
    dismissProblem: () => store.set({ problem: null }),
  };
}
