import { editorCache, editorFor } from '../../../../../app/src/lib/draft-send/editor';
import { DaemonError, problemText, type DaemonClient } from '../../api/client';
import { createStore } from '../../state/store';
export { conflictWarning, draftOnScreen, reviewedSlack, type DraftEditor, type Shown } from '../../../../../app/src/lib/draft-send/editor';
export type { DraftCard } from '../../../../../app/src/lib/draft-send/types';

type DraftClient = Pick<DaemonClient, 'draftCard' | 'saveDraftCard' | 'reviewDraftCard' | 'sendDraftCard' | 'discardDraftCard'>;
const options = {
  delay: 400,
  createStore,
  problem: problemText,
  outdated: (error: unknown) => error instanceof DaemonError && error.status === 409,
};

export const createDraftEditor = (client: DraftClient, id: string) => editorFor(client, id, options);
const editors = new WeakMap<DraftClient, ReturnType<typeof editorCache>>();

export function sharedEditor(client: DraftClient, id: string) {
  const cache = editors.get(client) ?? editorCache(client, () => options);
  editors.set(client, cache);
  return cache.get(id);
}
