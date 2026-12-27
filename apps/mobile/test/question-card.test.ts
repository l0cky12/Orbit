import { expect, test, vi } from 'vitest';
import { AgentEvent, type Settlement } from '../src/api/schema';
import { itemsOf } from '../src/backup/events';
import type { Question } from '../src/question-card/card';
import { answersIn, isAnswered, NEW_DRAFT, pickOf, withCustom, withOption } from '../src/question-card/draft';
import { createChat } from '../src/state/chat';
import { createUnsent } from '../src/state/connection';
import { addEvents, callsOf, emptyTranscript, statusOf } from '../src/state/transcript';
import { memoryVault } from './helpers';

const input = {
  questions: [
    { id: 'when', prompt: 'When?', options: [{ id: 'now', label: 'Now', style: 'primary' }, { id: 'later', label: 'Later' }] },
    { id: 'parts', prompt: 'Which parts?', select: 'multiple', allowCustom: true, options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] },
  ],
};
const answers = [{ questionId: 'when', optionIds: ['later'] }, { questionId: 'parts', optionIds: ['a'], custom: 'C' }];
const events = (...bodies: Record<string, unknown>[]) =>
  bodies.map((body, index) => AgentEvent.parse({ turnId: 't1', at: new Date(1_000 * (index + 1)).toISOString(), ...body, seq: index + 1 }));

const call = { kind: 'tool_call', callId: 'c1', tool: 'ask_question', input, access: 'safe' };
const asked = [{ kind: 'turn_started', text: 'go' }, call, { kind: 'tool_started', callId: 'c1' }, { kind: 'tool_result', callId: 'c1', status: 'ok', output: '' }, { kind: 'turn_ended', status: 'completed', reason: '' }];
const settledBy = (settlement: Settlement) => events(...asked, { kind: 'turn_started', text: 'the answer', card: { callId: 'c1', ...settlement } });

test('a card takes the place of its call and waits, and the chat is free', () => {
  const transcript = addEvents(emptyTranscript, events(...asked));
  expect(transcript.entries).toMatchObject([{ kind: 'user' }, { kind: 'question', card: { callId: 'c1', settlement: null, questions: [{ select: 'single', allowCustom: false }, { select: 'multiple' }] } }]);
  expect([callsOf(transcript), statusOf(transcript)]).toEqual([[], null]);
});

test.each<Settlement>([{ state: 'answered', answers }, { state: 'dismissed' }])('the card is locked when it is $state, and the message that says so is not shown twice', (settlement) => {
  const transcript = addEvents(emptyTranscript, settledBy(settlement));
  expect(transcript.entries).toHaveLength(2);
  expect(transcript.entries[1]).toMatchObject({ kind: 'question', card: { settlement } });
});

test('a turn with a kind of card that this app does not know still shows its message', () => {
  const transcript = addEvents(emptyTranscript, events({ kind: 'turn_started', text: 'Sent it', card: { callId: 'c9', state: 'sent' } }));
  expect(transcript).toMatchObject({ turnId: 't1', entries: [{ kind: 'user', text: 'Sent it' }] });
});

test('a stopped or refused call leaves no card', () => {
  const kinds = (...bodies: Record<string, unknown>[]) => addEvents(emptyTranscript, events(...bodies)).entries.map(({ kind }) => kind);
  expect(kinds({ kind: 'turn_started', text: 'go' }, call, { kind: 'tool_result', callId: 'c1', status: 'cancelled', output: '' })).toEqual(['user']);
  expect(kinds({ ...call, access: 'rejected' })).toEqual(['call']);
  expect(kinds({ ...call, input: { questions: [] } })).toEqual(['call']);
});

test('a backup holds the same plain questions as one from the desktop', () => {
  expect(itemsOf(settledBy({ state: 'answered', answers })).slice(-2)).toEqual([
    { id: 'c1:q1', kind: 'question', title: 'When?', options: ['Now', 'Later'], state: 'answered', answer: [1] },
    { id: 'c1:q2', kind: 'question', title: 'Which parts?', options: ['A', 'B'], state: 'answered', multi: true, other: true, answer: [0], otherText: 'C' },
  ]);
  expect(itemsOf(events(...asked)).map(({ kind }) => kind)).toEqual(['text', 'question', 'question']);
});

test('a single choice holds one answer, and several choices keep their custom text', () => {
  const single: Question = { id: 'q', prompt: 'Q', select: 'single', allowCustom: true, options: [{ id: 'a', label: 'A', style: 'default' }, { id: 'b', label: 'B', style: 'default' }] };
  const multiple: Question = { ...single, select: 'multiple' };
  const typed = withCustom(withOption(NEW_DRAFT, single, 'a'), single, 'Mine');
  expect(answersIn(typed, [single])).toEqual([{ questionId: 'q', optionIds: [], custom: 'Mine' }]);
  expect(pickOf(withOption(typed, single, 'b'), single)).toEqual({ optionIds: ['b'] });
  expect(answersIn(withOption(withCustom(withOption(withOption(NEW_DRAFT, multiple, 'a'), multiple, 'b'), multiple, ' Mine '), multiple, 'a'), [multiple])).toEqual([{ questionId: 'q', optionIds: ['b'], custom: 'Mine' }]);
  expect(isAnswered(pickOf(withCustom(NEW_DRAFT, single, '  '), single))).toBe(false);
  expect(isAnswered(pickOf(NEW_DRAFT, { ...single, id: 'constructor' }))).toBe(false);
});

test('two quick taps send one answer', async () => {
  let release = () => {};
  const settleQuestionCard = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
  const unused = vi.fn();
  const chat = createChat({ client: { session: unused, createSession: unused, events: unused, post: unused, stop: unused, decide: unused, stream: unused, settleQuestionCard }, sessionId: 's1', unsent: createUnsent(memoryVault()) });
  const first = chat.settleQuestionCard('c1', { state: 'answered', answers });
  await chat.settleQuestionCard('c1', { state: 'dismissed' });
  expect(chat.store.get().deciding).toEqual(['c1']);
  release();
  await first;
  expect(settleQuestionCard.mock.calls).toEqual([['s1', 'c1', { state: 'answered', answers }]]);
  expect(chat.store.get().deciding).toEqual([]);
});
