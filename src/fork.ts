import { randomUUID } from 'node:crypto';
import type { AgentEvent, EventBody, EventLog } from './events.js';
import { isToolUse } from './provider.js';
import { fold } from './session.js';

/* A call that needed approval is shown twice: when it was asked for, and when it started. */
export type ForkPoint = { seq: number } | { callId: string; started: boolean };
export type ForkResult = { sessionId: string } | 'unknown_session' | 'unknown_message' | 'busy' | 'started_by_event';

const NOT_STARTED = 'This conversation was forked before the call ran, so its result is not known here.';

const isAt = (event: AgentEvent, point: ForkPoint): boolean =>
  'seq' in point
    ? event.seq === point.seq && (event.kind === 'turn_started' || event.kind === 'assistant_message')
    : event.kind === (point.started ? 'tool_started' : 'tool_call') && event.callId === point.callId;

function historyUpTo(events: AgentEvent[], point: ForkPoint): AgentEvent[] | null {
  const end = events.findIndex((event) => isAt(event, point));
  if (end < 0) return null;
  const kept = events.slice(0, end + 1);
  const calls = new Set(kept.flatMap((event) => (event.kind === 'tool_call' ? [event.callId] : [])));
  const outcomes = events.slice(end + 1).filter((event) => 'callId' in event && calls.has(event.callId));
  const startedLater = new Set(outcomes.flatMap((event) => (event.kind === 'tool_started' && needsApproval(kept, event.callId) ? [event.callId] : [])));
  return [
    ...kept.map((event) => withoutUnkeptCalls(event, calls)),
    ...outcomes
      .filter((event) => event.kind !== 'tool_started')
      .map((event) => (event.kind === 'tool_result' && startedLater.has(event.callId) ? { ...event, status: 'cancelled' as const, output: NOT_STARTED } : event)),
  ];
}

const needsApproval = (events: AgentEvent[], callId: string) =>
  events.some((event) => event.kind === 'tool_call' && event.callId === callId && event.access === 'needs_approval');

/* Providers refuse a history that has a tool call without a result. Signed thinking is only valid beside the exact calls it was made with. */
function withoutUnkeptCalls(event: AgentEvent, calls: Set<string>): AgentEvent {
  if (event.kind !== 'assistant_message' || event.content.every((block) => !isToolUse(block) || calls.has(block.id))) return event;
  const content = event.content.filter((block) => block.type === 'text' || (isToolUse(block) && calls.has(block.id)));
  return { ...event, content, stopReason: content.some(isToolUse) ? 'tool_use' : 'end_turn' };
}

function toBody({ seq, sessionId, at, ...body }: AgentEvent): EventBody {
  return body;
}

/* A session takes messages from one Bot only. A fork is a new Bot, which gives its own persona with its first message. */
function withoutPersona({ persona, ...turn }: Extract<EventBody, { kind: 'turn_started' }>): EventBody {
  return turn;
}

export function forkSession(log: EventLog, source: string, point: ForkPoint, title: string): ForkResult {
  return log.transaction((): ForkResult => {
    const prefix = 'seq' in point ? log.readForkPrefix(source, point.seq) : null;
    const events = prefix?.events ?? log.read(source);
    const view = prefix?.view ?? events;
    if (view.length === 0) return 'unknown_session';
    const { turn, selection, origin } = fold(view);
    if (origin.kind === 'trigger') return 'started_by_event';
    if (turn) return 'busy';
    const history = historyUpTo(events, point);
    if (!history) return 'unknown_message';

    const sessionId = randomUUID();
    const copied: number[] = [];
    let waiting: EventBody[] = [];
    const flush = () => {
      log.append(sessionId, waiting);
      copied.push(...log.read(sessionId, copied.at(-1)).map(({ seq }) => seq));
      waiting = [];
    };
    let turnId = '';
    for (const event of history) {
      const body = toBody(event);
      if (body.kind === 'session_created') {
        waiting.push({ kind: 'session_created', title, origin: { kind: 'chat' }, selection: selection ?? undefined });
      } else if (body.kind === 'segment_started' && body.summary) {
        const { text, through } = body.summary;
        flush();
        const summarized = history.filter(({ seq }) => seq <= through).length;
        waiting.push({ ...body, summary: { text, through: copied[summarized - 1] ?? 0 } });
      } else if (body.kind === 'turn_started') {
        turnId = body.turnId;
        waiting.push(withoutPersona(body));
      } else {
        waiting.push(body);
      }
    }
    waiting.push({ kind: 'turn_ended', turnId, status: 'completed', reason: '' });
    flush();
    return { sessionId };
  });
}
