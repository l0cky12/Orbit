import { expect, it } from 'vitest';
import type { AgentEvent, EventBody } from '../src/events.js';
import { recalled } from '../src/recalled.js';

const usage = { contextTokens: 1, outputTokens: 1 };
const at = (second: number) => new Date(second * 1000).toISOString();
const log = (...bodies: [number, EventBody][]) => bodies.map(([second, body], index): AgentEvent => ({ ...body, seq: index + 1, sessionId: 's', at: at(second) }));
const said = (text: string): EventBody => ({ kind: 'assistant_message', turnId: 't', content: [{ type: 'text', text }], stopReason: 'end_turn', usage, model: 'm' });
const summary = (text: string): EventBody => ({ kind: 'segment_started', system: '', tools: [], summary: { text, through: 1 } });
const call: EventBody = { kind: 'tool_call', turnId: 't', callId: 'c', tool: 'read', input: {}, access: 'safe' };
const read: EventBody = { kind: 'tool_result', turnId: 't', callId: 'c', status: 'ok', output: '[reference]' };
const seen = (events: AgentEvent[], takenBackAt: string | null, isForSummary = false) =>
  JSON.stringify(recalled(events, (tool) => (tool === 'read' ? () => ({ output: 'the words', takenBackAt }) : undefined), isForSummary));

it('leaves out what a model made from words that were taken back, also a reply that was on its way', () => {
  const events = log([1, said('before')], [2, call], [3, read], [4, said('secret answer')], [5, summary('secret summary')], [6, { kind: 'turn_steered', turnId: 't', text: 'go on' }], [9, said('secret late answer')], [10, said('after')]);
  expect(seen(events, null)).toContain('secret late answer');
  const now = seen(events, at(7));
  expect(now).not.toContain('secret');
  for (const kept of ['before', 'go on', 'after', 'the words']) expect(now).toContain(kept);
});

it('leaves everything when the words were taken back before they were read', () => {
  expect(seen(log([2, call], [3, read], [4, said('I may not read it')]), at(1))).toContain('I may not read it');
});

it('puts no words into a summary, because a summary stays', () => {
  expect(seen(log([2, call], [3, read]), null, true)).not.toContain('the words');
});
