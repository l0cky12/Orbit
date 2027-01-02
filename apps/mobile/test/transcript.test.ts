import { expect, test } from 'vitest';
import { AgentEvent } from '../src/api/schema';
import { addEvents, callsOf, chatEntries, emptyTranscript, spokenTurn, statusOf } from '../src/state/transcript';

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
    [undefined, 'Putting pen to paper…'],
    [undefined, 'Putting pen to paper…'],
    ['needs_approval', 'Waiting for your approval'],
    ['needs_approval', 'Waiting for your approval'],
    ['queued', 'Putting pen to paper…'],
    ['running', 'Putting pen to paper…'],
    ['ok', 'Putting pen to paper…'],
    ['ok', 'Putting pen to paper…'],
    ['ok', null],
  ]);
});

test('shows the work from a desktop call, and then its result', () => {
  const task = { kind: 'call_task', callId: 'call', turnId: 'spoken' };
  const working = addEvents(emptyTranscript, events(task));
  expect([statusOf(working), working.turnId, working.entries]).toEqual(['Working on your call', 'spoken', []]);
  const result = { kind: 'call_result', callId: 'call', turnId: 'spoken', status: 'completed', reason: '', text: 'Bell Rock.' };
  const done = addEvents(emptyTranscript, events(task, result));
  expect([statusOf(done), done.entries]).toMatchObject([null, [{ kind: 'assistant', text: 'Bell Rock.' }]]);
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

test('chat keeps an approval while it needs an answer and Activity keeps the full call', () => {
  const waiting = addEvents(emptyTranscript, approved.slice(0, 5));
  expect(chatEntries(waiting).at(-1)).toMatchObject({ kind: 'call', state: 'needs_approval' });
  const done = addEvents(waiting, approved.slice(5));
  expect(chatEntries(done).map(({ kind }) => kind)).toEqual(['user', 'assistant', 'assistant']);
  expect(callsOf(done)[0]).toMatchObject({ approval: 'allowed', output: 'written' });
});

test('only confirmed teammate messages get a receipt and calls stay available in Activity', () => {
  const call = { kind: 'tool_call', input: { to: 'Fern', message: 'hi' }, access: 'safe' };
  const result = { kind: 'tool_result', status: 'ok', output: 'internal details' };
  const stream = events(
    { ...call, callId: 'a', tool: 'mcp__tailscale__status' }, { ...result, callId: 'a' },
    { ...call, callId: 'b', tool: 'list_teammates' }, { ...result, callId: 'b' },
    { ...call, callId: 'c', tool: 'send_to_agent' }, { ...result, callId: 'c', status: 'error' },
    { ...call, callId: 'd', tool: 'send_to_agent' }, { ...result, callId: 'd' },
    { ...call, callId: 'e', tool: 'send_to_agent', input: { ...call.input, priority: true } }, { ...result, callId: 'e' },
  );
  const running = addEvents(emptyTranscript, stream.slice(0, 7));
  expect(chatEntries(running)).toEqual([]);
  const done = addEvents(running, stream.slice(7));
  expect(chatEntries(done)).toMatchObject([{ teammateReceipt: 'Queued a message for Fern' }, { teammateReceipt: 'Sent a message to Fern' }]);
  expect(callsOf(done)).toHaveLength(5);
});

test('queued requests wait for their turn to show a phrase and replies keep their original text', () => {
  const batch = events(
    { kind: 'turn_started', text: 'Find all PDFs in my Obsidian vault' },
    { kind: 'chat_pending', turnId: 't2', text: 'Start a T3 Code thread' },
    { kind: 'turn_started', turnId: 't2', text: 'Start a T3 Code thread' },
    { kind: 'assistant_message', turnId: 't2', content: [{ type: 'text', text: 'Ready' }], model: 'test' },
    { kind: 'turn_ended', turnId: 't2', status: 'completed', reason: '' },
  );
  const queued = addEvents(emptyTranscript, batch.slice(0, 2));
  expect(statusOf(queued)).toBe('Grabbing PDFs…');
  const running = addEvents(queued, batch.slice(2, 3));
  expect(statusOf(running)).toBe('Starting a thread…');
  const completed = addEvents(running, batch.slice(3));
  expect(completed.entries).toHaveLength(3);
  expect(completed.entries.at(-1)).toMatchObject({ kind: 'assistant', text: 'Ready' });
  expect(statusOf(completed)).toBe('Grabbing PDFs…');
});

test('says in the chat that a local model goes on after a weekly limit', () => {
  const chat = addEvents(emptyTranscript, events({ kind: 'turn_started', text: 'Hi' }, { kind: 'limit_reached', limit: { kind: 'routine', tokens: 100 }, model: 'qwen3:8b' }));
  expect(chatEntries(chat).at(-1)).toMatchObject({ kind: 'note', text: 'This routine reached its weekly limit. qwen3:8b on your computer goes on.' });
});

test('shows review progress and a short reason for a blocked action in chat', () => {
  const replay = events(
    { kind: 'turn_started', text: 'Write a note' },
    { kind: 'review_started' },
    { kind: 'tool_call', callId: 'a', tool: 'write_file', input: {}, access: 'rejected' },
    { kind: 'tool_result', callId: 'a', status: 'denied', output: 'Not run: the user set a rule that never runs write_file.' },
  );
  const pending = addEvents(emptyTranscript, replay.slice(0, 2));
  expect(statusOf(pending)).toBe('Checking…');
  const done = addEvents(pending, replay.slice(2));
  expect(statusOf(done)).not.toBe('Checking…');
  expect(chatEntries(done).at(-1)).toMatchObject({ state: 'blocked', reason: 'Your rule blocks this action.' });
});

test('the words of a voice call stay out of the chat, and an approval from it does not', () => {
  const turnId = spokenTurn('1');
  const ask = { kind: 'tool_call', callId: 'c', tool: 'write_file', input: { path: 'a.txt' }, access: 'needs_approval' };
  const answer = (text: string) => ({ kind: 'assistant_message', content: [{ type: 'text', text }], model: 'm' });
  const chat = addEvents(emptyTranscript, events(
    { kind: 'turn_started', text: 'Typed' }, answer('Written'), { kind: 'turn_ended', status: 'completed', reason: '' },
    { kind: 'turn_started', turnId, text: 'Hello' }, { ...answer('Hi there'), turnId }, { ...ask, turnId }, { kind: 'turn_ended', turnId, status: 'failed', reason: 'offline' },
  ));
  expect(chatEntries(chat).map((entry) => (entry.kind === 'call' ? entry.tool : 'text' in entry && entry.text))).toEqual(['Typed', 'Written', 'write_file']);
  expect(chat.entries).toContainEqual(expect.objectContaining({ kind: 'assistant', turnId, text: 'Hi there' }));
});
