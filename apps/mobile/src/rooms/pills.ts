import type { IconName } from '../ui/Icon';
import type { Subagent } from './schema';

const RECENT_MS = 5 * 60_000;

/** The workers that are running or wait for an answer, and those that ended in the last five minutes. */
export function pillsOf(workers: readonly Subagent[], now: number): Subagent[] {
  const shown = workers.filter(({ status, finishedAt, cards }) => status === 'running' || cards.length > 0 || (finishedAt !== null && now - Date.parse(finishedAt) <= RECENT_MS));
  return [...shown.filter(({ status }) => status === 'running'), ...shown.filter(({ status }) => status !== 'running')];
}

export type PillLook = { text: string; icon: IconName | null; tone: 'accent' | 'warn' | 'good' | 'danger' | 'quiet' };

/** An ended worker has an icon and a word, so its state does not depend on colour. */
export function lookOf({ status, approvals, cards }: Pick<Subagent, 'status' | 'approvals' | 'cards'>): PillLook {
  if (cards.length > 0) return { text: 'Needs you', icon: 'hand.raised', tone: 'warn' };
  switch (status) {
    case 'running':
      return approvals.length > 0 ? { text: 'Needs you', icon: 'hand.raised', tone: 'warn' } : { text: 'Working', icon: null, tone: 'accent' };
    case 'completed':
      return { text: 'Done', icon: 'checkmark.circle', tone: 'good' };
    case 'failed':
      return { text: 'Failed', icon: 'exclamationmark.triangle', tone: 'danger' };
    case 'stopped':
      return { text: 'Stopped', icon: 'stop.circle', tone: 'quiet' };
    default:
      return status satisfies never;
  }
}
