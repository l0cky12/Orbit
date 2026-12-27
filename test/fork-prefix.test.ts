import { join } from 'node:path';
import { it } from 'vitest';
import { openDatabase } from '../src/db.js';
import { EventLog, type EventBody } from '../src/events.js';
import { forkSession, type ForkPoint } from '../src/fork.js';
import { Secrets } from '../src/secrets.js';
import { closeLater, makeHome } from './helpers.js';

class FullReplay extends EventLog {
  override readForkPrefix(): null {
    return null;
  }
}

function fixture() {
  const db = closeLater(openDatabase(join(makeHome().path, 'agentd.sqlite')));
  const secrets = new Secrets({});
  return { db, secrets, log: new EventLog(db, secrets), full: new FullReplay(db, secrets) };
}

const selection = { provider: 'fake', model: 'default' };
const created = { kind: 'session_created', title: 'Source', origin: { kind: 'chat' }, selection } as const;
const segment = { kind: 'segment_started', system: 'Keep context.', tools: [], summary: null } satisfies EventBody;
const start = (turnId: string): Extract<EventBody, { kind: 'turn_started' }> => ({ kind: 'turn_started', turnId, text: turnId, context: '' });
const reply = (turnId: string): Extract<EventBody, { kind: 'assistant_message' }> => ({
  kind: 'assistant_message', turnId, content: [{ type: 'text', text: `Reply to ${turnId}` }],
  stopReason: 'end_turn', model: 'fake', usage: { contextTokens: 8, outputTokens: 4 },
});
const end = (turnId: string): EventBody => ({ kind: 'turn_ended', turnId, status: 'completed', reason: '' });

function copy(log: EventLog, at: ForkPoint) {
  const result = forkSession(log, 'source', at, 'Fork');
  if (typeof result === 'string') return result;
  const events = log.read(result.sessionId);
  const positions = new Map(events.map(({ seq }, index) => [seq, index + 1]));
  return events.map(({ seq: _seq, sessionId: _id, at: _at, ...body }) => {
    if (body.kind === 'segment_started' && body.summary) {
      return { ...body, summary: { ...body.summary, through: positions.get(body.summary.through) ?? body.summary.through } };
    }
    return body;
  });
}

it('copies the same history as full replay across the prefix limit and unrelated sequence gaps', ({ expect }) => {
  const { log, full } = fixture();
  log.append('source', [created, segment]);
  for (let index = 1; index <= 41; index++) {
    const turnId = `turn-${index}`;
    log.append('source', [start(turnId), reply(turnId), end(turnId)]);
  }
  const through = log.read('source').at(-1)?.seq ?? 0;
  log.append('other', [created, start('other'), end('other')]);
  log.append('source', [
    { ...start('compacted'), selection: { provider: 'fake', model: 'per-turn' }, persona: { id: 'source-bot', instructions: 'Stay here.' } },
    { ...segment, summary: { text: 'Summary of earlier turns.', through } },
    reply('compacted'), end('compacted'), start('last'), reply('last'), end('last'),
  ]);
  const events = log.read('source');
  for (const count of [126, 128, 129, 130]) {
    const seq = events[count - 1]?.seq ?? 0;
    if (count <= 128) expect(log.readForkPrefix('source', seq)?.events).toHaveLength(count);
    else expect(log.readForkPrefix('source', seq)).toBeNull();
    expect(copy(log, { seq })).toEqual(copy(full, { seq }));
  }
  expect(copy(log, { seq: events[128]?.seq ?? 0 })).toBe('unknown_message');
  expect(copy(log, { seq: events[127]?.seq ?? 0 })).toEqual(expect.arrayContaining([
    { ...created, title: 'Fork' },
    { ...start('compacted'), selection: { provider: 'fake', model: 'per-turn' } },
    { ...segment, summary: { text: 'Summary of earlier turns.', through: 125 } },
  ]));
});

it('replays a later approval and model override without changing an earlier text fork', ({ expect }) => {
  const { secrets, log, full } = fixture();
  const secret = 'synthetic-secret-in-first-turn';
  log.append('source', [created, segment, { ...start('early'), text: secret }, reply('early'), end('early')]);
  const point = { seq: log.read('source')[3]?.seq ?? 0 };
  const initial = copy(full, point);
  expect(copy(log, point)).toEqual(initial);
  const callId = 'confirm-call';
  const turnId = 'later';
  log.append('source', [
    { ...start(turnId), selection: { provider: 'fake', model: 'other-model' } },
    { kind: 'tool_call', turnId, callId, tool: 'synthetic-tool', input: {}, access: 'needs_approval' },
    { kind: 'waiting_approval', turnId, callId, reason: 'Confirm' },
  ]);
  expect(log.readForkPrefix('source', point.seq)).not.toBeNull();
  expect(copy(log, point)).toBe(copy(full, point));
  expect(copy(log, point)).toBe('busy');
  log.append('source', [{ kind: 'approval_decided', turnId, callId, decision: 'approve', note: '' }]);
  expect(copy(log, point)).toBe(copy(full, point));
  expect(copy(log, point)).toBe('busy');
  log.append('source', [
    { kind: 'tool_started', turnId, callId },
    { kind: 'tool_result', turnId, callId, status: 'ok', output: 'Later result' },
    end(turnId),
  ]);
  expect(copy(log, point)).toEqual(copy(full, point));
  expect(copy(log, point)).toEqual(initial);
  secrets.hide({ KEY: secret });
  const redacted = copy(log, point);
  expect(redacted).toEqual(copy(full, point));
  expect(redacted).toEqual(expect.arrayContaining([{ ...start('early'), text: '[redacted:KEY]' }]));
});

it('falls back for an extra creation record inside the copied prefix', ({ expect }) => {
  const { log, full } = fixture();
  log.append('source', [created, segment, start('early'), reply('early'), end('early')]);
  const later = { provider: 'fake', model: 'legacy-default' };
  log.append('source', [{ ...created, selection: later }, start('legacy'), end('legacy')]);
  const point = { seq: log.read('source').findLast((event) => event.kind === 'turn_started')?.seq ?? 0 };
  expect(copy(full, point)).toEqual(expect.arrayContaining([{ ...created, title: 'Fork', selection: later }]));
  expect(copy(log, point)).toEqual(copy(full, point));
  log.append('source', [
    { ...created, origin: { kind: 'trigger', jobId: 'job', source: 'test', receivedAt: '2026-01-01T00:00:00Z' } },
    start('trigger'), end('trigger'),
  ]);
  const triggerPoint = { seq: log.read('source').findLast((event) => event.kind === 'turn_started')?.seq ?? 0 };
  expect(copy(full, triggerPoint)).toBe('started_by_event');
  expect(copy(log, triggerPoint)).toBe(copy(full, triggerPoint));
});

it('preserves busy precedence when a stored assistant message has malformed content', ({ expect }) => {
  const { db, log, full } = fixture();
  log.append('source', [created, segment, start('early')]);
  const { lastInsertRowid } = db.prepare('INSERT INTO events(session_id, kind, body, created_at) VALUES (?, ?, ?, ?)').run(
    'source', 'assistant_message', JSON.stringify({ ...reply('early'), content: null }), '2026-01-01T00:00:00Z',
  );
  log.append('source', [end('early'), start('active')]);
  const point = { seq: Number(lastInsertRowid) };
  expect(copy(full, point)).toBe('busy');
  expect(copy(log, point)).toBe(copy(full, point));
});

it('preserves replay errors for an orphaned approval before the fork point', ({ expect }) => {
  const { log, full } = fixture();
  log.append('source', [
    created, segment, start('early'),
    { kind: 'waiting_approval', turnId: 'early', callId: 'missing', reason: 'Confirm' },
    reply('early'), end('early'),
  ]);
  const point = { seq: log.read('source')[4]?.seq ?? 0 };
  for (const reader of [full, log]) {
    expect(() => copy(reader, point)).toThrow('event log refers to unknown call missing');
  }
});
