import { problemText, type DaemonClient } from '../api/client';
import type { Drafts } from '../state/connection';
import { createStore, type Store } from '../state/store';
import { withMention } from './room';

export type RoomDraft = { text: string; id: string | null; isSending: boolean; problem: string | null };
export type RoomSend = { store: Store<RoomDraft>; type(text: string): void; mention(name: string): void; send(): Promise<boolean> };

const randomId = () => `phone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/**
 * The message id stays with the text, so a retry of a message that did arrive is dropped by Skydocked. Changing the text starts a new
 * message. A failed send keeps the text.
 */
type Kept = Pick<Drafts, 'store' | 'keep'>;

export function createRoomSend({ client, roomId, newId = randomId, drafts }: { client: Pick<DaemonClient, 'postToRoom'>; roomId: string; newId?: () => string; drafts?: Kept }): RoomSend {
  const key = `room:${roomId}`;
  const kept = drafts?.store.get().byChat[key];
  const store = createStore<RoomDraft>({ text: kept?.text ?? '', id: kept?.id ?? null, isSending: false, problem: null });
  /** What is typed, and the id of the message when it has one, stays on the phone, so that a restart brings both back. */
  const remember = ({ text, id }: RoomDraft) => drafts?.keep(key, text.trim() ? { text, ...(id && { id }) } : null);
  const type = (text: string) => {
    store.set(({ text: before, id }) => ({ text, id: text === before ? id : null }));
    remember(store.get());
  };
  return {
    store,
    type,
    mention: (name) => type(withMention(store.get().text, name)),
    async send() {
      const { text: typed, id: earlier, isSending } = store.get();
      const text = typed.trim();
      if (isSending || text === '') return false;
      const id = earlier ?? newId();
      store.set({ id, isSending: true, problem: null });
      remember(store.get());
      try {
        await client.postToRoom(roomId, text, id);
        store.set((current) => current.id === id ? { text: '', id: null, isSending: false } : { isSending: false });
        if (drafts?.store.get().byChat[key]?.id === id) drafts.keep(key, null);
        return true;
      } catch (error) {
        store.set({ isSending: false, problem: problemText(error) });
        return false;
      }
    },
  };
}
