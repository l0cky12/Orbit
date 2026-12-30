import { plainTextOf } from '../lib/markdown';
import type { ChatState } from '../state/chat';
import { statusOf, type Entry } from '../state/transcript';

type Resend = { label: 'Send again' | 'Ask again'; text: string };

export type MessageAction =
  | { kind: 'stop'; label: 'Stop request'; turnId: string }
  | { kind: 'copy'; label: 'Copy' | 'Copy as Markdown'; text: string; done: string }
  | ({ kind: 'send'; isDisabled: boolean } & Resend);

type Shown = Pick<ChatState, 'phase' | 'outgoing' | 'transcript'>;

export const canSend = ({ phase, outgoing, transcript }: Shown): boolean => statusOf(transcript) === null && outgoing === null && (phase === 'new' || phase === 'ready');

function resendOf(entries: readonly Entry[], at: number): Resend | null {
  const entry = entries[at];
  if (entry?.kind === 'user') return entry.text.trim() ? { label: 'Send again', text: entry.text } : null;
  if (entry?.kind !== 'assistant' || entries.slice(at + 1).some(({ kind }) => kind === 'assistant')) return null;
  if (!entry.turnId) return null;
  const questions = entries.filter((other) => other.kind === 'user' && other.turnId === entry.turnId);
  const question = questions[0];
  if (questions.length !== 1 || question?.kind !== 'user' || entries.indexOf(question) >= at) return null;
  return question.text.trim() ? { label: 'Ask again', text: question.text } : null;
}

export function replyQuoteOf(entry: Entry | undefined): string | null {
  if (!entry || !/^e[0-9]+$/.test(entry.id)) return null;
  return entry.kind === 'assistant' || (entry.kind === 'user' && entry.replyable !== false) ? entry.text : null;
}

const REPLY_QUOTE = /^> .+\n\n(?=[\s\S])/;

export function actionsOf(state: Shown, entryId: string): readonly MessageAction[] {
  const { entries } = state.transcript;
  const at = entries.findIndex(({ id }) => id === entryId);
  const entry = entries[at];
  if (entry?.kind !== 'user' && entry?.kind !== 'assistant') return [];
  const words = entry.kind === 'user' ? entry.text.replace(REPLY_QUOTE, '') : entry.text;
  const resend = resendOf(entries, at);
  const active = entry.kind === 'user' && state.transcript.active?.some(item => item.turnId === entry.turnId);
  return [
    { kind: 'copy', label: 'Copy', text: plainTextOf(words), done: 'Copied message' },
    { kind: 'copy', label: 'Copy as Markdown', text: entry.text, done: 'Copied as Markdown' },
    ...(resend ? [{ kind: 'send' as const, ...resend, isDisabled: !canSend(state) }] : []),
    ...(active ? [{ kind: 'stop' as const, label: 'Stop request' as const, turnId: entry.turnId }] : []),
  ];
}

export function resendTextOf(state: Shown, entryId: string): string | null {
  const action = actionsOf(state, entryId).find(({ kind }) => kind === 'send');
  return action?.kind === 'send' && !action.isDisabled ? action.text : null;
}
