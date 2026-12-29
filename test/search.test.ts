import { join } from 'node:path';
import { describe, it } from 'vitest';
import type { ApiClient } from '../src/client.js';
import { openDatabase, type Db } from '../src/db.js';
import { EventLog, type EventBody } from '../src/events.js';
import { MessageSearch, type MessageHit } from '../src/search.js';
import { Secrets } from '../src/secrets.js';
import { makeHome, onFileFinished, Session, startInProcess } from './helpers.js';

const databasePath = () => join(makeHome().path, 'agentd.sqlite');

function open(path = databasePath(), secrets = new Secrets({})) {
  const db = openDatabase(path);
  onFileFinished(async () => void db.close());
  const log = new EventLog(db, secrets);
  const search = new MessageSearch(db, secrets);
  return { db, log, find: (query: string, sessions?: string[], limit = 20) => search.find({ query, sessions, limit }) };
}

let turns = 0;
const asked = (text: string): EventBody => ({ kind: 'turn_started', turnId: `turn-${turns++}`, text, context: '' });
const answered = (...texts: string[]): EventBody => ({
  kind: 'assistant_message',
  turnId: `turn-${turns}`,
  content: [{ type: 'thinking', thinking: 'secretly pondering' }, ...texts.map((text) => ({ type: 'text' as const, text }))],
  stopReason: 'end_turn',
  usage: { contextTokens: 1, outputTokens: 1 },
  model: 'fake',
});
const created = (title: string): EventBody => ({ kind: 'session_created', title, origin: { kind: 'chat' } });

const seqs = ({ hits }: { hits: MessageHit[] }) => hits.map(({ seq }) => seq);
const texts = ({ hits }: { hits: MessageHit[] }) => hits.map(({ snippet }) => snippet.join(''));

function forget(db: Db, sessionId: string) {
  db.exec('DROP TRIGGER events_no_delete');
  db.prepare('DELETE FROM events WHERE session_id = ?').run(sessionId);
}

describe('message search', () => {
  it('finds a word in both sides of several conversations', ({ expect }) => {
    const { log, find } = open();
    log.append('a', [created('Harbor'), asked('When is the tide high?'), answered('The tide peaks at noon.', 'Bring boots.')]);
    log.append('b', [created('Garden'), asked('Plant the beans'), answered('Done, at low tide.')]);
    const { hits, total } = find('TIDE');
    expect(total).toBe(3);
    expect(hits.map(({ sessionId, title, role }) => [sessionId, title, role]).sort()).toEqual([
      ['a', 'Harbor', 'assistant'],
      ['a', 'Harbor', 'user'],
      ['b', 'Garden', 'assistant'],
    ]);
    expect(find('boots').total).toBe(1);
    expect(find('pondering').total).toBe(0);
  });

  it('ranks the closest message first and marks the words in its snippet', ({ expect }) => {
    const { log, find } = open();
    log.append('a', [created('Ranks'), asked(`${'filler '.repeat(60)}tide ${'filler '.repeat(60)}`), asked('tide, tide and tide')]);
    const { hits } = find('tide');
    expect(hits.map(({ snippet }) => snippet)).toEqual([
      ['', 'tide', ', ', 'tide', ' and ', 'tide', ''],
      [expect.stringMatching(/^…(filler )+$/), 'tide', expect.stringMatching(/^( filler)+…$/)],
    ]);
    expect(hits[0]?.rank).toBeLessThan(hits[1]?.rank ?? 0);
  });

  it('needs every word, from its beginning, in any order and without accents', ({ expect }) => {
    const { log, find } = open();
    log.append('a', [created('Words'), asked('Café deployment plan'), asked('A plan for lunch')]);
    expect(texts(find('plan dep'))).toEqual(['Café deployment plan']);
    expect(find('cafe').total).toBe(1);
    expect(find('ployment').total).toBe(0);
  });

  it('follows new messages and counts past the limit', ({ expect }) => {
    const { log, find } = open();
    log.append('a', [created('Growing')]);
    expect(find('tide')).toEqual({ hits: [], total: 0 });
    log.append('a', [asked('tide one'), asked('tide two'), asked('tide three')]);
    expect(find('tide', undefined, 2).hits).toHaveLength(2);
    expect(find('tide', undefined, 2).total).toBe(3);
    expect(find('tide', undefined, 0)).toEqual({ hits: [], total: 3 });
  });

  it('counts only safe matches and breaks rank ties by newest sequence before taking snippets', ({ expect }) => {
    const secrets = new Secrets({});
    const { log, find } = open(databasePath(), secrets);
    log.append('a', [created('Project hidden-title'), asked('low tide')]);
    log.append('b', [created('Other'), asked('low tide')]);
    log.append('a', [answered('low tide'), asked('tide hidden-value'), asked('low tide'), asked('tide hidden-value')]);
    const before = find('tid', ['a']);
    secrets.hide({ TITLE: 'hidden-title', VALUE: 'hidden-value' });
    const safe = before.hits.filter((hit) => hit.snippet.join('') === 'low tide');
    expect(safe).toHaveLength(3);
    expect(safe.map(({ seq }) => seq)).toEqual([7, 5, 2]);
    expect(safe[0]?.rank).toBe(safe[2]?.rank);
    const limited = find('tid', ['a'], 2);
    expect(limited).toEqual({
      total: 3,
      hits: safe.slice(0, 2).map((hit) => ({ ...hit, title: 'Project [redacted:TITLE]', snippet: ['low ', 'tide', ''] })),
    });
    expect(find('tid', ['missing', 'a', 'a'], 2)).toEqual(limited);
    expect(find('tid', ['missing'])).toEqual({ hits: [], total: 0 });
  });

  it('drops a deleted conversation and keeps the index whole', ({ expect }) => {
    const { db, log, find } = open();
    log.append('a', [created('Gone'), asked('tide'), answered('tide', 'again')]);
    log.append('b', [created('Kept'), asked('tide')]);
    forget(db, 'a');
    expect(find('tide').hits.map(({ sessionId }) => sessionId)).toEqual(['b']);
    expect(find('again').total).toBe(0);
    expect(db.prepare('SELECT count(*) FROM message_index').pluck().get()).toBe(1);
    expect(() => db.exec(`INSERT INTO message_index (message_index, rank) VALUES ('integrity-check', 1)`)).not.toThrow();
  });

  it('leaves out a reset conversation when the caller names the current ones', ({ expect }) => {
    const { log, find } = open();
    log.append('before-reset', [created('Pip'), asked('tide')]);
    log.append('after-reset', [created('Pip'), asked('tide')]);
    expect(find('tide', ['after-reset']).hits.map(({ sessionId }) => sessionId)).toEqual(['after-reset']);
    expect(find('tide', ['after-reset']).total).toBe(1);
    expect(find('tide', []).total).toBe(0);
  });

  it.for(['"', '""', '*', 'tide"', 'tide OR', 'NOT tide', 'tide AND (', 'text:tide', '^tide', 'tide -low', 'NEAR(tide low, 2)', '{text} : tide', "tide'; DROP TABLE events; --", 'tide\0low', 'tide '.repeat(400)])(
    'reads %j as words, not as a query',
    (query, { expect }) => {
      const { log, find } = open();
      log.append('a', [created('Syntax'), asked('low tide')]);
      expect(() => find(query)).not.toThrow();
      expect(find('tide').total).toBe(1);
    },
  );

  it('gives no operator a meaning', ({ expect }) => {
    const { log, find } = open();
    log.append('a', [created('Syntax'), asked('low tide'), asked('lunch'), asked('tide or lunch, not both')]);
    expect(texts(find('tide OR lunch'))).toEqual(['tide or lunch, not both']);
    expect(texts(find('tide NOT'))).toEqual(['tide or lunch, not both']);
    expect(texts(find('"low tide" ***'))).toEqual(['low tide']);
  });

  it('does not find a message with a secret that was added later', ({ expect }) => {
    const path = databasePath();
    open(path).log.append('a', [created('Secrets'), asked('the phrase is alpha bravo charlie'), asked('the phrase is safe')]);
    const secrets = new Secrets({});
    const { find } = open(path, secrets);
    expect(find('bravo').total).toBe(1);
    secrets.hide({ PHRASE: 'alpha bravo charlie' });
    expect(find('bravo')).toEqual({ hits: [], total: 0 });
    expect(find('phrase').total).toBe(1);
    expect(texts(find('phrase'))).toEqual(['the phrase is safe']);
  });
});

describe('the search migration', () => {
  it('indexes the messages of an existing database', ({ expect }) => {
    const path = databasePath();
    const old = openDatabase(path);
    old.exec(`
      DROP TABLE routine_alerts; ALTER TABLE routine_runs DROP COLUMN alert_generation;
      DROP TRIGGER index_new_message; DROP TRIGGER forget_deleted_message; DROP TABLE message_index; DROP VIEW messages;
      DROP TABLE skill_decisions; DROP TABLE dictionary_words; DROP TABLE trigger_events; DROP TABLE trigger_seen; DROP TABLE trigger_polls;
      DROP TRIGGER call_created; ALTER TABLE chat_tasks DROP COLUMN call;
      PRAGMA user_version = 2;
    `);
    new EventLog(old, new Secrets({})).append('a', [created('Old'), asked('an old tide'), answered('an old answer')]);
    old.close();
    const { log, find } = open(path);
    expect(seqs(find('old'))).toHaveLength(2);
    log.append('a', [asked('a new tide')]);
    expect(find('tide').total).toBe(2);
    expect(open(path).find('tide').total).toBe(2);
  });
});

describe('GET /v1/search', () => {
  const search = (api: ApiClient, filter: string) => api.call<{ hits: MessageHit[]; total: number }>('GET', `/v1/search?${filter}`);

  it('answers with the conversation, the message, a snippet and a rank', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const [one, two] = [await Session.create(api), await Session.create(api)];
    await one.send('Where is the lighthouse?');
    await two.send('The lighthouse is closed');
    const { hits, total } = await search(api, 'query=lighthouse');
    expect(total).toBe(2);
    expect(hits.map(({ sessionId }) => sessionId).sort()).toEqual([one.id, two.id].sort());
    const asked = (await one.events()).find(({ kind }) => kind === 'turn_started');
    expect((await search(api, `query=light&session=${one.id}`)).hits).toEqual([
      { sessionId: one.id, title: expect.any(String), seq: asked?.seq, role: 'user', at: asked?.at, snippet: ['Where is the ', 'lighthouse', '?'], rank: expect.any(Number) },
    ]);
  });

  it('refuses a request without a query or with a bad limit', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    for (const filter of ['', 'query=a&limit=0', 'query=a&limit=101', `query=${'a'.repeat(501)}`]) await expect(search(api, filter)).rejects.toThrow(/^400: /);
    expect(await search(api, 'query=')).toEqual({ hits: [], total: 0 });
  });
});
