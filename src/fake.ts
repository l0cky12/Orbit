import { createHash } from 'node:crypto';
import { ROUTING_SYSTEM } from './multi-agent/room-routing.js';
import { estimateTokens, isToolUse, type AssistantBlock, type Message, type ModelReply, type ModelRequest, type Provider } from './provider.js';

const CALL_LINE = /^call (\S+) (.+)$/gm;
const RECALL_LINE = /^recall (.+)$/m;

const textOf = (message: Message) => message.content.map((block) => ('text' in block && typeof block.text === 'string' ? block.text : '')).join('\n');

// Scripted fixtures have no language model. Simulate a positive review of routine built-in calls.
export function scriptedReview(request: ModelRequest) {
  if (!request.system.startsWith('Review one Skydocked action.') || request.allowTools) return;
  if (!request.scriptedRoutine) return;
  return JSON.stringify({ requested: true, reversible: true, impact: 'ordinary', audience: 'self', authority: 'none', ruleIndex: null,
    summary: 'Run the scripted step.', match: 'none', risk: 'ordinary', reason: 'unknown' });
}

export class FakeProvider implements Provider {
  readonly requests: ModelRequest[] = [];

  async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
    signal.throwIfAborted();
    const review = scriptedReview(request);
    if (!review) this.requests.push(structuredClone(request));
    const wire = JSON.stringify(request);
    const reply = (content: AssistantBlock[], stopReason: 'tool_use' | 'end_turn'): ModelReply => ({
      content,
      stopReason,
      stopDetail: stopReason,
      usage: { contextTokens: estimateTokens(wire), outputTokens: estimateTokens(JSON.stringify(content)), estimated: true },
      model: 'fake',
    });
    if (request.system === ROUTING_SYSTEM) return reply([{ type: 'text', text: '{"responders":[1]}' }], 'end_turn');
    if (!request.allowTools) return reply([{ type: 'text', text: review ?? request.messages.map(textOf).join('\n').slice(0, 2_000) }], 'end_turn');

    const start = request.messages.findLastIndex((message) => message.role === 'user' && textOf(message) !== '');
    const turn = request.messages.slice(Math.max(start, 0));
    const asked = turn[0]?.content.findLast((block) => block.type === 'text');
    const prompt = String(asked?.text ?? '');
    const results = turn.slice(1).flatMap((message) => (message.role === 'user' ? message.content.flatMap((block) => (block.type === 'tool_result' ? [block.content] : [])) : []));
    const scripted = [prompt, ...results].flatMap((text) => [...text.matchAll(CALL_LINE)]);
    const issued = turn.flatMap((message) => (message.role === 'assistant' ? message.content.filter(isToolUse) : [])).length;
    const [, name, json] = scripted[issued] ?? [];
    if (name !== undefined && json !== undefined) {
      const id = `fake_${createHash('sha256').update(wire).digest('hex').slice(0, 24)}`;
      return reply([{ type: 'tool_use', id, name, input: JSON.parse(json) as unknown }], 'tool_use');
    }
    const word = RECALL_LINE.exec(prompt)?.[1];
    if (word !== undefined) {
      const known = [request.system, ...request.messages.map(textOf)].join('\n').split('\n');
      return reply([{ type: 'text', text: known.filter((line) => line.includes(word) && !line.startsWith('recall ')).join('\n') || `nothing about ${word}` }], 'end_turn');
    }
    return reply([{ type: 'text', text: results.at(-1) ?? 'ok' }], 'end_turn');
  }
}
