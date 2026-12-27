import { problemText, type DaemonClient } from '../../api/client';
import { createStore, type Store } from '../../state/store';
import { isOpen, type Changes, type Draft, type DraftCard } from './schema';

const SAVE_EVERY_MS = 400;
const CHANGED = 'This draft changed on another device. Check it, then send again.';

type DraftClient = Pick<DaemonClient, 'draftCard' | 'saveDraftCard' | 'reviewDraftCard' | 'sendDraftCard' | 'discardDraftCard'>;
type Action = 'save' | 'review' | 'send' | 'discard';

class DraftChanged extends Error {}
const textOf = (error: unknown) => (error instanceof DraftChanged ? CHANGED : problemText(error));

export type Shown = {
  card: DraftCard | null;
  unsaved: Changes;
  busy: Exclude<Action, 'save'> | null;
  trouble: { from: Action; text: string } | null;
};

export type DraftEditor = {
  store: Store<Shown>;
  edit(changes: Changes): void;
  flush(): void;
  sync(): void;
  review(): Promise<void>;
  send(): Promise<void>;
  discard(): Promise<void>;
};

export const draftOnScreen = (card: DraftCard, unsaved: Changes): Draft => ({ ...card.draft, ...unsaved });

const differing = (changes: Changes, draft: Draft): Changes => Object.fromEntries(Object.entries(changes).filter(([field, text]) => Reflect.get(draft, field) !== text));
const isEmpty = (changes: Changes) => Object.keys(changes).length === 0;
export const reviewedSlack = (card: DraftCard, unsaved: Changes) => isEmpty(unsaved) ? card.slackDelivery : undefined;

export function createDraftEditor(client: DraftClient, id: string): DraftEditor {
  const store = createStore<Shown>({ card: null, unsaved: {}, busy: null, trouble: null });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving: Promise<void> | null = null;
  let isNextDue = false;
  let loading: number | null = null;
  let requests = 0;

  function show(card: DraftCard, done?: Action) {
    const { card: before, unsaved, trouble } = store.get();
    const hasMoved = before !== null && before.state !== card.state;
    store.set({ card, unsaved: isOpen(card) ? differing(unsaved, card.draft) : {}, trouble: hasMoved || trouble?.from === done ? null : trouble });
  }
  const fail = (from: Action, error: unknown) => store.set({ trouble: { from, text: textOf(error) } });

  function schedule() {
    timer ??= setTimeout(flush, SAVE_EVERY_MS);
  }
  function stopTimer() {
    clearTimeout(timer);
    timer = undefined;
  }

  function flush() {
    stopTimer();
    const { unsaved, busy } = store.get();
    isNextDue = saving !== null;
    if (saving !== null || busy !== null || isEmpty(unsaved)) return;
    requests += 1;
    saving = client.saveDraftCard(id, unsaved).then(
      (card) => {
        saving = null;
        show(card, 'save');
        if (isNextDue) flush();
        else if (!isEmpty(store.get().unsaved)) schedule();
      },
      (error: unknown) => {
        saving = null;
        fail('save', error);
        if (isNextDue) flush();
      },
    );
  }

  /** An answer that a newer request overtook is old, so it is dropped. */
  function load() {
    const isUnderWay = loading === requests;
    if (isUnderWay || saving !== null || store.get().busy !== null) return;
    const request = (requests += 1);
    loading = request;
    client
      .draftCard(id)
      .then((card) => {
        if (request === requests) show(card);
      })
      .catch(() => {})
      .finally(() => {
        if (loading === request) loading = null;
      });
  }

  function sync() {
    if (isEmpty(store.get().unsaved)) load();
    else flush();
  }

  async function settle(action: Exclude<Action, 'save'>, ask: (card: DraftCard, seen: Draft) => Promise<DraftCard>) {
    const { card: clicked, unsaved, busy } = store.get();
    if (clicked === null || busy !== null) return;
    const seen = draftOnScreen(clicked, unsaved);
    stopTimer();
    requests += 1;
    store.set({ busy: action });
    const ownSaves = saving === null ? 0 : 1;
    await saving;
    try {
      const { card, unsaved: left } = store.get();
      const isAsSeen = card !== null && card.state === clicked.state && card.revision <= clicked.revision + ownSaves && isEmpty(differing(draftOnScreen(card, left), seen));
      if (!isAsSeen) throw new DraftChanged();
      show(await ask(card, seen), action);
    } catch (error) {
      fail(action, error);
    }
    store.set({ busy: null });
    sync();
  }

  return {
    store,
    edit(changes) {
      const { unsaved, trouble } = store.get();
      store.set({ unsaved: { ...unsaved, ...changes }, trouble: trouble?.from === 'send' || trouble?.from === 'review' ? null : trouble });
      schedule();
    },
    flush,
    sync,
    review: () => settle('review', (card, seen) => client.reviewDraftCard(id, seen, card.revision)),
    send: () => settle('send', (card, seen) => {
      if (seen.service === 'slack' && (card.unconfirmed || !reviewedSlack(card, differing(seen, card.draft)))) return Promise.resolve(card);
      return client.sendDraftCard(id, seen, card.revision);
    }),
    discard: () => settle('discard', () => client.discardDraftCard(id)),
  };
}

const editors = new WeakMap<DraftClient, Map<string, DraftEditor>>();

/** The list drops rows that scroll away, so words that are not saved yet must live outside the row. */
export function sharedEditor(client: DraftClient, id: string): DraftEditor {
  const known = editors.get(client) ?? new Map<string, DraftEditor>();
  editors.set(client, known);
  const editor = known.get(id) ?? createDraftEditor(client, id);
  known.set(id, editor);
  return editor;
}
