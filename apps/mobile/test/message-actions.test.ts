import { expect, test } from 'vitest';
import { AgentEvent } from '../src/api/schema';
import { actionsOf, canSend, replyQuoteOf, resendTextOf } from '../src/chat/message-actions';
import type { ChatState } from '../src/state/chat';
import { addEvents, emptyTranscript, statusOf } from '../src/state/transcript';

const asked = (text: string) => ({ kind: 'turn_started', text });
const replied = (text: string) => ({ kind: 'assistant_message', content: [{ type: 'text', text }], model: 'm' });
const ended = { kind: 'turn_ended', status: 'completed', reason: '' };
const stopped = { kind: 'turn_ended', status: 'cancelled', reason: '' };
const call = { kind: 'tool_call', callId: 'c1', tool: 'write_file', input: { path: 'a.md' }, access: 'needs_approval' };
const waiting = { kind: 'waiting_approval', callId: 'c1', reason: 'changes a file' };

function shown(bodies: Record<string, unknown>[], rest: Partial<Pick<ChatState, 'phase' | 'outgoing'>> = {}) {
  const events = bodies.map((body, index) => AgentEvent.parse({ turnId: 't1', at: '2026-01-01T00:00:00.000Z', ...body, seq: index + 1 }));
  return { phase: 'ready' as const, outgoing: null, ...rest, transcript: addEvents(emptyTranscript, events) };
}
type Shown = ReturnType<typeof shown>;

function idOf({ transcript }: Shown, words: string): string {
  const entry = transcript.entries.find((other) => (other.kind === 'call' ? other.title : other.text) === words);
  if (!entry) throw new Error(`No entry says ${JSON.stringify(words)}`);
  return entry.id;
}
const labels = (state: Shown, words: string) => actionsOf(state, idOf(state, words)).map(({ label }) => label);
const resend = (state: Shown, words: string) => actionsOf(state, idOf(state, words)).find(({ kind }) => kind === 'send');

test('a message copies as plain text without the line it quotes, or as Markdown with it', () => {
  const source = '> the plan\n\nMake it **short**';
  const state = shown([asked(source), ended]);
  expect(actionsOf(state, idOf(state, source)).slice(0, 2)).toEqual([
    { kind: 'copy', label: 'Copy', text: 'Make it short', done: 'Copied message' },
    { kind: 'copy', label: 'Copy as Markdown', text: source, done: 'Copied as Markdown' },
  ]);
});

test.each([
  ['a quote with nothing after it', [asked('> only this')], '> only this', 'only this'],
  ['a quote of two lines', [asked('> one\n> two\n\nyes')], '> one\n> two\n\nyes', 'one\ntwo\n\nyes'],
  ['a quote in a reply', [asked('go'), replied('> one\n\ntwo')], '> one\n\ntwo', 'one\n\ntwo'],
])('%s is part of the message, so Copy keeps it', (_, bodies, words, copied) => {
  const state = shown([...bodies, ended]);
  expect(actionsOf(state, idOf(state, words))[0]).toMatchObject({ label: 'Copy', text: copied });
});

test('every user message can be sent again, and only the last reply can be asked for again', () => {
  const state = shown([asked('one'), replied('first'), ended,
    { ...asked('> one\n\ntwo'), turnId: 't2' }, { ...replied('second'), turnId: 't2' }, { ...ended, turnId: 't2' }]);
  expect(resend(state, 'one')).toMatchObject({ label: 'Send again', text: 'one' });
  expect(resend(state, '> one\n\ntwo')).toMatchObject({ label: 'Send again', text: '> one\n\ntwo' });
  expect(labels(state, 'first')).toEqual(['Copy', 'Copy as Markdown']);
  expect(resend(state, 'second')).toMatchObject({ label: 'Ask again', text: '> one\n\ntwo' });
});

test('cards and notes have no actions, and Ask again looks past them', () => {
  const state = shown([asked('write it'), call, replied('Done.'), stopped]);
  expect(state.transcript.entries.map(({ kind }) => kind)).toEqual(['user', 'call', 'assistant', 'note']);
  expect(labels(state, 'Write a.md')).toEqual([]);
  expect(labels(state, 'Stopped')).toEqual([]);
  expect(resend(state, 'Done.')).toMatchObject({ label: 'Ask again', text: 'write it' });
});

test('a reply with no text to send before it only copies', () => {
  expect(labels(shown([replied('Hi.')]), 'Hi.')).toEqual(['Copy', 'Copy as Markdown']);
  expect(labels(shown([asked('  '), replied('Hi.'), ended]), 'Hi.')).toEqual(['Copy', 'Copy as Markdown']);
  expect(actionsOf(shown([]), 'missing')).toEqual([]);
});

test.each([
  ['a turn runs', shown([asked('go')])],
  ['an approval is open', shown([asked('go'), call, waiting])],
  ['a message is on its way', shown([asked('go'), ended], { outgoing: { turnId: 't2', text: 'next', problem: null } })],
  ['the chat did not load', shown([asked('go'), ended], { phase: 'failed' })],
])('Send again is off while %s, and copying still works', (_, state) => {
  expect(canSend(state)).toBe(false);
  expect(labels(state, 'go').slice(0, 3)).toEqual(['Copy', 'Copy as Markdown', 'Send again']);
  expect(resend(state, 'go')).toMatchObject({ isDisabled: true });
});

test('the pick is checked against the chat as it is now, not as it was when the menu opened', () => {
  const idle = shown([asked('go'), replied('Hi.'), ended]);
  const reply = idOf(idle, 'Hi.');
  expect(resendTextOf(idle, reply)).toBe('go');
  const busy = [asked('go'), replied('Hi.'), ended, { ...asked('more'), turnId: 't2' }];
  expect(resendTextOf(shown(busy), reply)).toBeNull();
  expect(resendTextOf(shown([...busy, { ...replied('Yes.'), turnId: 't2' }, { ...ended, turnId: 't2' }]), reply)).toBeNull();
});

test('one status covers overlapping work and Stop belongs to the original message', () => {
  const prompts = [asked('Find PDFs'), { ...asked('Start T3'), turnId: 't2' }];
  const busy = shown(prompts);
  expect(statusOf(busy.transcript)).toBe('Starting a thread…');
  expect(actionsOf(busy, 'e1').at(-1)).toEqual({ kind: 'stop', label: 'Stop request', turnId: 't1' });
  expect(actionsOf(busy, 'e2').at(-1)).toEqual({ kind: 'stop', label: 'Stop request', turnId: 't2' });
  const partial = shown([...prompts, { ...ended, turnId: 't2' }]);
  expect(statusOf(partial.transcript)).toBe('Grabbing PDFs…');
  expect(labels(partial, 'Start T3')).not.toContain('Stop request');
  expect(labels(partial, 'Find PDFs')).toContain('Stop request');
  expect(statusOf(shown([...prompts, { ...ended, turnId: 't2' }, ended]).transcript)).toBeNull();
});

test('Ask again follows the originating turn across out-of-order replies and queued follow-ups', () => {
  const state = shown([asked('A'), { ...asked('B'), turnId: 'b' }, { ...replied('answer B'), turnId: 'b' },
    { ...ended, turnId: 'b' }, replied('answer A'), ended]);
  expect(resendTextOf(state, idOf(state, 'answer A'))).toBe('A');
  const followUp = shown([
    { kind: 'chat_pending', text: 'Follow up' },
    { ...asked('Different'), turnId: 'b' }, { ...ended, turnId: 'b' },
    asked('Follow up'), replied('Done'), ended,
  ]);
  expect(resendTextOf(followUp, idOf(followUp, 'Done'))).toBe('Follow up');
});

test('Ask again refuses missing and ambiguous turn associations', () => {
  expect(resend(shown([asked('A'), { ...replied('Done'), turnId: 'b' }, ended]), 'Done')).toBeUndefined();
  expect(resend(shown([asked('A'), ended, asked('B'), replied('Done'), ended]), 'Done')).toBeUndefined();
});

test('neither side of a routing notice offers Reply or an inferred Ask again', () => {
  const state = shown([asked('A'), replied('Done'), ended,
    { kind: 'chat_pending', turnId: 'b', text: 'Follow up' },
    { kind: 'chat_pending', turnId: 'c', text: 'Which?', notice: 'Which request?' }]);
  expect(resend(state, 'Which request?')).toBeUndefined();
  expect(state.transcript.entries.map(replyQuoteOf)).toEqual(['A', 'Done', 'Follow up', null, null]);
});

test('Ask again follows the final reply across all three-turn completion orders', () => {
  for (const order of ['abc', 'acb', 'bac', 'bca', 'cab', 'cba']) {
    const state = shown([
      ...Array.from('abc', turnId => ({ ...asked('Ask ' + turnId), turnId })),
      ...Array.from(order).flatMap(turnId => [{ ...replied('Done ' + turnId), turnId }, { ...ended, turnId }]),
    ]);
    const last = order.at(-1);
    expect(resendTextOf(state, idOf(state, 'Done ' + last)), order).toBe('Ask ' + last);
  }
});
