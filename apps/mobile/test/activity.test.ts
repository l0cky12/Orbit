import { expect, test } from 'vitest';
import { AgentEvent } from '../src/api/schema';
import { isFiltering, matching, NO_FILTERS, type Shown } from '../src/chat/activity';
import { addEvents, callsOf, emptyTranscript } from '../src/state/transcript';

const call = (callId: string, tool: string, access: string) => ({ kind: 'tool_call', callId, tool, input: { path: `${callId}.md` }, access });
const decided = (callId: string, decision: string) => ({ kind: 'approval_decided', callId, decision, note: '' });
const result = (callId: string, status: string) => ({ kind: 'tool_result', callId, status, output: '' });
const bodies = [
  call('read', 'read_file', 'safe'),
  result('read', 'ok'),
  call('yes', 'write_file', 'needs_approval'),
  decided('yes', 'approve'),
  result('yes', 'error'),
  call('no', 'write_file', 'needs_approval'),
  decided('no', 'deny'),
  result('no', 'denied'),
  call('left', 'write_file', 'needs_approval'),
  result('left', 'cancelled'),
  call('open', 'write_file', 'needs_approval'),
];
const calls = callsOf(
  addEvents(
    emptyTranscript,
    bodies.map((body, index) => AgentEvent.parse({ turnId: 't1', at: new Date(1_000 * (index + 1)).toISOString(), ...body, seq: index + 1 })),
  ),
);
const idsOf = (shown: Shown, query = '') =>
  matching(calls, { shown, query })
    .map(({ id }) => id)
    .sort();

test('remembers how each approval ended', () => {
  expect(Object.fromEntries(calls.map(({ id, approval }) => [id, approval]))).toEqual({ read: null, yes: 'allowed', no: 'denied', left: 'stopped', open: 'waiting' });
});

test.each<[Shown, string[]]>([
  [{ kind: 'all' }, ['left', 'no', 'open', 'read', 'yes']],
  [{ kind: 'tool' }, ['read', 'yes']],
  [{ kind: 'approval', outcome: null }, ['left', 'no', 'open', 'yes']],
  [{ kind: 'approval', outcome: 'allowed' }, ['yes']],
  [{ kind: 'approval', outcome: 'denied' }, ['no']],
  [{ kind: 'approval', outcome: 'stopped' }, ['left']],
  [{ kind: 'approval', outcome: 'waiting' }, ['open']],
])('%j shows the right calls', (shown, expected) => {
  expect(idsOf(shown)).toEqual(expected);
});

test.each([
  ['a title', 'OPEN.md', ['open']],
  ['a tool', 'read_file', ['read']],
  ['an outcome', 'failed', ['yes']],
  ['an approval', 'allowed', ['yes']],
  ['words in any order', ' denied  write ', ['no']],
  ['nothing', 'zebra', []],
])('search finds %s', (_, query, expected) => {
  expect(idsOf({ kind: 'all' }, query)).toEqual(expected);
});

test('search and chips narrow together, and keep the order', () => {
  expect(idsOf({ kind: 'tool' }, 'open')).toEqual([]);
  expect(matching(calls, NO_FILTERS)).toEqual(calls);
});

test('spaces alone are not a search', () => {
  expect([NO_FILTERS, { ...NO_FILTERS, query: '  ' }, { ...NO_FILTERS, query: 'a' }, { ...NO_FILTERS, shown: { kind: 'tool' } as const }].map(isFiltering)).toEqual([false, false, true, true]);
});
