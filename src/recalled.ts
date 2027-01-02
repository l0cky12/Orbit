import type { AgentEvent } from './events.js';
import { isToolUse } from './provider.js';

/** What stands behind a reference in the log now. `takenBackAt` is when the user last took it away from every model. */
export type Recalled = { output: string; takenBackAt: string | null };
type Recall = (output: string) => Recalled;

const LEFT_OUT = 'Left out, because it can hold words of a call that the user has since kept on this computer or deleted.';

/**
 * The events for a request to a model, with the words behind the references of tools that log no words. What a model wrote
 * between reading such words and losing them again can repeat them, so that is left out: its texts, what it gave to tools,
 * what they answered, and summaries.
 */
export function recalled(events: AgentEvent[], recallOf: (tool: string) => Recall | undefined, isForSummary = false): AgentEvent[] {
  const recalls = new Map(events.flatMap((event) => {
    const recall = event.kind === 'tool_call' ? recallOf(event.tool) : undefined;
    return recall && event.kind === 'tool_call' ? [[event.callId, recall] as const] : [];
  }));
  if (!recalls.size) return events;
  let takenBackAt = '';
  let before = '';
  const tainted = new Set<string>();
  return events.map((event): AgentEvent => {
    // A reply that was on its way at that moment still came from a request with the words.
    const isTainted = before !== '' && before <= takenBackAt;
    before = event.at;
    if (event.kind === 'tool_result') {
      const recall = event.status === 'ok' ? recalls.get(event.callId) : undefined;
      if (!recall) return tainted.has(event.callId) ? { ...event, output: LEFT_OUT } : event;
      const now = recall(event.output);
      if (now.takenBackAt && now.takenBackAt >= event.at && now.takenBackAt > takenBackAt) takenBackAt = now.takenBackAt;
      return { ...event, output: isForSummary ? 'Left out of this summary. Call the tool again to read it.' : now.output };
    }
    if (!isTainted) return event;
    if (event.kind === 'segment_started') return { ...event, summary: event.summary && { ...event.summary, text: LEFT_OUT } };
    if (event.kind !== 'assistant_message' || !event.content.length) return event;
    const calls = event.content.filter(isToolUse);
    for (const { id } of calls) tainted.add(id);
    return { ...event, content: [{ type: 'text', text: LEFT_OUT }, ...calls.map((call) => ({ ...call, input: {} }))] };
  });
}
