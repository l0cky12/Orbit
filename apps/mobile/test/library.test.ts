import { expect, test } from 'vitest';
import { piecesOf } from '../src/lib/pieces';
import { findFiles, groupRows, kindOf, nameIn, sizeText } from '../src/library/rows';

const now = new Date(2026, 5, 10, 9).getTime();
const file = (path: string, modified: Date, type = 'text/plain', size = 10) => ({ path, type, size, modifiedAt: modified.toISOString() });

test('groups files by the calendar day they last changed, newest first', () => {
  const files = [
    file('old.txt', new Date(2026, 5, 3, 23)),
    file('reports/week.md', new Date(2026, 5, 9, 23, 59), 'text/markdown', 2_400),
    file('today-early.txt', new Date(2026, 5, 10, 0, 1)),
    file('from-a-fast-clock.txt', new Date(2026, 5, 11)),
    file('last-week.txt', new Date(2026, 5, 4, 1)),
  ];
  const groups = groupRows(findFiles(files, ''), now);
  expect(groups.map(({ title, rows }) => [title, rows.map(({ name }) => name)])).toEqual([
    ['Today', ['from-a-fast-clock.txt', 'today-early.txt']],
    ['Yesterday', ['week.md']],
    ['Last 7 days', ['last-week.txt']],
    ['Older', ['old.txt']],
  ]);
  expect(groups[1]?.rows[0]).toMatchObject({ path: 'reports/week.md', folder: 'reports', kind: 'page', size: '2 KB' });
  expect(groups[0]?.rows[0]?.folder).toBe('');
});

test('finds files by every word in the path, in any order and case', () => {
  const files = [file('Reports/June plan.md', new Date(now)), file('reports/may.md', new Date(now)), file('plan.txt', new Date(now))];
  const found = (query: string) => findFiles(files, query).map(({ path }) => path);
  expect(found(' PLAN reports ')).toEqual(['Reports/June plan.md']);
  expect(found('   ')).toHaveLength(3);
  expect(found('nothing')).toEqual([]);
});

test.each([
  [0, '0 bytes'],
  [1, '1 byte'],
  [999, '999 bytes'],
  [1_000, '1 KB'],
  [999_499, '999 KB'],
  [999_500, '1.0 MB'],
  [999_950_000, '1.0 GB'],
])('writes %i as %s', (bytes, text) => {
  expect(sizeText(bytes)).toBe(text);
});

test('names the kind of a file from its type', () => {
  expect(['image/png', 'video/mp4', 'audio/mpeg', 'text/markdown', 'application/zip', ''].map(kindOf)).toEqual(['image', 'video', 'audio', 'page', 'file', 'file']);
  expect(nameIn('a/b/c.txt')).toBe('c.txt');
});

test('splits a long text at the ends of lines and keeps every character', () => {
  const lines = Array.from({ length: 300 }, (_, index) => `line ${index}`);
  const pieces = piecesOf(lines.join('\n'), 100);
  expect(pieces.join('\n').split('\n')).toEqual(lines);
  expect(Math.max(...pieces.map(({ length }) => length))).toBeLessThanOrEqual(100);
  expect(piecesOf('one\n\ntwo\n', 100)).toEqual(['one\n\ntwo\n']);
});

test('cuts a line that is too long without breaking an emoji', () => {
  const pieces = piecesOf(`a${'😀'.repeat(20)}`, 10);
  expect(pieces.join('')).toBe(`a${'😀'.repeat(20)}`);
  for (const piece of pieces) expect(piece).not.toMatch(/\p{Surrogate}/u);
});
