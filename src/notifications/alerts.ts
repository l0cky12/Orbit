import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AgentEvent } from '../events.js';

export const Alert = z.strictObject({
  /** An older file can still hold a `routine` alert, which said that a routine started. */
  kind: z.enum(['reply', 'routine', 'approval', 'summary', 'test']),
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
const FAILED = 'A Bot could not finish';

/** The whole last message of a scheduled run that has nothing for the user. The history of the routine shows it as it is. */
export const NOTHING_TO_REPORT = 'Nothing to report.';
const NOTHING = /^\W*nothing to report\W*$/i;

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
  const started = events.findLast((event) => event.kind === 'turn_started' && event.turnId === turnId);
  if (started?.kind === 'turn_started' && started.from?.kind === 'meeting') return started.text;
  const said = events.findLast((event) => event.kind === 'assistant_message' && event.turnId === turnId);
  return said?.kind === 'assistant_message' ? said.content.flatMap((block) => (block.type === 'text' ? [String(block.text)] : [])).join(' ') : '';
}

/** A run in which a step failed or was refused is never silent, whatever the model says. */
const saysNothing = (events: readonly AgentEvent[], turnId: string): boolean =>
  events[0]?.kind === 'session_created' && events[0].origin.kind === 'cron' && NOTHING.test(lastReply(events, turnId)) &&
  !events.some((event) => event.kind === 'tool_result' && event.turnId === turnId && event.status !== 'ok');

/** `readSession` gives the relevant events of the same session as of `event`. It runs only for an event that matters, because a session can be long. */
export function alertFor(event: AgentEvent, readSession: () => readonly AgentEvent[]): Alert | null {
  const shownIn = ([first]: readonly AgentEvent[]) => (first?.kind === 'session_created' ? chatOf(first) : event.sessionId);
  switch (event.kind) {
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
      if (event.status === 'completed' && saysNothing(events, event.turnId)) return null;
      const about = { kind: 'reply' as const, bot: botOf(events), sessionId: shownIn(events), callId: null };
      if (event.status === 'failed') return { ...about, summary: FAILED, detail: shorten(`Could not finish: ${event.reason}`) };
      return { ...about, summary: 'A Bot replied', detail: shorten(lastReply(events, event.turnId)) || 'Replied' };
    }
    case 'call_result': {
      const { sessionId } = event;
      if (event.status === 'cancelled' || event.offline || (event.status === 'completed' && event.text === '')) return null;
      const [created] = readSession();
      const bot = { id: event.botId ?? sessionId, name: created?.kind === 'session_created' ? created.title : '' };
      const about = { kind: 'reply' as const, bot, sessionId, callId: null };
      if (event.status === 'failed') return { ...about, summary: FAILED, detail: shorten(`Could not finish: ${event.reason}`) };
      return { ...about, summary: 'A Bot finished what you asked for on a call', detail: shorten(event.text) };
    }
    default:
      return null;
  }
}

/** Call ids are unique only in their session, so the id of a card names both. */
export const cardId = (sessionId: string, callId: string) => `${sessionId}.${callId}`;

const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);
export const collapseIdOf = ({ kind, sessionId, callId }: Alert) => digest(kind === 'test' || kind === 'summary' ? `${kind} ` : `${sessionId} ${callId ?? ''}`);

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
    sessionId: kind === 'summary' ? null : sessionId,
    collapseId: collapseIdOf(alert),
  };
}

/** One message for everything that quiet hours held back. It opens the first approval, or else the newest chat. */
export function summaryOf(alerts: readonly Alert[]): Alert {
  const approvals = alerts.filter(({ kind }) => kind === 'approval');
  const failures = alerts.filter(({ kind, summary }) => kind !== 'approval' && summary === FAILED);
  const replies = alerts.filter((alert) => !approvals.includes(alert) && !failures.includes(alert));
  const groups = ([[approvals, 'waiting for approval'], [failures, 'could not finish'], [replies, 'replied']] as const).filter(([group]) => group.length > 0);
  const text = (withNames: boolean) =>
    `During quiet hours: ${groups.map(([group, what]) => `${group.length} ${what}${withNames ? ` (${[...new Set(group.map(({ bot }) => bot.name))].join(', ')})` : ''}`).join(', ')}.`;
  const { sessionId, callId } = approvals[0] ?? alerts.at(-1) ?? TEST_ALERT;
  return { kind: 'summary', bot: { id: '', name: '' }, sessionId, callId, summary: text(false), detail: shorten(text(true)) };
}

const WORKS = 'Notifications work on this iPhone.';
export const TEST_ALERT: Alert = { kind: 'test', bot: { id: '', name: '' }, sessionId: null, callId: null, summary: WORKS, detail: WORKS };
