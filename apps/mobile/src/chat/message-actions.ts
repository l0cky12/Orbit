import { plainTextOf } from '../lib/markdown';
import type { Chat, ChatState } from '../state/chat';
import { statusOf, type Entry } from '../state/transcript';

export type MessageAction =
  | { kind: 'copy'; label: 'Copy' | 'Copy as Markdown'; text: string; done: string }
  | { kind: 'send'; label: 'Send again' | 'Ask again'; text: string; isDisabled: boolean };

type Shown = Pick<ChatState, 'phase' | 'outgoing' | 'transcript'>;

export const canSend = ({ phase, outgoing, transcript }: Shown): boolean => statusOf(transcript) === null && outgoing === null && (phase === 'new' || phase === 'ready');

function resendOf(entries: readonly Entry[], at: number) {
  const isReply = entries[at]?.kind === 'assistant';
  if (isReply && entries.slice(at + 1).some(({ kind }) => kind === 'assistant')) return null;
  const message = entries.slice(0, at + 1).filter((entry) => entry.kind === 'user').at(-1);
  return message?.text.trim() ? { label: isReply ? ('Ask again' as const) : ('Send again' as const), text: message.text } : null;
}

export function actionsOf(state: Shown, entryId: string): readonly MessageAction[] {
  const { entries } = state.transcript;
  const at = entries.findIndex(({ id }) => id === entryId);
  const entry = entries[at];
  if (entry?.kind !== 'user' && entry?.kind !== 'assistant') return [];
  const resend = resendOf(entries, at);
  return [
    { kind: 'copy', label: 'Copy', text: plainTextOf(entry.text), done: 'Copied message' },
    { kind: 'copy', label: 'Copy as Markdown', text: entry.text, done: 'Copied as Markdown' },
    ...(resend ? [{ kind: 'send' as const, ...resend, isDisabled: !canSend(state) }] : []),
  ];
}

/** Looks the message up again, because a turn can start or a newer reply can arrive while the menu is open. */
export function sendAgain(chat: { store: { get(): Shown }; send: Chat['send'] }, entryId: string): boolean {
  const action = actionsOf(chat.store.get(), entryId).find(({ kind }) => kind === 'send');
  if (action?.kind !== 'send' || action.isDisabled) return false;
  void chat.send(action.text);
  return true;
}
