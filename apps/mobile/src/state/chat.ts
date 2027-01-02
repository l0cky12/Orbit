import { DaemonError, problemText, type DaemonClient } from '../api/client';
import type { AgentEvent, Selection, Session, Settlement } from '../api/schema';
import { NEW_CHAT, retryDelay, type Drafts, type Unsent } from './connection';
import { createStore, type Store } from './store';
import { addEvents, emptyTranscript, isSpoken, spokenTurn, type Transcript } from './transcript';

/** Shown on a message that was still on its way when the chat or the app closed. Skydocked drops a turn it already has, so sending it again is safe. */
const UNCONFIRMED = 'It may not have reached Skydocked.';
const EARLIER_ARRIVED = 'Your earlier message had already reached Skydocked, so the edited one was not sent. Look at the chat, then send it again if you still want to.';
const CANNOT_CHECK = 'The earlier version of this message may have reached Skydocked, and the app cannot check that now, so the edited one was not sent. Try again when Skydocked answers.';
const REPLAY_LIMIT = 512;
const REPLAY_MS = 8;

type Delivery = { draftId?: string; turnId: string; text: string; problem: string | null; replyTo?: string | undefined; selection?: Selection | undefined };
export type Outgoing = Delivery & { more?: Delivery[] | undefined };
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

type ChatClient = Pick<DaemonClient, 'session' | 'createSession' | 'events' | 'post' | 'stop' | 'decide' | 'settleQuestionCard' | 'stream'>;
type UnsentMessages = Pick<Unsent, 'store' | 'keep' | 'flush'>;
type DraftMessages = Pick<Drafts, 'store' | 'keep' | 'flush'>;
type Options = {
  client: ChatClient;
  sessionId: string | null;
  unsent: UnsentMessages;
  /** Without it, what you type is not kept. */
  drafts?: DraftMessages;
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
  /** What was typed here and not sent, from the keychain. */
  draft(): string;
  /** Keeps what you type on the phone, in this conversation, until you send or delete it. */
  type(text: string): void;
  canSubmit(text: string): boolean;
  send(text: string): Promise<void>;
  resend(text: string): Promise<void>;
  sendFromInbox(text: string, turnId: string, accepted: () => void): Promise<void>;
  /** Sends what was said in a voice call. The chat does not show it, nor the reply. */
  sendSpoken(text: string): string;
  retry(): Promise<void>;
  /** Removes the message that did not arrive, and gives back its text. */
  discard(): string;
  /** Takes the message that did not arrive back into the draft, so that you can change it before you send it again. */
  edit(): Promise<string>;
  reply(id: string, quote: string): void;
  stop(target?: string): Promise<void>;
  decide(callId: string, decision: 'approve' | 'deny'): Promise<void>;
  settleQuestionCard(callId: string, settlement: Settlement): Promise<void>;
  choose(selection: Selection | null): void;
  dismissProblem(): void;
};
export type Chats = { accepted(turnId: string): Promise<string | undefined>; open(options: Omit<Options, 'unsent' | 'drafts'>): Chat };

export const selectionOf = ({ chosen, transcript }: ChatState): Selection | null => (chosen === undefined ? transcript.selection : chosen);

export const titleFrom = (text: string): string => {
  const line = text.replace(/[*`~]+|^[#>\s]+/gm, '').trim().split('\n')[0]?.trim() ?? '';
  return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line;
};

const randomId = () => `phone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

const isApproval = (event: AgentEvent) => event.kind === 'waiting_approval' || event.kind === 'approval_decided' ||
  (event.kind === 'tool_call' && event.access === 'needs_approval');

export const pauseFor = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish);
  });

export function createChat({ client, sessionId, unsent, drafts, selection, newId = randomId, wait = pauseFor, random = Math.random }: Options): Chat {
  const restored = unsent.store.get().byChat[sessionId ?? NEW_CHAT];
  const typedBefore = drafts?.store.get().byChat[sessionId ?? NEW_CHAT];
  const confirmed = new Set<string>();
  const pending = new Map<string, Delivery>();
  if (restored) {
    const { more = [], ...first } = restored;
    // A crash during a send can leave two copies. Only a shared draft ID proves they are the same message.
    if (typedBefore?.id && [first, ...more].some(item => item.draftId === typedBefore.id)) drafts?.keep(sessionId ?? NEW_CHAT, null);
    for (const item of [first, ...more]) pending.set(item.turnId, { ...item, problem: item.problem ?? UNCONFIRMED });
  }
  let opening: Promise<string> | undefined;
  let stoppingId: string | undefined;
  const store = createStore<ChatState>({
    sessionId,
    phase: sessionId === null ? 'new' : 'loading',
    link: 'live',
    transcript: emptyTranscript,
    outgoing: pending.values().next().value ?? null,
    stopping: false,
    deciding: [],
    chosen: sessionId === null ? (selection ?? null) : undefined,
    problem: null,
  });
  let following: AbortController | null = null;
  let isShown = false;
  let isChecking = false;
  const savedAs = () => store.get().sessionId ?? NEW_CHAT;

  function savePending() {
    const [first, ...more] = [...pending.values()].sort((a, b) => Number(!!b.problem) - Number(!!a.problem));
    store.set({ outgoing: first ?? null });
    const [saved, ...others] = [first, ...more].filter((item): item is Delivery => !!item && !confirmed.has(item.turnId));
    unsent.keep(savedAs(), saved ? { ...saved, ...(others.length && { more: others }) } : null);
  }

  function apply(events: readonly AgentEvent[], readyAt: number) {
    const state = store.get();
    const transcript = addEvents(state.transcript, events);
    const before = pending.size;
    for (const event of events) if (event.kind === 'turn_started' || event.kind === 'chat_pending') {
      pending.delete(event.turnId);
      confirmed.delete(event.turnId);
    }
    const isReady = transcript.lastSeq >= readyAt;
    store.set({
      transcript,
      link: 'live',
      phase: isReady ? 'ready' : state.phase,
      problem: isReady && state.phase === 'loading' ? null : state.problem,
      stopping: state.stopping && !!transcript.active?.some(item => item.turnId === stoppingId),
    });
    if (pending.size !== before) savePending();
  }

  /** Each connection has its own saved cursor. Beyond it, publish every live read immediately. */
  function replay({ lastSeq, status }: Session, signal: AbortSignal) {
    let first = true;
    let batch: AgentEvent[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let deadline = 0;

    function flush() {
      if (!batch.length) return;
      first = false;
      clearTimeout(timer);
      timer = undefined;
      const events = batch;
      batch = [];
      apply(events, lastSeq);
    }

    function push(events: AgentEvent[]) {
      const published = store.get().transcript.lastSeq;
      if (!batch.length && published >= lastSeq) return apply(events, lastSeq);
      // Sequence numbers are shared by all chats. Reads can overlap or skip numbers.
      let cursor = Math.max(published, batch.at(-1)?.seq ?? 0);
      let immediate = first;
      for (const event of events) {
        if (event.seq <= cursor) continue;
        cursor = event.seq;
        batch.push(event);
        // A running chat can already have an unanswered approval in its saved history.
        if (status !== 'idle' && isApproval(event)) immediate = true;
        if (batch.length === REPLAY_LIMIT && cursor < lastSeq) {
          flush();
          if (signal.aborted) return;
        }
      }
      if (!batch.length) return;
      // A backlog of resolved reads can keep the timer from running. Check the clock too.
      if (immediate || cursor >= lastSeq || (timer !== undefined && performance.now() >= deadline)) return flush();
      if (timer === undefined) {
        deadline = performance.now() + REPLAY_MS;
        timer = setTimeout(flush, REPLAY_MS);
      }
    }
    return { push, flush };
  }

  async function follow(id: string, signal: AbortSignal) {
    let attempt = 0;
    while (!signal.aborted) {
      try {
        const session = await client.session(id);
        if (signal.aborted) return;
        apply([], session.lastSeq);
        const history = replay(session, signal);
        signal.addEventListener('abort', history.flush);
        try {
          for await (const events of client.stream(id, store.get().transcript.lastSeq, signal)) {
            if (signal.aborted) return;
            attempt = 0;
            history.push(events);
          }
        } finally {
          signal.removeEventListener('abort', history.flush);
          history.flush();
        }
      } catch (error) {
        if (signal.aborted) return;
        const isFinal = error instanceof DaemonError && (error.problem === 'refused' || error.problem === 'unproven' || error.status === 404);
        if (isFinal) return store.set({ phase: 'failed', problem: problemText(error) });
        if (store.get().phase === 'loading') store.set({ problem: problemText(error) });
      }
      if (signal.aborted) return;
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

  /** The draft of this conversation, when `text` is what it says. */
  const draftFor = (text: string) => {
    const kept = drafts?.store.get().byChat[savedAs()];
    return kept?.text.trim() === text.trim() ? kept : undefined;
  };

  function canSubmit(text: string) {
    if (!text.trim()) return false;
    return !draftFor(text)?.replyTo || /^> [^\n]+\n\n\s*\S/.test(text);
  }

  /** Keeps the message on the phone from the moment it leaves until the computer accepts it, even if the chat is closed by then. */
  async function deliver(item: Delivery, accepted?: () => void) {
    const { turnId, text, selection, replyTo } = item;
    const previous = pending.get(turnId);
    pending.set(turnId, { ...item, problem: null });
    savePending();
    if ((!previous && item.draftId) || accepted) {
      await unsent.flush();
      if (!pending.has(turnId)) return;
      const durable = unsent.store.get();
      const saved = durable.byChat[savedAs()];
      if (durable.saving !== 'saved' || !saved || ![saved, ...(saved.more ?? [])].some(entry => entry.turnId === turnId)) {
        const problem = 'Could not save the outgoing message. Unlock the phone and try again.';
        // If typing has replaced this draft, the outbox is the only copy left to retry.
        if (item.draftId && drafts?.store.get().byChat[savedAs()]?.id !== item.draftId) {
          pending.set(turnId, { ...item, problem });
        } else {
          pending.delete(turnId);
        }
        savePending();
        await drafts?.flush();
        store.set({ problem });
        return;
      }
      if (item.draftId && drafts?.store.get().byChat[savedAs()]?.id === item.draftId) drafts.keep(savedAs(), null);
      try {
        accepted?.();
      } catch (error) {
        pending.set(turnId, { ...item, problem: UNCONFIRMED });
        savePending();
        throw error;
      }
    }
    try {
      let id = store.get().sessionId;
      if (id === null) {
        opening ??= client.createSession(isSpoken(turnId) ? 'Voice chat' : titleFrom(text)).then(session => {
          const draft = drafts?.store.get().byChat[NEW_CHAT];
          if (draft && !turnId.startsWith('inbox-')) {
            drafts?.keep(session.id, draft);
            drafts?.keep(NEW_CHAT, null);
          }
          store.set({ sessionId: session.id });
          savePending();
          unsent.keep(NEW_CHAT, null);
          return session.id;
        }).finally(() => { opening = undefined; });
        id = await opening;
      }
      await client.post(id, { text, turnId, selection, ...(replyTo && { replyTo }) });
      if (pending.has(turnId)) {
        confirmed.add(turnId);
        savePending();
      }
      startFollowing();
    } catch (error) {
      if (!pending.has(turnId)) return;
      pending.set(turnId, { ...item, problem: problemText(error) });
      savePending();
    }
  }

  /**
   * Looks in Skydocked for the turn of a message that was changed after it failed to send. The same turn id is safe to send again, but
   * the changed text is a new turn, so it must not go out when the old one is there.
   */
  async function isAbsent(turnId: string): Promise<boolean> {
    const { sessionId: id } = store.get();
    if (id === null) return clearReplaced(turnId, true);
    try {
      let after = store.get().transcript.lastSeq;
      for (;;) {
        const events = await client.events(id, after);
        if (events.length === 0) break;
        apply(events, Number.POSITIVE_INFINITY);
        const next = store.get().transcript.lastSeq;
        if (next <= after) break;
        after = next;
      }
    } catch {
      store.set({ problem: CANNOT_CHECK });
      return false;
    }
    const arrived = store.get().transcript.entries.some((entry) => entry.kind === 'user' && entry.turnId === turnId);
    if (arrived) store.set({ problem: EARLIER_ARRIVED });
    return clearReplaced(turnId, !arrived);
  }

  /** Whether the earlier version is known to be absent or present, the edited text no longer needs the check. */
  function clearReplaced(turnId: string, isGone: boolean): boolean {
    const earlier = drafts?.store.get().byChat[savedAs()];
    if (earlier?.replaces !== turnId) return false;
    const { replaces: _checked, ...draft } = earlier;
    drafts?.keep(savedAs(), draft);
    return isGone;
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
    draft: () => drafts?.store.get().byChat[savedAs()]?.text ?? '',
    canSubmit,
    reply(id, quote) {
      const earlier = drafts?.store.get().byChat[savedAs()];
      const body = earlier?.replyTo ? earlier.text.replace(/^> [^\n]+\n\n/, '') : this.draft();
      const text = '> ' + quote.replace(/\s+/g, ' ').slice(0, 80) + '\n\n' + body;
      drafts?.keep(savedAs(), { text, replyTo: id, ...(earlier?.replaces && { replaces: earlier.replaces }) });
    },
    type(text) {
      const earlier = drafts?.store.get().byChat[savedAs()];
      const followUpId = earlier?.text.trim() === text.trim() ? earlier.followUpId : undefined;
      drafts?.keep(savedAs(), text.trim() ? {
        text, ...(earlier?.replyTo && text.startsWith('> ') && { replyTo: earlier.replyTo }), ...(earlier?.replaces && { replaces: earlier.replaces }), ...(followUpId && { followUpId }),
      } : null);
    },
    sendSpoken(text) {
      const turnId = spokenTurn(newId());
      const choice = selectionOf(store.get());
      void deliver({ turnId, text, problem: null, ...(choice && { selection: choice }) });
      return turnId;
    },
    async resend(text) {
      const choice = selectionOf(store.get());
      await deliver({ turnId: newId(), text, problem: null, ...(choice && { selection: choice }) });
    },
    async sendFromInbox(text, turnId, accepted) {
      const choice = selectionOf(store.get());
      await deliver({ turnId, text, problem: null, ...(choice && { selection: choice }) }, accepted);
    },
    async send(typed) {
      const text = typed.trim();
      if (!canSubmit(typed) || isChecking) return;
      if ([...pending.values()].some(item => !item.problem && item.text === text && !draftFor(text))) return;
      const original = draftFor(text);
      if (original?.id && [...pending.values()].some(item => item.draftId === original.id)) return;
      const replyTo = original?.replyTo;
      if (original?.followUpId) return;
      const replaces = original?.replaces;
      if (replaces) {
        isChecking = true;
        try {
          if (!(await isAbsent(replaces)) || !draftFor(text)) return;
        } finally {
          isChecking = false;
        }
      }
      const choice = selectionOf(store.get());
      const turnId = newId();
      const draft = draftFor(text);
      const draftId = draft && (draft.id ?? randomId());
      if (draft && drafts && draftId) {
        // Save the shared identity first. A restart between the two writes can
        // then distinguish the original draft from a new one with the same text.
        if (!draft.id) drafts.keep(savedAs(), { ...draft, id: draftId });
        isChecking = true;
        try {
          await drafts.flush();
          if (drafts.store.get().saving !== 'saved') {
            store.set({ problem: 'Could not save this draft. Unlock the phone and try again.' });
            return;
          }
          if (drafts.store.get().byChat[savedAs()]?.id !== draftId) return;
        } finally {
          isChecking = false;
        }
      }
      await deliver({ turnId, text, problem: null, ...(draftId && { draftId }), ...(choice && { selection: choice }), ...(replyTo && { replyTo }) });
    },
    async retry() {
      const { outgoing } = store.get();
      if (outgoing?.problem) await deliver(outgoing);
    },
    discard() {
      const { outgoing } = store.get();
      if (outgoing) pending.delete(outgoing.turnId);
      savePending();
      return outgoing?.text ?? '';
    },
    async edit() {
      const { outgoing } = store.get();
      if (!outgoing) return '';
      const key = savedAs();
      const text = [outgoing.text, drafts?.store.get().byChat[key]?.text].filter(Boolean).join('\n');
      // The earlier send may have reached Skydocked even though the phone never heard, so the edited text remembers it.
      drafts?.keep(key, { text, replaces: outgoing.turnId, ...(outgoing.replyTo && { replyTo: outgoing.replyTo }) });
      // The unsent copy goes only once the draft is safe on the phone.
      await drafts?.flush();
      if ((!drafts || drafts.store.get().saving === 'saved') && pending.get(outgoing.turnId) === outgoing) {
        pending.delete(outgoing.turnId);
        savePending();
      }
      return text;
    },
    async stop(target) {
      const { sessionId: id, transcript, stopping } = store.get();
      if (id === null || transcript.turnId === null || stopping) return;
      if (!target && (transcript.active?.length ?? 0) > 1) return;
      const turn = target ?? transcript.turnId;
      if (!transcript.active?.some(item => item.turnId === turn)) return;
      stoppingId = turn;
      store.set({ stopping: true, problem: null });
      try {
        await client.stop(id, turn);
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
export function createChats(unsent: UnsentMessages, drafts?: DraftMessages): Chats {
  const busy = new Map<string, { client: ChatClient; chat: Chat }>();
  return {
    async accepted(turnId) {
      await unsent.flush();
      const { byChat, saving } = unsent.store.get();
      if (saving !== 'saved') return;
      return Object.keys(byChat).find(id => {
        const item = byChat[id];
        return item?.turnId === turnId || item?.more?.some(other => other.turnId === turnId);
      });
    },
    open(options) {
      const kept = busy.get(options.sessionId ?? NEW_CHAT);
      if (kept?.client === options.client) return kept.chat;
      const chat = createChat({ ...options, unsent, ...(drafts && { drafts }) });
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
