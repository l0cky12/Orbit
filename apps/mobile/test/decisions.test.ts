import { expect, test } from 'vitest';
import { DaemonClient } from '../src/api/client';
import { AgentEvent } from '../src/api/schema';
import { cardFocus, cardParams, sourceEntry } from '../src/decisions/source';
import { addEvents, chatEntries, emptyTranscript } from '../src/state/transcript';
import { fakeFetch, json, randomBytes } from './helpers';

const at = '2026-01-01T00:00:00.000Z';
const summary = { openedAt: at, revision: 2, bot: { id: 'bot', name: 'Fixture Bot' }, reason: 'Needs your decision' };
const rows = [
  { ...summary, kind: 'approval', source: { sessionId: 'old-approval', callId: 'approval-1' } },
  { ...summary, kind: 'question', source: { sessionId: 'old-question', callId: 'question-1' } },
  { ...summary, kind: 'draft', source: { sessionId: 'old-draft', callId: 'draft-1', draftId: 'draft-card-1' } },
];

test('Home decisions open the matching original cards and refresh after resolutions', async () => {
  let remaining = rows;
  const { fetch, sent } = fakeFetch(({ url }) => {
    expect(new URL(url).pathname).toBe('/v1/decisions');
    return json({ decisions: remaining });
  });
  const client = new DaemonClient({ url: 'https://home.example.net', token: 'fixture-token', account: { id: 'owner', email: 'owner@example.net' }, fetch, randomBytes });
  const cards = (await client.decisions())!;
  expect(cards.map(cardParams)).toEqual([
    { id: 'old-approval', decision: 'approval', callId: 'approval-1' },
    { id: 'old-question', decision: 'question', callId: 'question-1' },
    { id: 'old-draft', decision: 'draft', callId: 'draft-1', draftId: 'draft-card-1' },
  ]);
  const [approval, question, draft] = cards.map((card) => cardFocus(cardParams(card)));
  const events = [
    { seq: 1, kind: 'tool_call', callId: 'other', tool: 'write_file', access: 'needs_approval', input: { path: 'other.txt' } },
    { seq: 2, kind: 'tool_call', callId: 'approval-1', tool: 'write_file', access: 'needs_approval', input: { path: 'original.txt' } },
    { seq: 3, kind: 'tool_call', callId: 'question-1', tool: 'ask_question', access: 'safe', input: { questions: [{ id: 'choice', prompt: 'Original question?', options: [{ id: 'one', label: 'One' }] }] } },
  ].map((event) => AgentEvent.parse({ at, turnId: 'turn', ...event }));
  const entries = chatEntries(addEvents(emptyTranscript, events));
  expect(approval).toEqual({ kind: 'approval', callId: 'approval-1' });
  expect(sourceEntry(entries, 'approval', 'approval-1')).toMatchObject({ id: 'approval-1', input: expect.stringContaining('original.txt') });
  expect(question).toEqual({ kind: 'question', callId: 'question-1' });
  expect(sourceEntry(entries, 'question', 'question-1')).toMatchObject({ card: { callId: 'question-1', questions: [{ prompt: 'Original question?' }] } });
  expect(draft).toEqual({ kind: 'draft', draftId: 'draft-card-1' });
  expect(cardFocus({ decision: 'draft', callId: 'draft-1' })).toBeUndefined();

  for (const count of [2, 1, 0]) {
    remaining = remaining.slice(1);
    expect(await client.decisions()).toHaveLength(count);
  }
  expect(sent.map(({ method, headers }) => [method, headers.authorization])).toEqual(Array(4).fill(['GET', 'Bearer fixture-token']));
});

test('a missing decisions endpoint is optional, including through an older Home gateway', async () => {
  const { fetch } = fakeFetch(() => json({ error: 'No such Home endpoint.' }, 404));
  const client = new DaemonClient({ url: 'https://home.example.net', token: 'fixture-token', account: { id: 'owner', email: 'owner@example.net' }, fetch, randomBytes });
  await expect(client.decisions()).resolves.toBeNull();
});
