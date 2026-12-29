import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AgentEvent } from '../events.js';

export const Alert = z.strictObject({
  kind: z.enum(['reply', 'routine', 'approval', 'test']),
  bot: z.strictObject({ id: z.string(), name: z.string() }),
  sessionId: z.string().nullable(),
  callId: z.string().nullable(),
  summary: z.string(),
  detail: z.string(),
});
export type Alert = z.infer<typeof Alert>;
type Bot = Alert['bot'];

export type Message = Pick<Alert, 'kind' | 'sessionId'> & {
  title: string;
  body: string;
  link: string;
  /** A later message with the same id takes the place of the earlier one on the iPhone. */
  collapseId: string;
};

const MAX_BODY_CHARS = 240;

function shorten(text: string): string {
  const chars = [...text.replace(/\s+/g, ' ').trim()];
  return chars.length > MAX_BODY_CHARS ? `${chars.slice(0, MAX_BODY_CHARS - 1).join('')}…` : chars.join('');
}

export const withoutPrefix = (title: string) => title.replace(/^(?:Routine|Scheduled): /, '');

/** The chat that shows a session. A request or a voice call belongs to the chat it was made in. */
const chatOf = ({ origin, sessionId }: Extract<AgentEvent, { kind: 'session_created' }>) => (origin.kind === 'task' || origin.kind === 'call' ? origin.parentSessionId : sessionId);

/** The persona that the desktop app sends, or the routine that woke the session, or the chat itself when it has neither. `BOTS` in notifications.ts must agree. */
function botOf(events: readonly AgentEvent[]): Bot {
  let bot = { id: '', name: '' };
  for (const event of events) {
    if (event.kind === 'session_created') bot = 'jobId' in event.origin ? { id: event.origin.jobId, name: withoutPrefix(event.title) } : { id: chatOf(event), name: event.title };
    if (event.kind === 'turn_started' && event.persona) bot = { ...bot, id: event.persona.id };
  }
  return bot;
}

/** A room and a background worker have no chat of their own on the phone, and a worker reports to its Bot, whose reply is announced. The replies of a call were spoken, and `call_result` is what nobody heard. */
const hasNoChat = (events: readonly AgentEvent[]) => events.some((event) => event.kind === 'session_created' && (event.origin.kind === 'room' || event.origin.kind === 'subagent' || event.origin.kind === 'call'));

export function lastReply(events: readonly AgentEvent[], turnId: string): string {
  const said = events.findLast((event) => event.kind === 'assistant_message' && event.turnId === turnId);
  return said?.kind === 'assistant_message' ? said.content.flatMap((block) => (block.type === 'text' ? [String(block.text)] : [])).join(' ') : '';
}

/** `readSession` gives the relevant events of the same session as of `event`. It runs only for an event that matters, because a session can be long. */
export function alertFor(event: AgentEvent, readSession: () => readonly AgentEvent[]): Alert | null {
  const shownIn = ([first]: readonly AgentEvent[]) => (first?.kind === 'session_created' ? chatOf(first) : event.sessionId);
  const { sessionId } = event;
  switch (event.kind) {
    case 'session_created':
      return 'jobId' in event.origin ? { kind: 'routine', bot: botOf([event]), sessionId, callId: null, summary: 'A routine started', detail: 'Started' } : null;
    case 'waiting_approval': {
      const events = readSession();
      const call = events.find((other) => other.kind === 'tool_call' && other.callId === event.callId);
      const tool = call?.kind === 'tool_call' ? call.tool : 'A tool';
      return { kind: 'approval', bot: botOf(events), sessionId: shownIn(events), callId: event.callId, summary: 'A Bot needs your approval', detail: shorten(`Needs your approval: ${tool} ${event.reason}`) };
    }
    case 'turn_ended': {
      if (event.status === 'cancelled') return null;
      const events = readSession();
      if (events.some((other) => other.kind === 'turn_started' && other.turnId === event.turnId && other.voiceCall === 'offline')) return null;
      if (hasNoChat(events)) return null;
      const about = { kind: 'reply' as const, bot: botOf(events), sessionId: shownIn(events), callId: null };
      if (event.status === 'failed') return { ...about, summary: 'A Bot could not finish', detail: shorten(`Could not finish: ${event.reason}`) };
      return { ...about, summary: 'A Bot replied', detail: shorten(lastReply(events, event.turnId)) || 'Replied' };
    }
    case 'call_result': {
      if (event.status === 'cancelled' || event.offline || (event.status === 'completed' && event.text === '')) return null;
      const [created] = readSession();
      const bot = { id: event.botId ?? sessionId, name: created?.kind === 'session_created' ? created.title : '' };
      const about = { kind: 'reply' as const, bot, sessionId, callId: null };
      if (event.status === 'failed') return { ...about, summary: 'A Bot could not finish', detail: shorten(`Could not finish: ${event.reason}`) };
      return { ...about, summary: 'A Bot finished what you asked for on a call', detail: shorten(event.text) };
    }
    default:
      return null;
  }
}

/** Call ids are unique only in their session, so the id of a card names both. */
export const cardId = (sessionId: string, callId: string) => `${sessionId}.${callId}`;

const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);
export const collapseIdOf = ({ kind, sessionId, callId }: Alert) => digest(`${kind === 'test' ? kind : sessionId} ${callId ?? ''}`);

function linkOf({ sessionId, callId }: Alert): string {
  if (sessionId === null) return 'orbit://chat/new';
  return callId === null ? `orbit://chat/${encodeURIComponent(sessionId)}` : `orbit://card/${encodeURIComponent(cardId(sessionId, callId))}`;
}

/** Without a preview the message names no chat and no tool, because it can pass through a push server and show on a locked screen. */
export function messageOf(alert: Alert, showPreview: boolean): Message {
  const { kind, bot, sessionId, summary, detail } = alert;
  return {
    kind,
    title: (showPreview && shorten(bot.name)) || 'Skydocked',
    body: showPreview ? detail : summary,
    link: linkOf(alert),
    sessionId,
    collapseId: collapseIdOf(alert),
  };
}

const WORKS = 'Notifications work on this iPhone.';
export const TEST_ALERT: Alert = { kind: 'test', bot: { id: '', name: '' }, sessionId: null, callId: null, summary: WORKS, detail: WORKS };
