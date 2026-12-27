import type { Entry } from '../state/transcript';
import type { DecisionTarget } from './schema';

export type CardFocus =
  | { kind: 'approval' | 'question'; callId: string }
  | { kind: 'draft'; draftId: string };

export function cardParams(decision: DecisionTarget) {
  const { sessionId, callId } = decision.source;
  return { id: sessionId, decision: decision.kind, callId, ...(decision.kind === 'draft' && { draftId: decision.source.draftId }) };
}

export function cardFocus({ decision, callId, draftId }: { decision?: string; callId?: string; draftId?: string }): CardFocus | undefined {
  if (decision === 'draft' && draftId) return { kind: decision, draftId };
  if ((decision === 'approval' || decision === 'question') && callId) return { kind: decision, callId };
}

export function sourceEntry(entries: readonly Entry[], kind: 'approval' | 'question', callId: string): Entry | undefined {
  return entries.find((entry) => kind === 'question'
    ? entry.kind === 'question' && entry.card.callId === callId
    : entry.kind === 'call' && entry.id === callId && entry.approval !== null);
}
