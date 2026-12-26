import type { AgentEvent, Selection } from '../api/schema';
import { describePageTool } from '../pages/calls';
import { placeQuestionCard, type QuestionEntry } from '../question-card/card';
import { describeCall, visible, type CallKind } from '../lib/calls';
import { vaultRequestIn, type VaultRequest } from '../cards/vault-form/form';
import { entryFor } from '../rooms/source';

export type CallState = 'queued' | 'needs_approval' | 'running' | 'ok' | 'error' | 'denied' | 'interrupted' | 'cancelled' | 'blocked';
export type Approval = 'waiting' | 'allowed' | 'denied' | 'stopped';
export type Call = {
  kind: 'call';
  id: string;
  tool: string;
  title: string;
  icon: CallKind;
  input: string;
  vaultRequest: VaultRequest | null;
  reason: string;
  output: string;
  state: CallState;
  /** Null for a call that never needed an answer. It outlives `state`, which moves on when an allowed call runs. */
  approval: Approval | null;
  at: number;
  startedAt: number | null;
  endedAt: number | null;
};
export type Entry =
  | { kind: 'user'; id: string; turnId: string; text: string; at: number }
  | { kind: 'assistant'; id: string; text: string; model: string; at: number }
  | { kind: 'note'; id: string; text: string; tone: 'quiet' | 'bad' }
  | { kind: 'teammate'; id: string; name: string; text: string; at: number }
  | Call
  | QuestionEntry;

export type Transcript = { entries: readonly Entry[]; turnId: string | null; title: string; lastSeq: number; selection: Selection | null };

function callTitle(tool: string, input: unknown): Pick<Call, 'title' | 'icon'> {
  const { title, icon } = describePageTool(tool, input) ?? describeCall(tool, input);
  return { title, icon };
}

export const emptyTranscript: Transcript = { entries: [], turnId: null, title: '', lastSeq: 0, selection: null };

export function addEvents(before: Transcript, events: readonly AgentEvent[]): Transcript {
  const fresh = events.filter(({ seq }) => seq > before.lastSeq);
  if (fresh.length === 0) return before;
  const entries = [...before.entries];
  let { turnId, title, lastSeq, selection } = before;

  const edit = (callId: string, change: (call: Call) => Partial<Call>) => {
    for (let index = entries.length - 1; index >= 0; index--) {
      const call = entries[index];
      if (call?.kind !== 'call' || call.id !== callId) continue;
      entries[index] = { ...call, ...change(call) };
      return;
    }
  };

  for (const event of fresh) {
    const at = Date.parse(event.at);
    lastSeq = event.seq;
    switch (event.kind) {
      case 'session_created':
        title = event.title;
        break;
      case 'turn_started':
        entries.push(event.from ? entryFor(event.from, `e${event.seq}`, event.text, at) : { kind: 'user', id: `e${event.seq}`, turnId: event.turnId, text: event.text, at });
        turnId = event.turnId;
        selection = event.selection ?? null;
        break;
      case 'assistant_message': {
        const text = event.content.flatMap((block) => (block.type === 'text' && block.text?.trim() ? [block.text] : [])).join('\n\n');
        if (text) entries.push({ kind: 'assistant', id: `e${event.seq}`, text, model: event.model, at });
        break;
      }
      case 'tool_call': {
        const vaultRequest = vaultRequestIn(event);
        entries.push({
          kind: 'call',
          id: event.callId,
          tool: event.tool,
          ...callTitle(event.tool, event.input),
          ...(vaultRequest && { title: vaultRequest.form.title }),
          vaultRequest,
          input: visible(JSON.stringify(event.input, null, 2) ?? ''),
          reason: '',
          output: '',
          state: event.access === 'needs_approval' ? 'needs_approval' : event.access === 'rejected' ? 'blocked' : 'queued',
          approval: event.access === 'needs_approval' ? 'waiting' : null,
          at,
          startedAt: null,
          endedAt: null,
        });
        break;
      }
      case 'waiting_approval':
        edit(event.callId, () => ({ reason: event.reason }));
        break;
      case 'approval_decided':
        edit(event.callId, () => (event.decision === 'approve' ? { state: 'queued', approval: 'allowed' } : { state: 'denied', approval: 'denied' }));
        break;
      case 'tool_started':
        edit(event.callId, () => ({ state: 'running', startedAt: at }));
        break;
      case 'tool_result':
        edit(event.callId, ({ state, approval }) => ({
          state: state === 'blocked' ? 'blocked' : event.status,
          approval: approval === 'waiting' ? 'stopped' : approval,
          output: visible(event.output.trim()),
          endedAt: at,
        }));
        break;
      case 'turn_ended':
        turnId = null;
        if (event.status === 'cancelled') entries.push({ kind: 'note', id: `e${event.seq}`, text: 'Stopped', tone: 'quiet' });
        if (event.status === 'failed') entries.push({ kind: 'note', id: `e${event.seq}`, text: `This turn failed: ${event.reason}`, tone: 'bad' });
        break;
      case 'other':
        break;
      default:
        event satisfies never;
    }
    placeQuestionCard(entries, event);
  }
  return { entries, turnId, title, lastSeq, selection };
}

export const callsOf = ({ entries }: Transcript): readonly Call[] => entries.filter((entry): entry is Call => entry.kind === 'call');

export function statusOf(transcript: Transcript): string | null {
  if (transcript.turnId === null) return null;
  const calls = callsOf(transcript);
  if (calls.some(({ state }) => state === 'needs_approval')) return 'Waiting for your approval';
  return calls.filter(({ state }) => state === 'running').at(-1)?.title ?? 'Thinking';
}
