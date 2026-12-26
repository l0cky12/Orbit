import { expect, test } from 'vitest';
import { AgentEvent } from '../src/api/schema';
import { addEvents, callsOf, emptyTranscript, statusOf } from '../src/state/transcript';

const events = (...bodies: Record<string, unknown>[]) =>
  bodies.map((body, index) => AgentEvent.parse({ turnId: 't1', at: new Date(1_000 * (index + 1)).toISOString(), ...body, seq: index + 1 }));

const approved = events(
  { kind: 'session_created', title: 'Notes', origin: { kind: 'chat' } },
  { kind: 'turn_started', text: 'write it', selection: { provider: 'claude-cli', model: 'opus' } },
  { kind: 'assistant_message', content: [{ type: 'text', text: 'On it.' }, { type: 'tool_use', id: 'c1' }], model: 'opus' },
  { kind: 'tool_call', callId: 'c1', tool: 'write_file', input: { path: 'a.md' }, access: 'needs_approval' },
  { kind: 'waiting_approval', callId: 'c1', reason: 'changes a file' },
  { kind: 'approval_decided', callId: 'c1', decision: 'approve', note: '' },
  { kind: 'tool_started', callId: 'c1' },
  { kind: 'tool_result', callId: 'c1', status: 'ok', output: 'written\n' },
  { kind: 'assistant_message', content: [{ type: 'text', text: 'Done.' }], model: 'opus' },
  { kind: 'turn_ended', status: 'completed', reason: '' },
);

test('follows one call from the question to the result', () => {
  const states = approved.map((_, index) => {
    const transcript = addEvents(emptyTranscript, approved.slice(0, index + 1));
    return [callsOf(transcript)[0]?.state, statusOf(transcript)];
  });
  expect(states).toEqual([
    [undefined, null],
    [undefined, 'Thinking'],
    [undefined, 'Thinking'],
    ['needs_approval', 'Waiting for your approval'],
    ['needs_approval', 'Waiting for your approval'],
    ['queued', 'Thinking'],
    ['running', 'Write a.md'],
    ['ok', 'Thinking'],
    ['ok', 'Thinking'],
    ['ok', null],
  ]);
});

test('keeps what the chat and the activity log show', () => {
  const transcript = addEvents(emptyTranscript, approved);
  expect(transcript).toMatchObject({ title: 'Notes', turnId: null, lastSeq: 10, selection: { provider: 'claude-cli', model: 'opus' } });
  expect(transcript.entries.map((entry) => (entry.kind === 'call' ? entry.title : entry.text))).toEqual(['write it', 'On it.', 'Write a.md', 'Done.']);
  expect(callsOf(transcript)[0]).toMatchObject({ reason: 'changes a file', output: 'written', startedAt: 7_000, endedAt: 8_000 });
});

test('replaying events after a reconnect changes nothing', () => {
  const once = addEvents(emptyTranscript, approved);
  expect(addEvents(once, approved)).toBe(once);
  expect(addEvents(addEvents(emptyTranscript, approved.slice(0, 6)), approved.slice(3))).toEqual(once);
});

test('a stopped turn closes its open call and leaves a note', () => {
  const stopped = events(
    { kind: 'turn_started', text: 'go' },
    { kind: 'tool_call', callId: 'c1', tool: 'run_command', input: { program: 'sleep', args: ['9'] }, access: 'needs_approval' },
    { kind: 'tool_result', callId: 'c1', status: 'cancelled', output: 'stopped' },
    { kind: 'turn_ended', status: 'cancelled', reason: 'stopped by the user' },
  );
  const transcript = addEvents(emptyTranscript, stopped);
  expect(callsOf(transcript)[0]).toMatchObject({ title: 'Run sleep 9', state: 'cancelled' });
  expect(transcript.entries.at(-1)).toMatchObject({ kind: 'note', text: 'Stopped' });
});

test('hidden characters in a call are shown, not obeyed', () => {
  const [call] = callsOf(addEvents(emptyTranscript, events({ kind: 'tool_call', callId: 'c', tool: 'write_file', input: { path: 'a\u202Egnp.sh' }, access: 'needs_approval' })));
  expect(call?.title).toBe('Write a\\u202egnp.sh');
});

test('updates the newest matching call across overlapping batches of concurrent tools', () => {
  const call = { kind: 'tool_call', tool: 'read_file', input: {}, access: 'safe' };
  const stream = events(
    { ...call, callId: 'a' },
    { kind: 'tool_result', callId: 'a', status: 'ok', output: 'first' },
    { ...call, callId: 'a' },
    { ...call, callId: 'b' },
    { kind: 'tool_started', callId: 'a' },
    { kind: 'tool_started', callId: 'b' },
    { kind: 'tool_result', callId: 'missing', status: 'error', output: 'unknown' },
    { kind: 'tool_result', callId: 'a', status: 'ok', output: 'second' },
  );
  const running = addEvents(emptyTranscript, stream.slice(0, 6));
  const resumed = addEvents(running, stream.slice(3));
  expect(resumed).toEqual(addEvents(emptyTranscript, stream));
  expect(callsOf(running).map(({ state }) => state)).toEqual(['ok', 'running', 'running']);
  expect(callsOf(resumed)).toMatchObject([
    { id: 'a', state: 'ok', output: 'first' },
    { id: 'a', state: 'ok', output: 'second' },
    { id: 'b', state: 'running', output: '' },
  ]);
});
