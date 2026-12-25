import { redactSecrets } from '../diagnostics.js';
import type { AgentEvent } from '../events.js';
import { textOf } from './turns.js';

const MARKER = /\[redacted[^\]]*\]/g;
const MASKED = /[\w-]+[*•]{3,}[\w-]*|[*•]{4,}[\w-]+|\b(?:sk|pk|rk|xai|gh[a-z]|AIza|AKIA)[\w-]*(?:\.{3}|…)[\w-]*/g;
const REMOVED = '[removed]';
const ENTRY_CHARS = 1_500;

export const withoutCredentials = (text: string): string => redactSecrets(text).replace(MARKER, REMOVED).replace(MASKED, REMOVED);

const clip = (text: string) => (text.length > ENTRY_CHARS ? `${text.slice(0, ENTRY_CHARS)} [cut]` : text);

function speakerOf(event: Extract<AgentEvent, { kind: 'turn_started' }>): string {
  if (event.from?.kind === 'teammate') return `teammate ${event.from.name}`;
  return event.from?.kind === 'subagent' ? 'background worker' : 'user';
}

/** What a teammate may read: the words of both sides, and only the name and the outcome of a tool call, because arguments and output can hold anything. */
export function transcriptLines(events: AgentEvent[], name: string, limit: number): string[] {
  const tools = new Map(events.flatMap((event) => (event.kind === 'tool_call' ? [[event.callId, event.tool] as const] : [])));
  const lines = events.flatMap((event) => {
    const line = (who: string, text: string) => [JSON.stringify({ at: event.at, who, text: clip(withoutCredentials(text)) })];
    if (event.kind === 'turn_started') return line(speakerOf(event), event.text);
    if (event.kind === 'tool_result') return line(name, `used ${tools.get(event.callId) ?? 'a tool'}: ${event.status}`);
    const said = textOf(event);
    return said ? line(name, said) : [];
  });
  return lines.slice(-limit);
}
