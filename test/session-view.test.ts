import { join } from 'node:path';
import { it, vi } from 'vitest';
import { openDatabase } from '../src/db.js';
import type { SessionView } from '../src/engine.js';
import { EventLog, type EventBody } from '../src/events.js';
import { Secrets } from '../src/secrets.js';
import { closeLater, makeHome, startInProcess } from './helpers.js';

const origin = { kind: 'cron', jobId: 'daily', scheduledFor: '2026-01-01T00:00:00Z' } as const;
const selection = { provider: 'fake', model: 'default' };
const created: EventBody = { kind: 'session_created', title: 'Report secret-value', origin, selection };
const started: EventBody = { kind: 'turn_started', turnId: 'first', text: 'hello', context: '', selection: { provider: 'override' } };
const ended: EventBody = { kind: 'turn_ended', turnId: 'first', status: 'completed', reason: '' };

it('reads the redacted boundaries and open suffix, falling back without a reliable boundary', ({ expect }) => {
  const db = closeLater(openDatabase(join(makeHome().path, 'agentd.sqlite')));
  const writer = new EventLog(db, new Secrets({}));
  const log = new EventLog(db, new Secrets({ KEY: 'secret-value' }));
  expect(log.readForView('s')).toEqual([]);
  writer.append('s', [created]);
  expect(log.readForView('s')).toEqual(log.read('s'));
  writer.append('s', [started]);
  expect(log.readForView('s')).toEqual(log.read('s'));
  writer.append('s', [ended]);
  const history = log.read('s');
  expect(log.readForView('s')).toEqual([history[0], history[2]]);
  expect(history[0]?.kind === 'session_created' && history[0].title).toBe('Report [redacted:KEY]');
  writer.append('s', [{ ...started, turnId: 'next' }]);
  expect(log.readForView('s')).toEqual([history[0], ...log.read('s', 2)]);
  writer.append('legacy', [started, { kind: 'request_rejected', turnId: 'first' }, ended]);
  expect(log.readForView('legacy')).toEqual(log.read('legacy'));
  // The fallback hands over the whole log it read. The suffix path reads no more than it returns.
  const whole = vi.fn();
  log.readForView('legacy', whole);
  expect(whole).toHaveBeenCalledExactlyOnceWith(log.read('legacy'));
  whole.mockClear();
  log.readForView('s', whole);
  expect(whole).not.toHaveBeenCalled();
});

it('keeps session selection, latest outcome and pending approvals across idle and active views', async ({ expect }) => {
  const home = makeHome({}, { KEY: 'secret-value' });
  const { api } = await startInProcess(home);
  const log = new EventLog(closeLater(openDatabase(join(home.path, 'agentd.sqlite'))), new Secrets({}));
  const view = () => api.call<SessionView>('GET', '/v1/sessions/s');
  log.append('s', [created, started, ended]);
  const idle = { id: 's', title: 'Report [redacted:KEY]', origin, selection, status: 'idle', approvals: [] };
  expect(await view()).toEqual({ ...idle, lastSeq: 3, lastTurn: { turnId: 'first', status: 'completed', reason: '' } });
  const lastTurn = { turnId: 'second', status: 'failed', reason: 'secret-value' } as const;
  log.append('s', [{ ...started, turnId: 'second' }, { kind: 'turn_ended', ...lastTurn }]);
  const failed = { ...lastTurn, reason: '[redacted:KEY]' };
  expect(await view()).toEqual({ ...idle, lastSeq: 5, lastTurn: failed });
  const turnId = 'third';
  log.append('s', [{ ...started, turnId }]);
  expect(await view()).toEqual({ ...idle, status: 'running', lastSeq: 6, lastTurn: failed });
  const call = { callId: 'call', tool: 'run_command', input: {} };
  log.append('s', [
    { kind: 'tool_call', turnId, ...call, access: 'needs_approval' },
    { kind: 'waiting_approval', turnId, callId: call.callId, reason: 'confirm' },
  ]);
  expect(await view()).toEqual({
    ...idle, status: 'waiting_approval', lastSeq: 8, lastTurn: failed, approvals: [{ sessionId: 's', ...call, reason: 'confirm' }],
  });
  log.append('s', [{ kind: 'turn_ended', turnId, status: 'cancelled', reason: 'stopped' }]);
  expect(await view()).toEqual({ ...idle, lastSeq: 9, lastTurn: { turnId, status: 'cancelled', reason: 'stopped' } });
});

it('keeps the full read for ambiguous boundaries and malformed open turns', ({ expect }) => {
  const db = closeLater(openDatabase(join(makeHome().path, 'agentd.sqlite')));
  const log = new EventLog(db, new Secrets({}));
  const next = { ...started, turnId: 'next' };
  const cases: EventBody[][] = [
    [{ kind: 'request_rejected', turnId: 'first' }],
    [next, { ...started, turnId: 'another' }],
    [next, { kind: 'turn_steered', turnId: 'other', text: 'wrong turn' }],
    [next, created],
  ];
  for (const [index, suffix] of cases.entries()) {
    const id = String(index);
    log.append(id, [created, started, ended, ...suffix]);
    expect(log.readForView(id)).toEqual(log.read(id));
  }
  log.append('broken', [created, started]);
  db.prepare('INSERT INTO events(session_id, kind, body, created_at) VALUES (?, ?, ?, ?)')
    .run('broken', 'turn_ended', JSON.stringify({ kind: 'request_rejected', turnId: 'first' }), 'now');
  log.append('broken', [next]);
  expect(log.readForView('broken')).toEqual(log.read('broken'));
});

it('preserves chat metadata, cancellation and live redaction through tool approval and completion', async ({ expect }) => {
  const home = makeHome({}, { KEY: 'secret-value' });
  const { api } = await startInProcess(home);
  const db = closeLater(openDatabase(join(home.path, 'agentd.sqlite')));
  const log = new EventLog(db, new Secrets({}));
  const sessionId = 'chat';
  const turnId = 'open';
  const callId = 'tool';
  log.append(sessionId, [
    { ...created, title: 'Chat secret-value', origin: { kind: 'chat' } },
    started,
    ended,
    { ...started, turnId: 'cancel' },
    { ...ended, turnId: 'cancel', status: 'cancelled', reason: 'secret-value' },
    { ...started, turnId },
    { kind: 'segment_started', system: '', tools: [], summary: null },
    { kind: 'tool_call', turnId, callId, tool: 'run_command', input: { arg: 'secret-value' }, access: 'needs_approval' },
    { kind: 'waiting_approval', turnId, callId, reason: 'confirm secret-value' },
  ]);
  const view = () => api.call<SessionView>('GET', '/v1/sessions/' + sessionId);
  const metadata = {
    id: sessionId, title: 'Chat [redacted:KEY]', origin: { kind: 'chat' }, selection,
    lastTurn: { turnId: 'cancel', status: 'cancelled', reason: '[redacted:KEY]' },
  };
  expect(log.readForView(sessionId)).toHaveLength(6);
  expect(await view()).toEqual({
    ...metadata, lastSeq: 9, status: 'waiting_approval',
    approvals: [{ sessionId, callId, tool: 'run_command', input: { arg: '[redacted:KEY]' }, reason: 'confirm [redacted:KEY]' }],
  });
  log.append(sessionId, [{ kind: 'approval_decided', turnId, callId, decision: 'approve', note: '' }]);
  expect(await view()).toEqual({ ...metadata, lastSeq: 10, status: 'running', approvals: [] });
  log.append(sessionId, [
    { kind: 'tool_started', turnId, callId },
    { kind: 'tool_result', turnId, callId, status: 'ok', output: 'done' },
  ]);
  expect(await view()).toEqual({ ...metadata, lastSeq: 12, status: 'running', approvals: [] });
});
