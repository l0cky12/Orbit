import type { DaemonClient } from '../api/client';
import type { Selection } from '../api/schema';
import type { Drafts } from './connection';

export async function enqueueDraftFollowUp(
  client: Pick<DaemonClient, 'followUps' | 'enqueueFollowUp'>,
  drafts: Pick<Drafts, 'store' | 'keep' | 'flush'>,
  id: string,
  selection: Selection | null,
  createId: () => string,
) {
  const draft = drafts.store.get().byChat[id];
  if (!draft?.text.trim() || draft.replaces) return client.followUps(id);
  const followUpId = draft.followUpId ?? createId();
  drafts.keep(id, { ...draft, followUpId });
  await drafts.flush();
  const saved = drafts.store.get();
  if (saved.saving !== 'saved' || saved.byChat[id]?.followUpId !== followUpId) {
    throw new Error('The follow-up changed or its ID could not be saved. Tap Send next to try again.');
  }
  const updated = await client.enqueueFollowUp(id, { id: followUpId, text: draft.text.trim(), selection: selection ?? undefined });
  if (drafts.store.get().byChat[id]?.followUpId === followUpId) drafts.keep(id, null);
  return updated;
}
