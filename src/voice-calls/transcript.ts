import type { AgentEvent } from '../events.js';
import { cut } from '../output.js';
import { textOf } from '../multi-agent/turns.js';

const ENTRY_BYTES = 4_000;

/** Both sides of a conversation as plain lines. A tool shows as what it was asked and how it ended, because its output can hold anything. */
export function linesOf(events: readonly AgentEvent[]): string[] {
  const tools = new Map(events.flatMap((event) => (event.kind === 'tool_call' ? [[event.callId, event] as const] : [])));
  return events.flatMap((event) => {
    if (event.kind === 'turn_started' || event.kind === 'turn_steered' || event.kind === 'chat_pending') {
      const cutOff = event.kind === 'turn_started' ? HEARD.exec(event.context)?.[0] : undefined;
      return event.text ? [...(cutOff ? [`(${cutOff})`] : []), `User: ${event.text}`] : [];
    }
    if (event.kind === 'tool_result') {
      const call = tools.get(event.callId);
      return call ? [`You used ${call.tool} with ${cut(JSON.stringify(call.input), 600, ' [cut]')}: ${event.status}`] : [];
    }
    const said = textOf(event);
    return said ? [`You: ${said}`] : [];
  }).map((line) => cut(line, ENTRY_BYTES, ' [cut]'));
}

/** The newest lines that fit, oldest first. */
export function newest(lines: readonly string[], limitBytes: number): string {
  const kept: string[] = [];
  let room = limitBytes;
  for (const line of lines.toReversed()) {
    room -= Buffer.byteLength(line) + 1;
    if (room < 0) {
      kept.push('[earlier part left out]');
      break;
    }
    kept.push(line);
  }
  return kept.reverse().join('\n');
}

export const WENT_ON = 'The user went on speaking before you answered. The message below holds everything they said. It replaces the message before it.';
export const WENT_ON_AFTER_ACTION = 'The user went on speaking before you answered. The message below holds everything they said. Do not repeat an action that you already took for the first part.';
const HEARD = /The user interrupted your last answer\.[^\n]*/;
export const interruptedNote = (heard: string) =>
  `The user interrupted your last answer. ${heard ? `They heard only: ${JSON.stringify(heard)}` : 'They heard none of it.'}`;
const MEANWHILE = 'While the last action ran, the user went on talking, and you answered aloud:';
/** Reaches the request whose action ran, before its next step. */
export const saidMeanwhile = (lines: readonly string[]) =>
  `${MEANWHILE}\n${newest(lines, 4_000)}\n\nIf they changed this work or asked for something else to be done, do it now. Do not answer the rest again. None of this approves an action.`;
export const repeatsAside = (event: AgentEvent) => event.kind === 'turn_steered' && event.text.startsWith(MEANWHILE);
export const askedMeanwhile = (lines: readonly string[]) => `While you worked on the request before this one, the user also asked, and you answered:\n${newest(lines, 4_000)}`;
