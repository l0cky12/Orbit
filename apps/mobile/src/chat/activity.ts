import type { Approval, Call, CallState } from '../state/transcript';

export const STATES = {
  queued: ['Waiting', 'quiet'],
  needs_approval: ['Needs you', 'warn'],
  running: ['Running', 'accent'],
  ok: ['Done', 'good'],
  error: ['Failed', 'danger'],
  denied: ['Denied', 'quiet'],
  interrupted: ['Interrupted', 'warn'],
  cancelled: ['Stopped', 'quiet'],
  blocked: ['Blocked', 'danger'],
} as const satisfies Record<CallState, readonly [string, string]>;

export const APPROVALS = { allowed: 'Allowed', denied: 'Denied', stopped: 'Stopped', waiting: 'Waiting' } as const satisfies Record<Approval, string>;

export type Shown = { readonly kind: 'all' | 'tool' } | { readonly kind: 'approval'; readonly outcome: Approval | null };
export type Filters = { readonly shown: Shown; readonly query: string };

export const NO_FILTERS: Filters = { shown: { kind: 'all' }, query: '' };
export const isFiltering = ({ shown, query }: Filters): boolean => shown.kind !== 'all' || query.trim() !== '';

/** A call that you allowed is both an approval and a tool call. One that you denied or did not answer never ran, so it is only an approval. */
function isShown({ approval }: Call, shown: Shown): boolean {
  switch (shown.kind) {
    case 'all':
      return true;
    case 'tool':
      return approval === null || approval === 'allowed';
    case 'approval':
      return approval !== null && (shown.outcome === null || approval === shown.outcome);
  }
}

const textOf = ({ title, tool, state, approval }: Call) => [title, tool, STATES[state][0], approval ? APPROVALS[approval] : ''].join('\n').toLowerCase();

export function matching(calls: readonly Call[], { shown, query }: Filters): Call[] {
  const words = query.toLowerCase().split(/\s+/);
  return calls.filter((call) => isShown(call, shown) && words.every((word) => textOf(call).includes(word)));
}
