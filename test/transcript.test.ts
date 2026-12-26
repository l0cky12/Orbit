import { it, vi } from 'vitest';
import { openDatabase } from '../src/db.js';
import { EventLog, type EventBody } from '../src/events.js';
import { transcriptLines } from '../src/multi-agent/transcript.js';
import { Secrets } from '../src/secrets.js';

const assistant = (text: string): EventBody => ({
  kind: 'assistant_message', turnId: 'turn', content: [{ type: 'thinking', thinking: 'private' }, { type: 'text', text }],
  stopReason: 'end_turn', usage: { contextTokens: 1, outputTokens: 1 }, model: 'fake',
});

it('reads only the target tail and applies current secrets before masking and clipping', ({ expect, onTestFinished }) => {
  const db = openDatabase(':memory:');
  onTestFinished(() => { db.close(); });
  const secrets = new Secrets({});
  const log = new EventLog(db, secrets);
  const full = vi.spyOn(log, 'read');
  log.append('target', Array.from({ length: 20 }, () => assistant('older')));
  log.append('target', [
    { kind: 'turn_started', turnId: 'turn', text: '  ', context: 'private', from: { kind: 'teammate', id: 'a', name: 'sk-ant-****wxyz' } },
    assistant('  current-secret sk-ant-api03...wxyz ' + '😀'.repeat(800)),
    assistant(' \t\n '),
    { kind: 'turn_steered', turnId: 'turn', text: 'private' },
  ]);
  log.append('other', [assistant('other session')]);
  secrets.hide({ TOKEN: 'current-secret' });
  const lines = transcriptLines(log, 'target', 'Bot', 2);
  expect(full).not.toHaveBeenCalled();
  expect(lines.map((line) => JSON.parse(line))).toMatchObject([
    { who: 'teammate [removed]', text: '  ' },
    { who: 'Bot', text: ('[removed] [removed] ' + '😀'.repeat(800)).slice(0, 1500) + ' [cut]' },
  ]);
});

it('matches full history across hidden entries, split tool calls and orphan results', ({ expect, onTestFinished }) => {
  const db = openDatabase(':memory:');
  onTestFinished(() => { db.close(); });
  const log = new EventLog(db, new Secrets({}));
  const read = (limit: number) => transcriptLines(log, 'target', 'Bot', limit);
  expect(read(2)).toEqual([]);
  log.append('target', [
    assistant('  first  '),
    { kind: 'tool_call', turnId: 'turn', callId: 'call', tool: 'lookup', input: 'private', access: 'safe' },
    ...Array.from({ length: 40 }, () => assistant('   ')),
    { kind: 'tool_result', turnId: 'turn', callId: 'call', status: 'ok', output: 'private' },
    { kind: 'tool_result', turnId: 'turn', callId: 'orphan', status: 'denied', output: 'private' },
  ]);
  const all = read(100);
  expect(all.map((line) => JSON.parse(line).text)).toEqual(['first', 'used lookup: ok', 'used a tool: denied']);
  for (const limit of [1, 2, 3, 4, 30]) expect(read(limit)).toEqual(all.slice(-limit));
  log.append('target', Array.from({ length: 12 }, () => assistant(' \n ')));
  expect(read(2)).toEqual(all.slice(-2));
});
