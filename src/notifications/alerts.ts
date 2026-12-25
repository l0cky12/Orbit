import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AgentEvent } from '../events.js';

export type Bot = { id: string; name: string };
type Kind = 'reply' | 'routine' | 'approval';
type Alert = { kind: Kind; bot: Bot; sessionId: string; callId: string | null; at: string; summary: string; detail: string };

export const Message = z.strictObject({
  kind: z.enum(['reply', 'routine', 'approval', 'test']),
  title: z.string(),
  body: z.string(),
  link: z.string(),
  sessionId: z.string().nullable(),
  callId: z.string().nullable(),
  /** A later message with the same id takes the place of the earlier one on the iPhone. */
  collapseId: z.string(),
});
export type Message = z.infer<typeof Message>;

const MAX_BODY_CHARS = 240;

function shorten(text: string): string {
  const chars = [...text.replace(/\s+/g, ' ').trim()];
  return chars.length > MAX_BODY_CHARS ? `${chars.slice(0, MAX_BODY_CHARS - 1).join('')}…` : chars.join('');
}

/** The persona that the desktop app sends, or the routine that woke the session, or the chat itself when it has neither. */
export function botOf(events: readonly AgentEvent[]): Bot {
  let bot = { id: '', name: '' };
  for (const event of events) {
    if (event.kind === 'session_created') {
      const isWake = event.origin.kind === 'cron';
      bot = { id: event.origin.kind === 'cron' ? event.origin.jobId : event.sessionId, name: isWake ? event.title.replace(/^(?:Routine|Scheduled): /, '') : event.title };
    }
    if (event.kind === 'turn_started' && event.persona) bot = { ...bot, id: event.persona.id };
  }
  return bot;
}

function lastReply(events: readonly AgentEvent[], turnId: string): string {
  const said = events.findLast((event) => event.kind === 'assistant_message' && event.turnId === turnId);
  return said?.kind === 'assistant_message' ? said.content.flatMap((block) => (block.type === 'text' ? [String(block.text)] : [])).join(' ') : '';
}

export const canAlert = ({ kind }: AgentEvent) => kind === 'session_created' || kind === 'waiting_approval' || kind === 'turn_ended';

/** `events` are the events of the same session up to and including `event`. */
export function alertFor(event: AgentEvent, events: readonly AgentEvent[]): Alert | null {
  const about = { bot: botOf(events), sessionId: event.sessionId, at: event.at, callId: null };
  switch (event.kind) {
    case 'session_created':
      return event.origin.kind === 'cron' ? { ...about, kind: 'routine', summary: 'A routine started', detail: 'Started' } : null;
    case 'waiting_approval': {
      const call = events.find((other) => other.kind === 'tool_call' && other.callId === event.callId);
      const tool = call?.kind === 'tool_call' ? call.tool : 'A tool';
      return { ...about, kind: 'approval', callId: event.callId, summary: 'A Bot needs your approval', detail: `Needs your approval: ${tool} ${event.reason}` };
    }
    case 'turn_ended':
      if (event.status === 'cancelled') return null;
      if (event.status === 'failed') return { ...about, kind: 'reply', summary: 'A Bot could not finish', detail: `Could not finish: ${event.reason}` };
      return { ...about, kind: 'reply', summary: 'A Bot replied', detail: lastReply(events, event.turnId) || 'Replied' };
    default:
      return null;
  }
}

/** Without a preview the message names no chat and no tool, because it can pass through a push server and show on a locked screen. */
export function messageOf({ kind, bot, sessionId, callId, summary, detail }: Alert, showPreview: boolean): Message {
  return {
    kind,
    title: (showPreview && shorten(bot.name)) || 'Orbit',
    body: showPreview ? shorten(detail) : summary,
    link: callId === null ? `orbit://chat/${encodeURIComponent(sessionId)}` : `orbit://card/${encodeURIComponent(callId)}`,
    sessionId,
    callId,
    collapseId: createHash('sha256').update(callId ?? sessionId).digest('hex').slice(0, 32),
  };
}

export const TEST_MESSAGE: Message = {
  kind: 'test',
  title: 'Orbit',
  body: 'Notifications work on this iPhone.',
  link: 'orbit://chat/new',
  sessionId: null,
  callId: null,
  collapseId: 'orbit-test',
};
