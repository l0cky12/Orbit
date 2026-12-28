import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../src/db.js';
import { EventLog, type EventBody } from '../src/events.js';
import { Secrets } from '../src/secrets.js';
import type { SubagentView } from '../src/multi-agent/subagents.js';
import { closeLater, makeHome, Session, startInProcess } from './helpers.js';

const turnId = 'open';
const write = (n: number) => ({ callId: `write-${n}`, input: { path: `${n}.txt`, content: 'note' } });

function openTurn(): EventBody[] {
  const waiting = [write(1), write(2)];
  return [
    { kind: 'turn_started', turnId, text: 'Review the files', context: '' },
    { kind: 'segment_started', system: '', tools: [], summary: null },
    { kind: 'assistant_message', turnId, model: 'fake', usage: { contextTokens: 0, outputTokens: 1 }, stopReason: 'tool_use', content: [{ type: 'tool_use', name: 'read_file', id: 'read', input: { path: 'a.txt' } }] },
    { kind: 'tool_call', turnId, tool: 'read_file', callId: 'read', input: { path: 'a.txt' }, access: 'safe' },
    { kind: 'tool_started', turnId, callId: 'read' },
    { kind: 'tool_result', turnId, callId: 'read', status: 'ok', output: 'contents' },
    { kind: 'assistant_message', turnId, model: 'fake', usage: { contextTokens: 1, outputTokens: 1 }, stopReason: 'tool_use', content: waiting.map(({ callId, input }) => ({ type: 'tool_use', name: 'write_file', id: callId, input })) },
    ...waiting.flatMap<EventBody>(({ callId, input }) => [
      { kind: 'tool_call', turnId, tool: 'write_file', callId, input, access: 'needs_approval' },
      { kind: 'waiting_approval', turnId, callId, reason: 'Please approve' },
    ]),
  ];
}

const finishedTurn: EventBody[] = [
  { kind: 'turn_started', turnId: 'past', text: 'Look for the files', context: '' },
  { kind: 'segment_started', system: '', tools: [], summary: null },
  { kind: 'assistant_message', turnId: 'past', model: 'fake', usage: { contextTokens: 1, outputTokens: 1 }, stopReason: 'end_turn', content: [{ type: 'text', text: 'They exist' }] },
  { kind: 'turn_ended', turnId: 'past', status: 'completed', reason: '' },
];

async function seededWorker(earlierTurns: boolean) {
  const home = makeHome();
  const { api } = await startInProcess(home);
  const log = new EventLog(closeLater(openDatabase(join(home.path, 'agentd.sqlite'))), new Secrets({}));
  const sessionId = 'worker-session';
  log.append(sessionId, [
    { kind: 'session_created', title: 'Worker: Review', origin: { kind: 'subagent', parentSessionId: 'parent' } },
    ...(earlierTurns ? finishedTurn : []),
    ...openTurn(),
  ]);
  const db = closeLater(openDatabase(join(home.path, 'agentd.sqlite')));
  db.prepare('INSERT INTO subagents(id, parent_session, call_id, session_id, title, chain_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('worker', 'parent', 'spawn', sessionId, 'Review', 'chain', '2026-02-10T22:05:00.000Z');
  const list = async () => (await api.call<{ subagents: SubagentView[] }>('GET', '/v1/subagents?session=parent')).subagents;
  return { api, sessionId, list };
}

describe('refreshing the worker list', () => {
  it.each([
    ['a first turn', false],
    ['earlier turns', true],
  ])('reads a worker with %s once and shows its current activity and approvals', async (_, earlierTurns) => {
    const { api, sessionId, list } = await seededWorker(earlierTurns);
    const read = vi.spyOn(EventLog.prototype, 'read');
    const readsOf = () => read.mock.calls.filter(([id]) => id === sessionId).length;
    const approval = ({ callId, input }: ReturnType<typeof write>) => ({ sessionId, callId, tool: 'write_file', input, reason: 'Please approve' });
    try {
      const [first] = await list();
      expect(first).toMatchObject({ id: 'worker', status: 'running', activity: 'Using write_file', approvals: [approval(write(1)), approval(write(2))] });
      expect(readsOf()).toBe(1);

      // decideNext waits until the engine has run the approved call and stopped on the next one.
      await new Session(api, sessionId).decideNext('approve');
      read.mockClear();
      const [second] = await list();
      expect(second?.approvals).toEqual([approval(write(2))]);
      expect(second?.activity).toBe('Using write_file');
      expect(readsOf()).toBe(1);
    } finally {
      read.mockRestore();
    }
  });
});
