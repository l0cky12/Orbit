import { problemText, type DaemonClient } from '../api/client';
import { createStore, type Store } from '../state/store';
import { withMention } from './room';

export type RoomDraft = { text: string; id: string | null; isSending: boolean; problem: string | null };
export type RoomSend = { store: Store<RoomDraft>; type(text: string): void; mention(name: string): void; send(): Promise<boolean> };

const randomId = () => `phone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/**
 * The message id stays with the text, so a retry of a message that did arrive is dropped by Orbit. Changing the text starts a new
 * message. A failed send keeps the text.
 */
export function createRoomSend({ client, roomId, newId = randomId }: { client: Pick<DaemonClient, 'postToRoom'>; roomId: string; newId?: () => string }): RoomSend {
  const store = createStore<RoomDraft>({ text: '', id: null, isSending: false, problem: null });
  const type = (text: string) => store.set(({ text: before, id }) => ({ text, id: text === before ? id : null }));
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
      try {
        await client.postToRoom(roomId, text, id);
        store.set(({ text: now }) => (now === typed ? { text: '', id: null, isSending: false } : { id: null, isSending: false }));
        return true;
      } catch (error) {
        store.set({ isSending: false, problem: problemText(error) });
        return false;
      }
    },
  };
}
