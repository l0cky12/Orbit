import { it } from 'vitest';
import { openDatabase } from '../src/db.js';
import { EventLog } from '../src/events.js';
import { Secrets } from '../src/secrets.js';

it('applies current redaction to repeated strings, including nested keys', ({ expect, onTestFinished }) => {
  const db = openDatabase(':memory:');
  onTestFinished(() => { db.close(); });
  const secrets = new Secrets({});
  const log = new EventLog(db, secrets);
  const insert = db.prepare('INSERT INTO events (session_id, kind, body, created_at) VALUES (?, ?, ?, ?)');
  insert.run('session', 'tool_call', JSON.stringify({
    kind: 'tool_call',
    turnId: 'turn', callId: 'call', tool: 'lookup', access: 'safe',
    input: { nested: [{ 'current-secret': 'current-secret' }] },
  }), 'now');
  log.append('session', [{
    kind: 'assistant_message', turnId: 'turn', content: [
      { type: 'thinking', thinking: 'private', signature: 'signed' },
      { type: 'text', text: 'reply' },
    ],
    stopReason: 'end_turn', usage: { contextTokens: 1, outputTokens: 1 }, model: 'fake',
  }]);
  expect(log.read('session')[0]).toMatchObject({ input: { nested: [{ 'current-secret': 'current-secret' }] } });
  expect(log.read('session')[1]).toMatchObject({ content: [{ signature: 'signed' }, { text: 'reply' }] });

  secrets.hide({ TOKEN: 'current-secret' });
  const events = log.read('session');
  expect(events[0]).toMatchObject({ input: { nested: [{ '[redacted:TOKEN]': '[redacted:TOKEN]' }] } });
  expect(events[1]).toMatchObject({ content: [{ type: 'text', text: 'reply' }] });
  expect(log.read('session', 1)).toMatchObject([{ content: [{ signature: 'signed' }, { text: 'reply' }] }]);
});
