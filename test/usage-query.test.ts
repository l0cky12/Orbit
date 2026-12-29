import Database from 'better-sqlite3';
import { it } from 'vitest';
import { SCHEMA } from '../src/db.js';
import { Secrets } from '../src/secrets.js';
import { UsageHistory } from '../src/usage.js';

it('attributes a long window by sequence with bounded turn queries, even when the clock moves back', ({ expect, onTestFinished }) => {
  const reads: string[] = [];
  const db = new Database(':memory:', { verbose: sql => { if (String(sql).trimStart().startsWith('SELECT')) reads.push(String(sql)); } });
  onTestFinished(() => { db.close(); });
  db.exec(SCHEMA);
  const write = db.prepare("INSERT INTO events (session_id, kind, body, created_at) VALUES ('chat', ?, ?, ?)");
  const start = '2030-01-01T00:00:00.000Z';
  const end = '2030-01-02T00:00:00.000Z';
  const earlier = '2029-12-31T23:59:59.000Z';
  write.run('session_created', JSON.stringify({ origin: { kind: 'chat' } }), earlier);
  for (let i = 0; i < 10; i++) {
    const at = `2030-01-01T0${9 - i}:00:00.000Z`;
    write.run('turn_started', JSON.stringify({ turnId: String(i), persona: { id: 'bot' + i } }), i === 0 ? earlier : at);
    const body = JSON.stringify({ usage: { contextTokens: i, outputTokens: 1 }, provider: 'fake' });
    for (let n = 0; n < 500; n++) write.run('assistant_message', body, at);
  }
  const history = new UsageHistory(db, new Secrets({}));
  reads.length = 0;
  const calls = history.calls({ start, end });
  expect(calls).toHaveLength(5000);
  expect(calls.reduce((n, c) => n + (c.tokens ?? 0), 0)).toBe(27_500);
  expect(calls.every((c, i) => c.botId === 'bot' + (9 - Math.floor(i / 500)) && c.source === 'you')).toBe(true);
  expect(reads.length).toBeLessThan(50);
});
