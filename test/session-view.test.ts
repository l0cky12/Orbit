import { join } from 'node:path';
import { it } from 'vitest';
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

it('reads only the redacted boundaries for finished views and the full history for uncertain or open views', ({ expect }) => {
  const db = closeLater(openDatabase(join(makeHome().path, 'agentd.sqlite')));
  const writer = new EventLog(db, new Secrets({}));
  const log = new EventLog(db, new Secrets({ KEY: 'secret-value' }));
  expect(log.readForView('s')).toEqual([]);
  writer.append('s', [created]);
  expect(log.readForView('s')).toEqual(log.read('s'));
  writer.append('s', [started, ended]);
  const history = log.read('s');
  expect(log.readForView('s')).toEqual([history[0], history[2]]);
  expect(history[0]?.kind === 'session_created' && history[0].title).toBe('Report [redacted:KEY]');
  writer.append('s', [{ ...started, turnId: 'next' }]);
  expect(log.readForView('s')).toEqual(log.read('s'));
  writer.append('legacy', [started, { kind: 'request_rejected', turnId: 'first' }, ended]);
  expect(log.readForView('legacy')).toEqual(log.read('legacy'));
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
