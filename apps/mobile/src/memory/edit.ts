import { DaemonError, isUnsupported, problemText, type DaemonClient } from '../api/client';
import type { Memory } from '../api/schema';

export const CATEGORIES = ['user_profile', 'world', 'behavior', 'workstream'] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_NAMES: Record<Category, string> = { user_profile: 'About you', world: 'World', behavior: 'How you work', workstream: 'Ongoing work' };

const isGone = (error: unknown) => error instanceof DaemonError && error.problem === 'rejected' && error.status === 404;
const isFull = (error: unknown) => error instanceof DaemonError && error.message.startsWith('memory is full');

export function saveProblem(error: unknown): string {
  if (isUnsupported(error)) return 'The Skydocked version on your computer cannot change a memory from the app. Update Skydocked to edit memories here.';
  if (isFull(error)) return 'Skydocked’s memory is full. An edit needs room for the old and the new version for a moment. Forget a memory you no longer need, then try again.';
  return problemText(error);
}

export const categoryOf = (memory: Memory): Category | undefined => CATEGORIES.find((category) => category === memory.category);
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

export const categoriesIn = (memories: readonly Memory[]): Category[] => CATEGORIES.filter((category) => memories.some((memory) => categoryOf(memory) === category));

export function shownMemories(memories: readonly Memory[], { query, category }: { query: string; category: Category | null }): Memory[] {
  const wanted = query.trim().toLowerCase();
  return memories
    .filter((memory) => category === null || memory.category === category)
    .filter(({ text, subject }) => `${subject ?? ''} ${text}`.toLowerCase().includes(wanted))
    .reverse();
}

export type Draft = { text: string; subject: string; category: Category | undefined };

export const draftOf = (memory: Memory): Draft => ({ text: memory.text, subject: memory.subject ?? '', category: categoryOf(memory) });

export function canSave(before: Memory, draft: Draft): boolean {
  const was = draftOf(before);
  const isChanged = oneLine(draft.text) !== oneLine(was.text) || oneLine(draft.subject) !== oneLine(was.subject) || draft.category !== was.category;
  return isChanged && oneLine(draft.text) !== '';
}

export type Edited = { kind: 'replaced'; memory: Memory } | { kind: 'same'; memory: Memory; isWordingKept: boolean } | { kind: 'old-kept'; memory: Memory; problem: unknown };

/** Changes a fact in place. A daemon that cannot do that gets the new version first and forgets the old one after it. */
export async function editMemory(client: Pick<DaemonClient, 'addMemory' | 'editMemory' | 'removeMemory'>, before: Memory, draft: Draft): Promise<Edited> {
  const text = oneLine(draft.text);
  const subject = oneLine(draft.subject);
  try {
    const memory = await client.editMemory(before.id, text, { subject: subject || undefined, category: draft.category });
    return memory.id === before.id ? { kind: 'same', memory, isWordingKept: false } : { kind: 'replaced', memory };
  } catch (error) {
    if (!isUnsupported(error)) throw error;
  }
  // The old way makes a private fact one that every Bot reads.
  if (before.scope != null) throw new DaemonError('unsupported', 'Update Skydocked on your computer to edit a fact that belongs to one Bot.');
  return replaceMemory(client, before, draft);
}

/** Saves the new version before it forgets the old one, so a failure at either step leaves at least one copy. Throws only when nothing changed. */
async function replaceMemory(client: Pick<DaemonClient, 'addMemory' | 'removeMemory'>, before: Memory, draft: Draft): Promise<Edited> {
  const text = oneLine(draft.text);
  const subject = oneLine(draft.subject);
  const memory = await client.addMemory(text, { subject: subject || undefined, category: draft.category });
  if (memory.id === before.id) return { kind: 'same', memory, isWordingKept: memory.text !== text || (memory.subject ?? '') !== subject };
  try {
    await client.removeMemory(before.id);
  } catch (problem) {
    if (!isGone(problem)) return { kind: 'old-kept', memory, problem };
  }
  return { kind: 'replaced', memory };
}

/** `saved` is the list from before the edit: a replacement that was already in it means the daemon merged the edit into another memory. */
export function editNotice(edited: Edited, saved: readonly Memory[]): { title: string; text: string } | null {
  switch (edited.kind) {
    case 'replaced':
      return saved.some(({ id }) => id === edited.memory.id) ? { title: 'You already had this memory', text: 'Skydocked kept the one you already had and forgot the old version.' } : null;
    case 'same':
      return edited.isWordingKept ? { title: 'Kept the earlier wording', text: 'Skydocked counts this as the same memory, so the words stay as they were.' } : null;
    case 'old-kept':
      return { title: 'The old version is still there', text: `Skydocked saved the new version but could not forget the old one. ${problemText(edited.problem)} You can forget it from the list.` };
  }
}
