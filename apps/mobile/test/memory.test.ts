import { expect, test } from 'vitest';
import { DaemonClient } from '../src/api/client';
import type { Memory } from '../src/api/schema';
import { canSave, categoriesIn, draftOf, editMemory, editNotice, saveProblem, shownMemories, type Draft } from '../src/memory/edit';
import { fakeFetch, json, randomBytes, type Sent } from './helpers';

const at = '2026-01-01T00:00:00.000Z';
const tea: Memory = { id: 1, text: 'likes tea', createdAt: at, category: 'user_profile', subject: undefined };
const stored = (memory: Partial<Memory> & { id: number; text: string }) => ({ category: 'world', subject: null, createdAt: at, updatedAt: at, ...memory });

function edit(reply: (sent: Sent) => Response, draft: Partial<Draft>) {
  const { fetch, sent } = fakeFetch(reply);
  const client = new DaemonClient({ url: 'http://box:7718', token: 'secret', fetch, randomBytes });
  const requests = () => sent.map(({ method, url, body }) => [method, new URL(url).pathname, body]);
  return { requests, edited: editMemory(client, tea, { ...draftOf(tea), ...draft }) };
}

test('an edit saves the new version first and then forgets the old one', async () => {
  const { requests, edited } = edit(({ method }) => (method === 'POST' ? json(stored({ id: 2, text: 'likes green tea', category: 'user_profile', subject: 'drinks' }), 201) : json({ removed: true })), {
    text: '  likes   green tea ',
    subject: 'drinks',
  });
  const result = await edited;
  expect(requests()).toEqual([
    ['POST', '/v1/memories', { text: 'likes green tea', subject: 'drinks', category: 'user_profile' }],
    ['DELETE', '/v1/memories/1', undefined],
  ]);
  expect(result).toMatchObject({ kind: 'replaced', memory: { id: 2, subject: 'drinks' } });
  expect(editNotice(result, [tea])).toBeNull();
});

test('when the new version cannot be saved, the old one is never touched', async () => {
  const full = 'memory is full: this fact would take it to 8070 of 8000 estimated tokens. Ask the user to delete old memories.';
  const { requests, edited } = edit(() => json({ error: full }, 400), { text: 'likes green tea' });
  const problem = await edited.catch((error: unknown) => error);
  expect(problem).toMatchObject({ problem: 'rejected', message: full });
  expect(requests().map(([method]) => method)).toEqual(['POST']);
  expect(saveProblem(problem)).not.toContain('Ask the user');
});

test('a daemon without the add route asks for an update', async () => {
  const { edited } = edit(() => json({ error: 'there is no such endpoint' }, 404), { text: 'likes green tea' });
  expect(saveProblem(await edited.catch((error: unknown) => error))).toContain('Update Skydocked');
});

test('when the old version cannot be forgotten, the edit reports that both versions are kept', async () => {
  const { edited } = edit(({ method }) => (method === 'POST' ? json(stored({ id: 2, text: 'likes green tea' }), 201) : json({ error: 'the database is busy' }, 503)), { text: 'likes green tea' });
  const result = await edited;
  expect(result).toMatchObject({ kind: 'old-kept', memory: { id: 2 } });
  expect(editNotice(result, [tea])?.text).toContain('the database is busy');
});

test('an old version that is already gone counts as forgotten', async () => {
  const { edited } = edit(({ method }) => (method === 'POST' ? json(stored({ id: 2, text: 'likes green tea' }), 201) : json({ error: 'there is no such memory' }, 404)), { text: 'likes green tea' });
  const result = await edited;
  expect(result).toMatchObject({ kind: 'replaced', memory: { id: 2 } });
  expect(editNotice(result, [tea])).toBeNull();
});

test('an edit that the daemon counts as the same memory never forgets it', async () => {
  const { requests, edited } = edit(() => json(stored({ id: 1, text: 'likes tea', category: 'user_profile' })), { text: 'Likes tea.' });
  const result = await edited;
  expect(requests().map(([method]) => method)).toEqual(['POST']);
  expect(result).toEqual(expect.objectContaining({ kind: 'same', isWordingKept: true }));
  expect(editNotice(result, [tea])).not.toBeNull();
});

test('changing only the kind keeps the same memory without a notice', async () => {
  const { requests, edited } = edit(() => json(stored({ id: 1, text: 'likes tea', category: 'behavior' })), { category: 'behavior' });
  const result = await edited;
  expect(requests()).toEqual([['POST', '/v1/memories', { text: 'likes tea', category: 'behavior' }]]);
  expect(result).toMatchObject({ kind: 'same', isWordingKept: false, memory: { category: 'behavior' } });
  expect(editNotice(result, [tea])).toBeNull();
});

test('an edit that matches another saved memory merges into it and says so', async () => {
  const coffee: Memory = { id: 3, text: 'likes coffee', createdAt: at, category: 'user_profile', subject: undefined };
  const { requests, edited } = edit(({ method }) => (method === 'POST' ? json(stored({ id: 3, text: 'likes coffee' })) : json({ removed: true })), { text: 'likes coffee' });
  const result = await edited;
  expect(requests().map(([method, path]) => `${method} ${path}`)).toEqual(['POST /v1/memories', 'DELETE /v1/memories/1']);
  expect(editNotice(result, [tea, coffee])).not.toBeNull();
});

test('save stays off until the text, subject or kind really changes', () => {
  expect(canSave(tea, draftOf(tea))).toBe(false);
  expect(canSave(tea, { ...draftOf(tea), text: ' likes  tea ' })).toBe(false);
  expect(canSave(tea, { ...draftOf(tea), text: '   ' })).toBe(false);
  expect(canSave(tea, { ...draftOf(tea), subject: 'drinks' })).toBe(true);
  expect(canSave(tea, { ...draftOf(tea), category: 'world' })).toBe(true);
});

const saved: Memory[] = [
  { id: 1, text: 'likes tea', createdAt: at, category: 'user_profile', subject: undefined },
  { id: 2, text: 'Paris is the capital of France', createdAt: at, category: 'world', subject: undefined },
  { id: 3, text: 'answer briefly', createdAt: at, category: 'behavior', subject: undefined },
  { id: 4, text: 'tea shop launch', createdAt: at, category: 'workstream', subject: 'Project' },
  { id: 5, text: 'green tea after lunch', createdAt: at, category: 'user_profile', subject: undefined },
];
const ids = (memories: Memory[]) => memories.map(({ id }) => id);

test('the kind filter combines with search and lists the newest first', () => {
  expect(ids(shownMemories(saved, { query: '', category: null }))).toEqual([5, 4, 3, 2, 1]);
  expect(ids(shownMemories(saved, { query: '', category: 'user_profile' }))).toEqual([5, 1]);
  expect(ids(shownMemories(saved, { query: 'TEA', category: null }))).toEqual([5, 4, 1]);
  expect(ids(shownMemories(saved, { query: 'tea', category: 'workstream' }))).toEqual([4]);
  expect(ids(shownMemories(saved, { query: 'project', category: 'workstream' }))).toEqual([4]);
  expect(ids(shownMemories(saved, { query: 'tea', category: 'behavior' }))).toEqual([]);
});

test('the filter offers only the kinds that saved memories carry', () => {
  expect(categoriesIn(saved)).toEqual(['user_profile', 'world', 'behavior', 'workstream']);
  expect(categoriesIn([saved[2]!, saved[0]!])).toEqual(['user_profile', 'behavior']);
  expect(categoriesIn([{ ...tea, category: undefined }, { ...tea, category: 'someday' }])).toEqual([]);
});
