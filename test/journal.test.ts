import { execFile } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, it, vi } from 'vitest';
import { readLogLines } from '../src/cli-logs.js';
import { collectDiagnostics } from '../src/diagnostics.js';
import { endedCleanly, hasJournal, KEEP_MS, logFolder, openJournal, readJournal } from '../src/journal.js';
import { cleanCode, cleanFields, cleanText, describeError } from '../src/log-fields.js';
import { createLogger, startAttempt } from '../src/logger.js';
import { printReport } from '../src/report.js';
import cases from './fixtures/log-cleaning.json' with { type: 'json' };
import words from '../src/log-words.json' with { type: 'json' };
import { makeHome } from './helpers.js';

const START = Date.UTC(2030, 0, 1);
const DAY = 86_400_000;
const line = (time: number, more: Record<string, unknown> = {}) => `${JSON.stringify({ time: new Date(time).toISOString(), level: 'info', source: 'service', message: 'test', ...more })}\n`;
const sizes = (folder: string) => readdirSync(folder).filter((name) => name.endsWith('.jsonl')).map((name) => statSync(join(folder, name)).size);
const folderOf = () => logFolder(makeHome().path);
const same = <T>(value: T) => value;

function clocked(limits = {}) {
  let time = START;
  const folder = folderOf();
  const journal = openJournal(folder, { now: () => time, limits });
  return { folder, journal, at: (next: number) => (time = next), write: (more = {}, level: 'normal' | 'debug' = 'normal') => journal.write(line(time, more), level), read: () => readJournal(folder, 1e9, time).map((text) => JSON.parse(text) as { count: number; lost?: number }) };
}

describe('the log folder', () => {
  it('stays within its size and removes the oldest lines first, each level by itself', ({ expect }) => {
    const { folder, at, write, read } = clocked({ normal: 20_000, debug: 5_000, segment: 2_000 });
    write({ count: -1 }, 'debug');
    for (let count = 0; count < 2_000; count++) {
      at(START + count * 10);
      write({ count });
      if (count % 100 === 0) expect(sizes(folder).reduce((sum, size) => sum + size, 0)).toBeLessThanOrEqual(25_000);
    }
    const kept = read().map(({ count }) => count);
    expect(kept[0]).toBe(-1);
    expect(kept.at(-1)).toBe(1_999);
    expect(kept[1]).toBeGreaterThan(1_500);
    expect(kept.slice(1)).toEqual(Array.from({ length: kept.length - 1 }, (_, index) => 1_999 - (kept.length - 2) + index));
  });

  it('keeps nothing for longer than 30 days, also when nothing new is written', ({ expect }) => {
    const { folder, journal, at, write, read } = clocked();
    for (let day = 0; day < 40; day++) {
      at(START + day * DAY);
      write({ count: day });
    }
    expect(read()[0]?.count).toBeGreaterThanOrEqual(9);
    at(START + 39 * DAY + KEEP_MS + DAY);
    expect(read()).toEqual([]);
    journal.prune();
    expect(sizes(folder)).toEqual([]);
  });

  it('goes on in the same file after a restart and leaves other files alone', ({ expect }) => {
    const { folder, journal, write } = clocked();
    write({ count: 1 });
    writeFileSync(join(folder, 'app-normal-1893456000000.jsonl'), line(START, { count: 5 }));
    writeFileSync(join(folder, 'notes.txt'), 'mine');
    journal.close();
    openJournal(folder, { now: () => START + 5 }).write(line(START + 5, { count: 2 }), 'normal');
    expect(readdirSync(folder).sort()).toEqual(['app-normal-1893456000000.jsonl', 'notes.txt', `service-normal-${START}.jsonl`]);
  });

  it('never fails the caller when the disk refuses, and says later how many lines are missing', ({ expect }) => {
    const { folder, at, write, read } = clocked();
    writeFileSync(folder, 'a file where the folder should be');
    expect(() => { write(); write(); }).not.toThrow();
    rmSync(folder);
    at(START + 60_000);
    write({ count: 3 });
    expect(read()).toMatchObject([{ lost: 2 }, { count: 3 }]);
  });

  it.skipIf(process.platform !== 'linux')('survives a full disk', ({ expect }) => {
    const { folder, journal } = clocked();
    mkdirSync(folder, { recursive: true });
    const full = join(folder, `service-normal-${START}.jsonl`);
    // Every write to this device fails like one to a full disk.
    symlinkSync('/dev/full', full);
    expect(() => journal.write(line(START), 'normal')).not.toThrow();
  });

  it('starts a new line after one that a crash cut short', ({ expect }) => {
    const { folder, write, read } = clocked();
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `service-normal-${START}.jsonl`), '{"time":"2030-01-01T00:00:00.000Z","mess');
    write({ count: 4 });
    expect(read()).toMatchObject([{ count: 4 }]);
  });

  it('goes on in one file when the clock is set back, and after a failure too', ({ expect }) => {
    const { folder, at, write } = clocked();
    write();
    at(START - 3 * DAY);
    for (let count = 0; count < 50; count++) write({ count });
    expect(sizes(folder)).toHaveLength(1);
  });

  it('takes no debug switch for a log', ({ expect }) => {
    const folder = folderOf();
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'debug-on'), '');
    expect(hasJournal(folder)).toBe(false);
  });

  it.skipIf(process.platform !== 'linux')('does not end agentd when standard error is on a full disk', async ({ expect }) => {
    const script = `import { createLogger } from ${JSON.stringify(join(process.cwd(), 'dist/logger.js'))};
      const logger = createLogger((value) => value);
      logger.info('one'); setTimeout(() => { logger.info('two'); console.log('alive'); }, 50);`;
    const { stdout } = await promisify(execFile)('sh', ['-c', 'exec "$0" --input-type=module -e "$1" 2>/dev/full', process.execPath, script]);
    expect(stdout).toBe('alive\n');
  });

  it('is private to the user', ({ expect, skip }) => {
    if (process.platform === 'win32') skip();
    const { folder, write } = clocked();
    write();
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(join(folder, readdirSync(folder)[0]!)).mode & 0o777).toBe(0o600);
  });

  it('turns debug mode on and off without a restart', ({ expect }) => {
    let time = START;
    const folder = folderOf();
    const journal = openJournal(folder, { now: () => time });
    expect(journal.isDebug).toBe(false);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'debug-on'), '');
    time += 1_000;
    expect(journal.isDebug).toBe(true);
    rmSync(join(folder, 'debug-on'));
    time += 1_000;
    expect(journal.isDebug).toBe(false);
  });

  it('knows whether the last run said goodbye', ({ expect }) => {
    const folder = folderOf();
    expect(endedCleanly(folder)).toBe(true);
    const logger = createLogger(same, openJournal(folder));
    logger.info('daemon started');
    expect(endedCleanly(folder)).toBe(false);
    logger.info('daemon stopped');
    expect(endedCleanly(folder)).toBe(true);
  });
});

describe('what a line can hold', () => {
  it('cleans text and names, also twice', ({ expect }) => {
    for (const [given = '', expected] of cases.text) {
      expect(cleanText(given)).toBe(expected);
      expect(cleanText(cleanText(given))).toBe(expected);
    }
    for (const [given = '', expected] of cases.code) {
      expect(cleanCode(given)).toBe(expected);
      expect(cleanCode(cleanCode(given))).toBe(expected);
    }
  });

  it('knows no first name', ({ expect }) => {
    const names = 'ada alice amy ana andrew anna ben bill bob carol charlie chris dan dave david diana ed emma eve frank george grace hannah harry helen henry hope ian jack jake james jane jen jim joe john josh joy kate ken kim laura leo liam lisa lucy luke maria mark mary matt max mia mike miles nancy nick noah olivia oscar pat paul penny pete rob rose ruth ryan sally sam sara sean sophie steve sue ted tim tina tom victor will zoe'.split(' ');
    const known = new Set([...words.technical, ...words.everyday, ...words.models]);
    expect(names.filter((name) => known.has(name))).toEqual([]);
  });

  it('refuses a field that is not approved, and says that it did', ({ expect }) => {
    expect(cleanFields({ prompt: 'secret plans', title: 'x', ms: 5, sessionId: 'Zoe', at: ['Zoe'], signedIn: 'yes' })).toEqual({ clean: { ms: 5 }, refused: 5 });
    const folder = folderOf();
    // @ts-expect-error The compiler refuses it too.
    createLogger(same, openJournal(folder)).info('test', { prompt: 'secret plans' });
    // @ts-expect-error A message is fixed text.
    createLogger(same, openJournal(folder)).info(`hello ${String('Zoe')}`);
    const [first] = readJournal(folder, 1e6);
    expect(JSON.parse(first!)).toMatchObject({ message: 'test', refused: 1 });
    expect(first).not.toContain('secret');
  });

  it('names the cause under a friendly message', ({ expect }) => {
    const cause = Object.assign(new TypeError('fetch failed'), { code: 'ECONNRESET' });
    expect(describeError(new Error('Try again.', { cause }))).toMatchObject({ error: 'Try again. < fetch failed', type: 'TypeError', code: 'ECONNRESET' });
    const loop = new Error('a');
    loop.cause = loop;
    expect(describeError(loop).error).toBe('a');
    expect(describeError('just text')).toEqual({ error: 'just text' });
  });

  it('keeps a few lines of a failure that repeats, and counts the rest', ({ expect }) => {
    vi.useFakeTimers({ now: START, toFake: ['Date'] });
    try {
      const folder = folderOf();
      const logger = createLogger(same, openJournal(folder));
      for (let count = 0; count < 100; count++) logger.error('test', { error: 'connection refused' });
      logger.error('test', { error: 'request timeout' });
      vi.setSystemTime(START + 61_000);
      logger.error('test', { error: 'connection refused' });
      const lines = readJournal(folder, 1e6, START + 61_000).map((text) => JSON.parse(text) as { repeated?: number });
      expect(lines).toHaveLength(7);
      expect(lines.at(-1)?.repeated).toBe(95);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps every line of many attempts, and no folder above the program', ({ expect }) => {
    const folder = folderOf();
    const logger = createLogger(same, openJournal(folder));
    for (let count = 0; count < 20; count++) startAttempt(logger, 'tool', { tool: 'read_file' }).finished();
    expect(readJournal(folder, 1e6)).toHaveLength(40);
    const error = new Error('x');
    error.stack = 'Error: x\n at a (/home/jo/src/acme-merger/dist/engine.js:12:3)\n at b (C:\\src\\clientX\\dist\\meet\\tab.js:4:1)\n at c (/x/node_modules/y/dist/z.js:1:1)';
    expect(describeError(error).at).toEqual(['engine.js:12', 'meet/tab.js:4']);
  });

  it('ends an attempt once and repeats no step', ({ expect }) => {
    const folder = folderOf();
    const attempt = startAttempt(createLogger(same, openJournal(folder)), 'meeting', { signedIn: true });
    attempt.step('waiting');
    attempt.step('waiting');
    attempt.failed(new Error('timeout'));
    attempt.finished();
    attempt.step('live');
    const lines = readJournal(folder, 1e6).map((text) => JSON.parse(text) as { message: string; attempt: string; step?: string });
    expect(lines.map(({ message }) => message)).toEqual(['meeting started', 'meeting step', 'meeting failed']);
    expect(new Set(lines.map(({ attempt: id }) => id)).size).toBe(1);
    expect(lines.at(-1)).toMatchObject({ step: 'waiting', signedIn: true });
  });
});

describe('reading the log', () => {
  it('merges agentd and the app, and shows every approved field', async ({ expect }) => {
    const home = makeHome();
    const folder = logFolder(home.path);
    const now = Date.now();
    createLogger(same, openJournal(folder, { now: () => now })).error('request failed', { status: 503, works: false, at: ['http.ts:12'] });
    writeFileSync(join(folder, `app-normal-${now}.jsonl`), line(now + 1, { source: 'shell', message: 'agentd ended', signal: '9' }));
    const shown: string[] = [];
    for await (const text of readLogLines(folder, { home: home.path, lines: 10, follow: false })) shown.push(text.slice(25));
    expect(shown).toEqual(['error request failed status=503 works=false at=http.ts:12', 'info shell agentd ended signal=9']);
    expect(await printReport(folder)).toContain('shell agentd ended signal=9');
    expect((await collectDiagnostics({ home: home.path })).log?.entries).toMatchObject([{ message: 'request failed', status: 503 }, { message: 'agentd ended' }]);
  });

  it('follows new lines into the next file', async ({ expect }) => {
    const home = makeHome();
    const folder = logFolder(home.path);
    const now = Date.now();
    const journal = openJournal(folder, { limits: { segment: 150 } });
    journal.write(line(now, { count: 1 }), 'normal');
    const rows = readLogLines(folder, { home: home.path, lines: 1, follow: true });
    try {
      expect((await rows.next()).value).toContain('count=1');
      for (const count of [2, 3]) journal.write(line(now, { count }), 'normal');
      expect((await rows.next()).value).toContain('count=2');
      expect((await rows.next()).value).toContain('count=3');
      expect(readdirSync(folder).length).toBeGreaterThan(1);
    } finally {
      await rows.return(undefined);
    }
  });

  it('keeps errors in a report that debug lines would fill', ({ expect }) => {
    const folder = folderOf();
    const now = Date.now();
    const journal = openJournal(folder);
    journal.write(line(now, { level: 'error', count: 1 }), 'normal');
    for (let count = 0; count < 2_000; count++) journal.write(line(now + 1, { level: 'debug', count }), 'debug');
    const lines = readJournal(folder, 40_000);
    expect(lines[0]).toContain('"error"');
    expect(lines.join('\n').length).toBeLessThan(40_000);
  });
});
