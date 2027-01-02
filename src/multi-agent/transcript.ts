import { redactSecrets } from '../diagnostics.js';
import type { AgentEvent, EventLog } from '../events.js';
import { textOf } from './turns.js';

const MARKER = /\[redacted[^\]]*\]/g;
const MASKED = /[\w-]+[*•]{3,}[\w-]*|[*•]{4,}[\w-]+|\b(?:sk|pk|rk|xai|gh[a-z]|github_pat|glpat|xox[a-z]|xapp|npm|hf|AIza|AKIA|ASIA|GOCSPX|ya29|eyJ)[\w.-]*?(?:\.{3}|…)[\w-]*/g;
const REMOVED = '[removed]';
const ENTRY_CHARS = 1_500;

/** Masked values go first, because the rules for whole keys would take their start and leave the end. */
const withoutCredentials = (text: string): string => redactSecrets(text.replace(MASKED, REMOVED)).replace(MARKER, REMOVED);

const clip = (text: string) => (text.length > ENTRY_CHARS ? `${text.slice(0, ENTRY_CHARS)} [cut]` : text);

function speakerOf(event: Extract<AgentEvent, { kind: 'turn_started' }>): string {
  if (event.from?.kind === 'teammate') return `teammate ${event.from.name}`;
  if (event.from?.kind === 'meeting') return 'Skydocked, about a call';
  return event.from?.kind === 'subagent' ? 'background worker' : 'user';
}

/** What a teammate may read: the words of both sides, and only the name and the outcome of a tool call, because arguments and output can hold anything. */
export function transcriptLines(log: EventLog, sessionId: string, botName: string, limit: number): string[] {
  // A plain turn has three events for two entries. Leave room for an unfinished turn.
  const window = Math.ceil(1.5 * limit) + 2;
  const events = log.readNewest(sessionId, window);
  const { lines, missingCall } = format(events, botName, limit);
  // Hidden events can leave the window short, or a result can outlive its call.
  if (events.length === window && (missingCall || lines.length < limit)) return format(log.readChat(sessionId), botName, limit).lines;
  return lines;
}

function format(events: AgentEvent[], botName: string, limit: number) {
  const name = withoutCredentials(botName);
  const tools = new Map(events.flatMap((event) => (event.kind === 'tool_call' ? [[event.callId, event.tool] as const] : [])));
  let missingCall = false;
  const lines = events.flatMap((event) => {
    const line = (who: string, text: string) => [JSON.stringify({ at: event.at, who: withoutCredentials(who), text: clip(withoutCredentials(text)) })];
    if (event.kind === 'turn_started') return line(speakerOf(event), event.text);
    if (event.kind === 'tool_result') {
      if (!tools.has(event.callId)) missingCall = true;
      return line(name, `used ${tools.get(event.callId) ?? 'a tool'}: ${event.status}`);
    }
    const said = textOf(event);
    return said ? line(name, said) : [];
  });
  return { lines: lines.slice(-limit), missingCall };
}
