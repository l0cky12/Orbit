import { isOpen, type Changes, type Draft, type DraftCard, type GmailAction } from "./types";

type Action = "save" | "review" | "send" | "discard" | "followUp";
type Field = keyof Changes;
type PendingFollowUp = { revision: number; text: string };

export interface Shown {
  readonly card: DraftCard | null;
  readonly unsaved: Changes;
  readonly conflicts: readonly Field[];
  readonly pendingFollowUp: PendingFollowUp | null;
  readonly busy: Exclude<Action, "save"> | null;
  readonly trouble: { readonly from: Action; readonly text: string } | null;
}

interface Store {
  get(): Shown;
  set(patch: Partial<Shown>): void;
  subscribe(listener: () => void): () => void;
}

interface Client {
  draftCard(id: string): Promise<DraftCard>;
  saveDraftCard(id: string, changes: Changes, revision: number): Promise<DraftCard>;
  reviewDraftCard(id: string, draft: Draft, revision: number): Promise<DraftCard>;
  sendDraftCard(id: string, draft: Draft, revision: number): Promise<DraftCard>;
  discardDraftCard(id: string, revision: number): Promise<DraftCard>;
  followUpDraftCard?(id: string, action: GmailAction): Promise<DraftCard>;
}

export interface Recovery {
  revision: number;
  base: Changes;
  writing: Changes;
  unsaved: Changes;
  conflicts: readonly Field[];
}

interface Options {
  delay: number;
  createStore(initial: Shown): Store;
  problem(error: unknown): string;
  outdated(error: unknown): boolean;
  requireSentCheck?: boolean;
  recovery?: { read(card: DraftCard): Recovery | null; write(copy: Recovery | null): void };
}

const fields = (changes: Changes) => Object.keys(changes) as Field[];
const isEmpty = (changes: Changes) => fields(changes).length === 0;
const differing = (changes: Changes, draft: Draft): Changes => Object.fromEntries(Object.entries(changes).filter(([field, text]) => Reflect.get(draft, field) !== text));
export const draftOnScreen = (card: DraftCard, unsaved: Changes): Draft => ({ ...card.draft, ...unsaved });
export const reviewedSlack = (card: DraftCard, unsaved: Changes) => isEmpty(unsaved) ? card.slackDelivery : undefined;
const writable = (card: DraftCard) => isOpen(card) && !(card.draft.service === "slack" && card.unconfirmed);

export function conflictWarning(card: DraftCard) {
  if (card.draft.service === "slack" && card.unconfirmed) return "Check delivery in Slack before discarding. Your local edits were not saved.";
  if (!isOpen(card)) return "This draft closed on another device. Copy your local edits before dismissing them.";
  return "This draft changed on another device. Choose which edits to keep.";
}

export function editorFor(client: Client, id: string, options: Options, onActivity: () => void = () => {}) {
  const store = options.createStore({ card: null, unsaved: {}, conflicts: [], pendingFollowUp: null, busy: null, trouble: null });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving: Promise<boolean> | null = null;
  let writing: Changes = {};
  let isNextDue = false;
  let loading: number | null = null;
  let requests = 0;
  let subscribers = 0;

  function copy() {
    const { card, unsaved, conflicts } = store.get();
    if (!card || isEmpty(unsaved)) return null;
    const base = Object.fromEntries(fields(unsaved).map(key => [key, Reflect.get(card.draft, key)]));
    return { revision: card.revision, base, writing, unsaved, conflicts };
  }

  // Rebase disjoint fields only. A later keystroke may have overtaken our own acknowledged write.
  function show(card: DraftCard, done?: Action) {
    const { card: before, trouble } = store.get();
    const pending = before ? copy() : options.recovery?.read(card);
    const unsaved = pending && !(done === "discard" && card.state === "discarded") ? differing(pending.unsaved, card.draft) : {};
    const conflicts = fields(unsaved).filter(key => {
      if (!pending) return false;
      if (!writable(card) || pending.conflicts.includes(key)) return true;
      const value = Reflect.get(card.draft, key);
      if (value === pending.base[key]) return false;
      return card.revision !== pending.revision + 1 || value !== pending.writing[key];
    });
    const moved = before && before.state !== card.state;
    store.set({ card, unsaved, conflicts, trouble: moved || trouble?.from === done || conflicts.length ? null : trouble });
    if (isEmpty(unsaved)) options.recovery?.write(null);
  }

  const fail = (from: Action, error: unknown) => store.set({ trouble: { from, text: options.problem(error) } });
  function stopTimer() {
    clearTimeout(timer);
    timer = undefined;
  }

  function schedule() {
    const { unsaved, conflicts } = store.get();
    if (!isEmpty(unsaved) && !conflicts.length) timer ??= setTimeout(flush, options.delay);
  }

  function flush() {
    stopTimer();
    const { card, unsaved, busy, conflicts } = store.get();
    isNextDue = saving !== null;
    if (saving || busy || !card || !writable(card) || conflicts.length || isEmpty(unsaved)) return;
    requests += 1;
    writing = unsaved;
    let stale = false;
    saving = client.saveDraftCard(id, unsaved, card.revision).catch(error => {
      if (!options.outdated(error)) throw error;
      // A rejected PATCH did not write anything. Compare the latest fields against the original base.
      writing = {};
      stale = true;
      return client.draftCard(id);
    }).then(
      result => {
        show(result, "save");
        writing = {};
        saving = null;
        if (isNextDue || (stale && result.revision > card.revision)) flush();
        else if (!stale) schedule();
        onActivity();
        return !stale;
      },
      (error: unknown) => {
        writing = {};
        saving = null;
        fail("save", error);
        if (isNextDue) flush();
        onActivity();
        return false;
      },
    );
  }

  function sync() {
    const { unsaved, conflicts, busy } = store.get();
    if (!isEmpty(unsaved) && !conflicts.length) return flush();
    if (loading === requests || saving || busy) return;
    const request = ++requests;
    loading = request;
    client.draftCard(id).then(card => {
      if (request !== requests) return;
      show(card);
      schedule();
    }).catch(() => {}).finally(() => {
      if (loading === request) loading = null;
      onActivity();
    });
  }

  async function settle(action: Exclude<Action, "save">, ask: (card: DraftCard, seen: Draft) => Promise<DraftCard>) {
    const { card: clicked, unsaved, busy, conflicts } = store.get();
    if (!clicked || busy || (conflicts.length && action !== "followUp")) return;
    const seen = draftOnScreen(clicked, unsaved);
    stopTimer();
    requests += 1;
    store.set({ busy: action });
    const ownSaves = saving === null ? 0 : 1;
    const saved = await saving;
    try {
      const { card, unsaved: left, conflicts: blocked } = store.get();
      const unchanged = saved !== false && card && card.state === clicked.state && card.revision <= clicked.revision + ownSaves && isEmpty(differing(draftOnScreen(card, left), seen));
      if (!unchanged || (blocked.length && action !== "followUp")) {
        if (!blocked.length) store.set({ trouble: { from: action, text: "This draft changed on another device. Check it, then try again." } });
      } else {
        show(await ask(card, seen), action);
      }
    } catch (error) {
      fail(action, error);
    } finally {
      store.set({ busy: null });
      sync();
      onActivity();
    }
  }

  function discardFollowUpEdit() {
    store.set({ pendingFollowUp: null, trouble: null });
    onActivity();
  }

  return {
    store: {
      ...store,
      subscribe(listener: () => void) {
        subscribers++;
        onActivity();
        const off = store.subscribe(listener);
        return () => {
          off();
          subscribers--;
          onActivity();
        };
      },
    },
    idle() {
      const { busy, unsaved, pendingFollowUp } = store.get();
      return !subscribers && !saving && loading === null && !busy && !pendingFollowUp && isEmpty(unsaved);
    },
    edit(changes: Changes) {
      const { card, unsaved, trouble, busy, conflicts } = store.get();
      if (!card || busy || conflicts.length || !writable(card)) return;
      store.set({ unsaved: { ...unsaved, ...changes }, trouble: trouble?.from === "send" || trouble?.from === "review" ? null : trouble });
      schedule();
    },
    resolve(choice: "local" | "remote") {
      const { card, conflicts, unsaved } = store.get();
      if (!card || !conflicts.length || (choice === "local" && !writable(card))) return;
      const keep = choice === "local" ? unsaved : Object.fromEntries(fields(unsaved).filter(key => !conflicts.includes(key)).map(key => [key, unsaved[key]]));
      store.set({ unsaved: keep, conflicts: [], trouble: null });
      if (isEmpty(keep)) options.recovery?.write(null);
      flush();
      onActivity();
    },
    flush,
    leave() {
      const pending = copy();
      if (pending) options.recovery?.write(pending);
      flush();
    },
    sync,
    review: () => settle("review", (card, seen) => client.reviewDraftCard(id, seen, card.revision)),
    send: (checkedRevision?: number) => settle("send", (card, seen) => {
      const changes = differing(seen, card.draft);
      if (card.unconfirmed && (seen.service === "slack" || (options.requireSentCheck && (checkedRevision !== card.revision || !isEmpty(changes))))) return Promise.resolve(card);
      if (seen.service === "slack" && !reviewedSlack(card, changes)) return Promise.resolve(card);
      return client.sendDraftCard(id, seen, card.revision);
    }),
    discard: () => settle("discard", card => client.discardDraftCard(id, card.revision)),
    editFollowUp(text: string) {
      const { card, busy, pendingFollowUp } = store.get();
      if (!card?.followUp || busy) return;
      store.set({ pendingFollowUp: { revision: pendingFollowUp?.revision ?? card.followUp.revision, text }, trouble: null });
    },
    discardFollowUpEdit,
    followUp: (action: GmailAction) => settle("followUp", async card => {
      const { pendingFollowUp } = store.get();
      if (!client.followUpDraftCard || (pendingFollowUp && action.action === "send")) return card;
      const result = await client.followUpDraftCard(id, action);
      if (action.action === "cancel" || (action.action === "review" && result.followUp?.status === "reviewed" && result.followUp.body === action.draft.body)) discardFollowUpEdit();
      return result;
    }),
  };
}

export type DraftEditor = ReturnType<typeof editorFor>;

const MAX_IDLE = 32;

export function editorCache(client: Client, optionsFor: (id: string) => Options) {
  const editors = new Map<string, DraftEditor>();
  let scheduled = false;

  // React can render a whole transcript before subscribing to any of its cards. Share the same
  // instances throughout that render, then bound the inactive set after subscriptions settle.
  function trimSoon() {
    if (scheduled || editors.size <= MAX_IDLE) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const idle = [...editors].filter(([, editor]) => editor.idle());
      for (const [key] of idle.slice(0, -MAX_IDLE)) editors.delete(key);
    });
  }
  function create(id: string): DraftEditor {
    const editor = editorFor(client, id, optionsFor(id), () => {
      if (!editor.idle() && !editors.has(id)) editors.set(id, editor);
      trimSoon();
    });
    return editor;
  }
  return {
    get(id: string) {
      const editor = editors.get(id) ?? create(id);
      editors.delete(id);
      editors.set(id, editor);
      trimSoon();
      return editor;
    },
    leave() {
      for (const editor of editors.values()) editor.leave();
    },
  };
}
