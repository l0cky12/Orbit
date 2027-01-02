import { chatStatus, phraseFor, type ChatActivity } from '../../../../app/src/lib/chat-status';
import { isNote, type HeldNote } from '../../../../app/src/lib/chat-status/notes';
import type { AgentEvent, Selection } from '../api/schema';
import { draftCardOf } from '../cards/draft-send/schema';
import { describePageTool, writtenPage } from '../pages/calls';
import { placeQuestionCard, type QuestionEntry } from '../question-card/card';
import { describeCall, field, visible, type CallKind } from '../lib/calls';
import { vaultRequestIn, type VaultRequest } from '../cards/vault-form/form';
import { entryFor } from '../rooms/source';

const SPOKEN = 'call-';
/** Skydocked keeps the turn id that the phone chose, so it still tells the words of a voice call from typed ones after a restart. */
export const spokenTurn = (id: string): string => SPOKEN + id;
export const isSpoken = (turnId: string | undefined): boolean => turnId?.startsWith(SPOKEN) ?? false;

export type CallState = 'queued' | 'needs_approval' | 'running' | 'ok' | 'error' | 'denied' | 'interrupted' | 'cancelled' | 'blocked';
export type Approval = 'waiting' | 'allowed' | 'denied' | 'stopped';
export type Call = {
  kind: 'call';
  turnId?: string;
  id: string;
  tool: string;
  title: string;
  icon: CallKind;
  input: string;
  teammateReceipt?: string;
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
  | { kind: 'user'; id: string; turnId: string; replyable?: boolean; text: string; at: number }
  | { kind: 'assistant'; id: string; turnId?: string; text: string; model: string; at: number }
  | { kind: 'note'; id: string; turnId?: string; text: string; tone: 'quiet' | 'bad' }
  | { kind: 'teammate'; id: string; name: string; text: string; at: number }
  | Call
  | QuestionEntry;

type Active = ChatActivity & { text: string };
type Outcome = Extract<AgentEvent, { kind: 'turn_ended' }>['status'];
/** `notes` holds progress notes by turn. A note shows only if its turn needs it. */
export type Transcript = { notes?: ReadonlyMap<string, HeldNote<Entry>>; outcomes: ReadonlyMap<string, Outcome>; active?: readonly Active[]; entries: readonly Entry[]; turnId: string | null; title: string; lastSeq: number; selection: Selection | null };

function callTitle(tool: string, input: unknown): Pick<Call, 'title' | 'icon' | 'teammateReceipt'> {
  const { title, icon } = describePageTool(tool, input) ?? describeCall(tool, input);
  if (tool === 'send_to_agent' && typeof input === 'object' && input !== null) {
    const to = field(input, 'to');
    if (to) return { title, icon, teammateReceipt: Reflect.get(input, 'priority') === true ? `Sent a message to ${to}` : `Queued a message for ${to}` };
  }
  return { title, icon };
}

export const limitText = ({ limit, model }: Extract<AgentEvent, { kind: 'limit_reached' }>) =>
  `This ${limit.kind === 'bot' ? 'Bot' : 'routine'} reached its weekly limit. ${model} on your computer goes on.`;

export const emptyTranscript: Transcript = { outcomes: new Map(), entries: [], turnId: null, title: '', lastSeq: 0, selection: null };

export function addEvents(before: Transcript, events: readonly AgentEvent[]): Transcript {
  const fresh = events.filter(({ seq }) => seq > before.lastSeq);
  if (fresh.length === 0) return before;
  const entries = [...before.entries];
  let active = [...(before.active ?? [])];
  let outcomes: Map<string, Outcome> | undefined;
  const finish = (id: string, outcome: Outcome) => (outcomes ??= new Map(before.outcomes)).set(id, outcome);
  let { turnId, title, lastSeq, selection } = before;
  const notes = new Map(before.notes);
  const showNote = (owner: string) => {
    const note = notes.get(owner);
    if (note && notes.delete(owner)) entries.push(note.row);
  };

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
      case 'chat_pending':
      case 'turn_started': {
        if (event.kind === 'chat_pending' && event.notice !== undefined) {
          finish(event.turnId, 'completed');
          entries.push({ kind: 'user', id: `e${event.seq}`, turnId: event.turnId, text: event.text, at, replyable: false },
            { kind: 'assistant', id: `notice${event.seq}`, text: event.notice, model: '', at });
          break;
        }
        const index = active.findIndex(item => item.turnId === event.turnId);
        if (index < 0) {
          active.push({ turnId: event.turnId, text: event.text, queued: event.kind === 'chat_pending', label: phraseFor(event.text) });
          const from = event.kind === 'turn_started' && event.from;
          entries.push(from ? entryFor(from, `e${event.seq}`, event.text, at) : { kind: 'user', id: `e${event.seq}`, turnId: event.turnId, text: event.text, at });
        } else if (event.kind === 'turn_started') {
          active[index] = { ...active[index]!, queued: false };
        }
        turnId = event.turnId;
        if (event.kind === 'turn_started') selection = event.selection ?? null;
        break;
      }
      case 'limit_reached':
        entries.push({ kind: 'note', id: `e${event.seq}`, text: limitText(event), tone: 'quiet' });
        break;
      case 'review_started':
        active = active.map(item => item.turnId === event.turnId ? { ...item, label: 'Checking…' } : item);
        break;
      case 'assistant_message': {
        const text = event.content.flatMap((block) => (block.type === 'text' && block.text?.trim() ? [block.text] : [])).join('\n\n');
        if (!text) {
          const note = notes.get(event.turnId);
          if (note) notes.set(event.turnId, { ...note, isLatest: false });
          break;
        }
        const entry: Entry = { kind: 'assistant', id: `e${event.seq}`, turnId: event.turnId, text, model: event.model, at };
        if (isNote(event.content)) notes.set(event.turnId, { row: entry, isLatest: true });
        else {
          notes.delete(event.turnId);
          entries.push(entry);
        }
        break;
      }
      case 'tool_call': {
        active = active.map(item => item.turnId === event.turnId && item.label === 'Checking…' ? { ...item, label: 'Working' } : item);
        const vaultRequest = vaultRequestIn(event);
        if (event.access === 'needs_approval' && event.policyReason === undefined && notes.get(event.turnId)?.isLatest) showNote(event.turnId);
        entries.push({
          kind: 'call',
          turnId: event.turnId,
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
          ...(state === 'blocked' && event.status === 'denied' && {
            reason: event.output.startsWith('Not run: the user set a rule') ? 'Your rule blocks this action.' : 'This action is blocked.',
          }),
          output: visible(event.output.trim()),
          endedAt: at,
        }));
        break;
      case 'call_task':
        // The words of a call stay out of the chat, so there is no message to show.
        if (!active.some(item => item.turnId === event.turnId)) active.push({ turnId: event.turnId, text: '', queued: false, label: 'Working on your call' });
        turnId = event.turnId;
        break;
      case 'chat_cancel':
      case 'call_result':
      case 'turn_ended':
        finish(event.turnId, event.kind === 'chat_cancel' ? 'cancelled' : event.status);
        active = active.filter(item => item.turnId !== event.turnId);
        turnId = active.at(-1)?.turnId ?? null;
        if (event.kind === 'turn_ended') showNote(event.turnId);
        else notes.delete(event.turnId);
        if (event.kind === 'chat_cancel' || event.status === 'cancelled') entries.push({ kind: 'note', id: `e${event.seq}`, turnId: event.turnId, text: 'Stopped', tone: 'quiet' });
        if (event.kind === 'call_result' && event.text) entries.push({ kind: 'assistant', id: `e${event.seq}`, turnId: event.turnId, text: event.text, model: '', at });
        if (event.kind !== 'chat_cancel' && event.status === 'failed') entries.push({ kind: 'note', id: `e${event.seq}`, turnId: event.turnId, text: `This turn failed: ${event.reason}`, tone: 'bad' });
        break;
      case 'other':
        break;
      default:
        event satisfies never;
    }
    placeQuestionCard(entries, event);
  }
  return { entries, outcomes: outcomes ?? before.outcomes, turnId, title, lastSeq, selection, ...(active.length && { active }), ...(notes.size && { notes }) };
}

export const callsOf = ({ entries }: Transcript): readonly Call[] => entries.filter((entry): entry is Call => entry.kind === 'call');

/** Keep all calls in Activity, but only put actionable cards and confirmed messages in the chat list. What is said in a voice call stays out. */
export function chatEntries({ entries }: Transcript): Entry[] {
  return entries.filter((entry) => {
    if ((entry.kind === 'user' || entry.kind === 'assistant' || entry.kind === 'note') && isSpoken(entry.turnId)) return false;
    if (entry.kind !== 'call' || entry.state === 'needs_approval' || entry.vaultRequest) return true;
    if (entry.state === 'blocked' && entry.reason) return true;
    return entry.state === 'ok' && (entry.teammateReceipt || writtenPage(entry) || draftCardOf(entry));
  });
}

export function statusOf(transcript: Transcript): string | null {
  if (transcript.turnId === null) return null;
  const approvals = new Set<string>();
  for (const entry of transcript.entries) {
    if (entry.kind === 'call' && entry.state === 'needs_approval') approvals.add(entry.turnId ?? transcript.turnId);
  }
  return chatStatus(transcript.active ?? [], approvals).label;
}
