import Database from 'better-sqlite3';
import { it } from 'vitest';
import { Inbox } from '../src/multi-agent/inbox.js';
import { createTables } from '../src/multi-agent/schema.js';
import { Secrets } from '../src/secrets.js';

it('wakes sessions by first pending wake and settles running items in global insertion order', ({ expect, onTestFinished }) => {
  const db = new Database(':memory:');
  onTestFinished(() => { db.close(); });
  createTables(db);
  const inbox = new Inbox(db, new Secrets({}));
  const put = (sessionId: string, text: string, wakes = true) =>
    inbox.put({ sessionId, text, wakes, kind: 'teammate', dedupeKey: text, chainId: 'chain' });

  put('a', 'finished');
  inbox.finish(inbox.nextWake('a')!.id);
  put('a', 'quiet', false);
  put('z', 'first');
  put('a', 'second');
  put('z', 'third');
  expect(inbox.sessionsToWake()).toEqual(['z', 'a']);
  const first = inbox.nextWake('z')!;
  expect(first.text).toBe('first');
  inbox.start(first.id);
  expect(inbox.sessionsToWake()).toEqual(['a', 'z']);
  inbox.start(inbox.nextWake('a')!.id);
  expect(inbox.running().map(({ text }) => text)).toEqual(['first', 'second']);
  expect(inbox.nextWake('z')?.text).toBe('third');
  expect(inbox.isWaiting('a')).toBe(false);
  expect(inbox.takeQueued('a', 'turn').map(({ text }) => text)).toEqual(['quiet']);
  expect(inbox.takeQueued('a', 'turn')).toEqual([]);
  expect(inbox.sessionsToWake()).toEqual(['z']);
});

it('uses the open inbox index for polling and reconciliation', ({ expect, onTestFinished }) => {
  const queries: string[] = [];
  const db = new Database(':memory:', { verbose: (sql) => queries.push(String(sql)) });
  onTestFinished(() => { db.close(); });
  createTables(db);
  const inbox = new Inbox(db, new Secrets({}));
  queries.length = 0;
  inbox.isWaiting('seat');
  inbox.sessionsToWake();
  inbox.running();
  expect(queries).toHaveLength(3);
  for (const sql of [...queries]) {
    const plan = db.prepare<[], { detail: string }>('EXPLAIN QUERY PLAN ' + sql).all();
    expect(plan.some(({ detail }) => detail.includes('open_agent_inbox')), sql).toBe(true);
  }
});

it('takes only non-waking teammate messages from a topic’s parent in the turn transaction', ({ expect, onTestFinished }) => {
  const db = new Database(':memory:');
  onTestFinished(() => { db.close(); });
  createTables(db);
  const inbox = new Inbox(db, new Secrets({}));
  const put = (sessionId: string, kind: 'teammate' | 'room' | 'subagent', text: string, wakes = false) =>
    inbox.put({ sessionId, text, wakes, kind, dedupeKey: text, chainId: 'chain' });
  put('parent', 'teammate', 'queued');
  put('parent', 'teammate', 'priority', true);
  put('parent', 'subagent', 'worker');
  put('parent', 'room', 'room');
  put('topic', 'subagent', 'local');
  const take = () => inbox.takeQueued('topic', 'first', 'parent').map(i => i.text);
  expect(db.transaction(() => {
    const claimed = take();
    if (claimed.length) throw new Error('turn rolled back');
  })).toThrow('turn rolled back');
  expect(take()).toEqual(['local', 'queued']);
  expect(inbox.takeQueued('another', 'second', 'parent')).toEqual([]);
  expect(inbox.nextWake('parent')?.text).toBe('priority');
  expect(inbox.takeQueued('parent', 'third').map(i => i.text)).toEqual(['worker', 'room']);
});

it('delivers parent mail once to the first eligible reader across retries', ({ expect, onTestFinished }) => {
  const db = new Database(':memory:');
  onTestFinished(() => { db.close(); });
  createTables(db);
  const inbox = new Inbox(db, new Secrets({}));
  for (const first of ['topic', 'sibling', 'parent']) {
    for (const kind of ['teammate', 'room', 'subagent'] as const) {
      const text = first + kind;
      const put = () => inbox.put({ sessionId: 'parent', text, kind, wakes: false, chainId: text, dedupeKey: text });
      const readers = [first, 'topic', 'sibling', 'parent'];
      const deliveries = readers.flatMap(reader => {
        put();
        return inbox.takeQueued(reader, text + reader, reader === 'parent' ? undefined : 'parent').map(item => [reader, item.text]);
      });
      expect(deliveries).toEqual([[kind === 'teammate' ? first : 'parent', text]]);
    }
  }
});
