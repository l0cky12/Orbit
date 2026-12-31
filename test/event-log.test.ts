import { recentDialogue } from '../src/session.js';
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

it('shares only redacted plain dialogue from the same bot and provider account', ({ expect, onTestFinished }) => {
  const db = openDatabase(':memory:');
  onTestFinished(() => { db.close(); });
  const secrets = new Secrets({});
  const log = new EventLog(db, secrets);
  const origin = { kind: 'task', parentSessionId: 'chat', original: 'new', botId: 'bot' } as const;
  const add = (turnId: string, provider: string, account: string, botId = 'bot') => {
    log.append(turnId, [
      { kind: 'session_created', title: '', origin: { ...origin, original: turnId, botId }, selection: { provider, account } },
      { kind: 'turn_started', turnId, text: turnId, context: 'hidden', userStarted: true },
      { kind: 'assistant_message', turnId, provider, model: 'fake', stopReason: 'end_turn', usage: { contextTokens: 1, outputTokens: 1 },
        content: [{ type: 'thinking', thinking: 'private' }, { type: 'text', text: 'current-secret ' + '😀'.repeat(800) }] },
      { kind: 'turn_ended', turnId, status: 'completed', reason: '' },
    ]);
  };
  add('included', 'fake', 'primary');
  for (const [turnId, account] of [['stood-in', 'primary'], ['stood-in-elsewhere', 'other']] as const) {
    log.append(turnId, [
      { kind: 'session_created', title: '', origin: { ...origin, original: turnId } },
      { kind: 'turn_started', turnId, text: turnId, context: '', userStarted: true },
      { kind: 'limit_reached', turnId, limit: { kind: 'bot', tokens: 1 }, model: 'local', instead: { provider: 'fake', account } },
      { kind: 'assistant_message', turnId, provider: 'ollama', model: 'local', stopReason: 'end_turn', usage: { contextTokens: 1, outputTokens: 1 }, content: [{ type: 'text', text: 'from here' }] },
      { kind: 'turn_ended', turnId, status: 'completed', reason: '' },
    ]);
  }
  add('another-bot', 'fake', 'primary', 'other');
  add('another-account', 'fake', 'other');
  add('another-provider', 'elsewhere', 'primary');
  secrets.hide({ TOKEN: 'current-secret' });
  const events = log.recentChat(origin, 100);
  const messages = recentDialogue(events, { provider: 'fake', account: 'primary' });
  expect(messages).toEqual([
    { role: 'user', content: [{ type: 'text', text: 'included' }] },
    { role: 'assistant', content: [{ type: 'text', text: '[redacted:TOKEN] ' + '😀'.repeat(145) + '…' }] },
    { role: 'user', content: [{ type: 'text', text: 'stood-in' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'from here' }] },
  ]);
  const asked = recentDialogue(events, null).flatMap(({ role, content }) => (role === 'user' ? content : []));
  expect(asked).toEqual(['included', 'stood-in', 'stood-in-elsewhere', 'another-account', 'another-provider'].map((text) => ({ type: 'text', text })));
});
