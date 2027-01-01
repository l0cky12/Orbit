import { expect, test } from 'vitest';
import { Overview } from '../src/api/schema';
import { parseMarkdown, plainTextOf } from '../src/lib/markdown';
import { providerGroups, selectionText } from '../src/lib/models';
import { durationText, relativeTime, scheduleText } from '../src/lib/when';

test('schedules read as a sentence', () => {
  const cron = (expression: string, timezone = 'Europe/Oslo') => scheduleText({ kind: 'cron', expression, timezone }, 'Europe/Oslo');
  expect(cron('0 8 * * 1-5')).toBe('Weekdays at 8:00 AM');
  expect(cron('30 0 * * 1,3')).toBe('Mondays and Wednesdays at 12:30 AM');
  expect(cron('*/5 * * * *')).toBe('*/5 * * * *');
  expect(cron('0 20 * * *', 'UTC')).toBe('Every day at 8:00 PM (UTC)');
  expect(scheduleText({ kind: 'interval', everySeconds: 7_200 })).toBe('Every 2 hours');
  expect(scheduleText({ kind: 'interval', everySeconds: 86_400 })).toBe('Every day');
});

test('rounded durations carry into the next minute', () => {
  expect([59_949, 59_950, 59_999, 60_000, 60_001].map(durationText)).toEqual(['59.9 s', '1 min 0 s', '1 min 0 s', '1 min 0 s', '1 min 0 s']);
  expect([119_499, 119_500, 119_999, 120_000, 120_001].map(durationText)).toEqual(['1 min 59 s', '2 min 0 s', '2 min 0 s', '2 min 0 s', '2 min 0 s']);
});

test('times are relative and short', () => {
  const now = Date.parse('2026-01-10T12:00:00Z');
  expect(relativeTime(now + 10_000, now)).toBe('in a moment');
  expect(relativeTime(now - 300_000, now)).toBe('5 min ago');
  expect(relativeTime(now + 3_580_000, now)).toBe('in 1 h');
  expect(relativeTime(now - 2 * 86_400_000, now)).toBe('2 d ago');
  expect(durationText(1_250)).toBe('1.3 s');
});

test('markdown keeps code as it is and finds the inline styles', () => {
  const blocks = parseMarkdown('# Title\nOne **bold** and `co*d*e`\n\n- first\n  1. nested\n\n```ts\n# not a heading\n```\n[a](https://b.c) [x](javascript:alert)');
  expect(blocks).toEqual([
    { kind: 'heading', spans: [{ text: 'Title' }] },
    { kind: 'paragraph', spans: [{ text: 'One ' }, { text: 'bold', style: 'strong' }, { text: ' and ' }, { text: 'co*d*e', style: 'code' }] },
    { kind: 'item', marker: '•', depth: 0, spans: [{ text: 'first' }] },
    { kind: 'item', marker: '1.', depth: 1, spans: [{ text: 'nested' }] },
    { kind: 'code', language: 'ts', text: '# not a heading' },
    { kind: 'paragraph', spans: [{ text: 'a', href: 'https://b.c' }, { text: ' [x](javascript:alert)' }] },
  ]);
});

test('a code block that is still open shows what there is', () => {
  expect(parseMarkdown('```\nhalf')).toEqual([{ kind: 'code', language: '', text: 'half' }]);
});

test('plain text keeps the words and the lines, and drops the marks', () => {
  expect(plainTextOf('# Title\nOne **bold** in `snake_case`\n\n- first\n  1. nested\n- [a](https://b.c)\n\n```ts\nconst a = b * c;\n```\n---\nend')).toBe(
    'Title\n\nOne bold in snake_case\n\n• first\n  1. nested\n• a\n\nconst a = b * c;\n\n---\n\nend',
  );
  expect(plainTextOf('> one\n> two\n\nmy_file is a * b')).toBe('one\ntwo\n\nmy_file is a * b');
});

test('providers that work come first, and the others say what is missing', () => {
  const overview = Overview.parse({
    configured: { provider: 'anthropic', model: 'claude-opus-5-6', effort: 'medium' },
    api: [
      { provider: 'anthropic', model: 'claude-opus-5-6', effort: 'medium', key: { name: 'K', configured: false }, problem: null },
      { provider: 'ollama', key: null, problem: null },
    ],
    cli: [
      { provider: 'claude-cli', name: 'Claude Code', path: '/bin/claude', signedIn: true, models: [{ id: 'opus', name: 'Opus', efforts: ['low', 'galactic'], defaultEffort: null }], login: null },
      { provider: 'codex-cli', name: 'Codex', path: null, signedIn: null, models: [], login: null },
    ],
  });
  const groups = providerGroups(overview);
  expect(groups.map(({ provider, problem }) => [provider, problem])).toEqual([
    ['claude-cli', null],
    ['ollama', null],
    ['codex-cli', 'Not installed on the computer'],
    ['anthropic', 'No API key on the computer'],
  ]);
  expect(providerGroups({ ...overview, connected: ['claude-cli'] }).map(({ provider }) => provider)).toEqual(['claude-cli']);
  expect(groups[0]?.models[0]?.efforts).toEqual(['low']);
  expect(selectionText({ provider: 'claude-cli', model: 'opus' }, groups)).toBe('Opus');
  expect(selectionText({ provider: 'ollama', model: 'llama3' }, groups)).toBe('llama3');
  expect(selectionText(overview.configured, groups)).toBe('claude-opus-5-6');
  expect(selectionText(null)).toBe('Model');
});

test('rounded minute boundaries never display a sixtieth second', () => {
  for (let minute = 1; minute <= 120; minute++) {
    const threshold = minute * 60_000 - (minute === 1 ? 50 : 500);
    for (const delta of [0, 1, 49, 50, 499, 500]) {
      expect(durationText(threshold + delta)).toBe(`${minute} min 0 s`);
    }
  }
});
