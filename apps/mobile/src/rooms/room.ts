import { vaultFormOf } from '../cards/vault-form/form';
import { describeCall, visible } from '../lib/calls';
import type { Call } from '../state/transcript';
import type { Approval, RoomSummary, RoomView } from './schema';

type Chip = { text: 'Working' | 'Needs you'; tone: 'accent' | 'warn' };

export function chipOf({ members, routing }: Pick<RoomSummary, 'members' | 'routing'>): Chip | null {
  if (members.some(({ status, asks }) => asks || status === 'waiting_approval')) return { text: 'Needs you', tone: 'warn' };
  return routing || members.some(({ status }) => status === 'running') ? { text: 'Working', tone: 'accent' } : null;
}

export function workingText({ members, approvals, routing }: Pick<RoomView, 'members' | 'approvals' | 'routing'>): string | null {
  const busy = members.filter(({ status }) => status !== 'idle').map(({ name }) => name);
  if (busy.length === 0) return routing ? 'Choosing who should respond…' : null;
  if (approvals.length > 0 || members.some(({ status }) => status === 'waiting_approval')) return 'Waiting for your approval';
  if (busy.length === 1) return `${busy[0]} is working`;
  const [first, second] = busy;
  return busy.length === 2 ? `${first} and ${second} are working` : `${first}, ${second} and ${busy.length - 2} more are working`;
}

export function withMention(text: string, name: string): string {
  const gap = text === '' || /\s$/.test(text) ? '' : ' ';
  return `${text}${gap}@${name} `;
}

export const previewOf = (text: string, max = 120): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};

/** The same Bot gets the same colour each time. */
export function tintIndex(key: string, count: number): number {
  let sum = 0;
  for (const unit of key) sum = (sum * 31 + (unit.codePointAt(0) ?? 0)) % 9973;
  return sum % count;
}

export const initialOf = (name: string): string => Array.from(name.trim())[0]?.toUpperCase() ?? '?';

/** An approval in the shape that the approval card of the chat draws. */
export function callOf({ sessionId, callId, tool, input, reason }: Approval): Call {
  const form = vaultFormOf(tool, input);
  return {
    kind: 'call',
    id: callId,
    tool,
    ...describeCall(tool, input),
    vaultRequest: form ? { sessionId, form } : null,
    input: visible(JSON.stringify(input, null, 2) ?? ''),
    reason,
    output: '',
    state: 'needs_approval',
    approval: 'waiting',
    at: 0,
    startedAt: null,
    endedAt: null,
  };
}
