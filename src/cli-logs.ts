import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { setTimeout as sleep } from 'node:timers/promises';
import { createHomeRedactor, readJournalLine, readLogLine, type LogEntry } from './diagnostics.js';
import { hasJournal, journalFiles, logFolder, readJournal } from './journal.js';
import { formatEntry } from './report.js';

const TAIL_BYTES = 1_048_576;
const POLL_MS = 200;
const ANCHOR_BYTES = 256;

const desktopLog = (appId: string) => join(process.env.XDG_DATA_HOME || join(homedir(), '.local/share'), appId, 'agentd.log');
const APP_ID = 'com.skydocked.Desktop';
/** The folder keeps this name until the app starts for the first time after the rename. */
const OLD_APP_ID = 'io.github.l0cky12.Orbit';

/** A log that an older setup left behind must not hide the one that agentd writes now, so the newest file wins. */
export function findLogFile(home: string, file: string | undefined): string {
  if (file !== undefined) return file;
  if (hasJournal(logFolder(home))) return logFolder(home);
  const places = [join(home, 'agentd.log'), desktopLog(APP_ID)];
  const found = [...places, desktopLog(OLD_APP_ID)].flatMap((path) => {
    const stats = statSync(path, { throwIfNoEntry: false });
    return stats ? [{ path, changed: stats.mtimeMs }] : [];
  });
  const newest = found.sort((a, b) => b.changed - a.changed)[0];
  if (newest) return newest.path;
  throw new Error(`found no log at ${places.join(' or ')}. If systemd starts agentd, run: journalctl --user -u agentd`);
}

function readRange(file: number, start: number, end: number): Buffer {
  const buffer = Buffer.alloc(Math.max(0, end - start));
  return buffer.subarray(0, readSync(file, buffer, 0, buffer.length, start));
}

const sizeOf = (path: string) => statSync(path, { throwIfNoEntry: false })?.size ?? 0;

async function* readFolder(folder: string, show: (line: string) => string[], lines: number, follow: boolean): AsyncGenerator<string> {
  const read = new Map(journalFiles(folder).map((path) => [path, sizeOf(path)]));
  yield* readJournal(folder, TAIL_BYTES * 4).flatMap(show).slice(-lines);
  while (follow) {
    await sleep(POLL_MS);
    for (const path of journalFiles(folder)) {
      const from = read.get(path) ?? 0;
      const size = sizeOf(path);
      if (size <= from) continue;
      const file = openSync(path, 'r');
      try {
        const bytes = readRange(file, from, size);
        // The last line can still be on its way.
        const whole = bytes.lastIndexOf(10) + 1;
        read.set(path, from + whole);
        yield* bytes.subarray(0, whole).toString('utf8').split('\n').flatMap(show);
      } finally {
        closeSync(file);
      }
    }
  }
}

type LogOptions = { home: string; lines: number; follow: boolean };

/**
 * Skydocked empties its log in place at each start of agentd, and the new log can soon be as long as the old one.
 * So the follower keeps the bytes just before its place, and starts over from the beginning when they change.
 */
export async function* readLogLines(path: string, { home, lines, follow }: LogOptions): AsyncGenerator<string> {
  const redact = createHomeRedactor(home);
  const isFolder = statSync(path).isDirectory();
  const show = (line: string) => {
    const entry = isFolder ? readJournalLine(line) : readLogLine(line, home);
    if (!entry) return [];
    return [formatEntry(Object.fromEntries(Object.entries(entry).map(([name, value]) => [name, typeof value === 'string' ? redact(value) : value])) as LogEntry)];
  };
  if (isFolder) return yield* readFolder(path, show, lines, follow);
  const file = openSync(path, 'r');
  try {
    const size = fstatSync(file).size;
    let [offset, pending, decoder, anchor] = [Math.max(0, size - TAIL_BYTES), '', new StringDecoder('utf8'), Buffer.alloc(0)];
    const drain = (end: number) => {
      const bytes = readRange(file, offset, end);
      const parts = (pending + decoder.write(bytes)).split(/\r?\n/);
      [offset, pending, anchor] = [end, parts.pop() ?? '', Buffer.concat([anchor, bytes]).subarray(-ANCHOR_BYTES)];
      return parts;
    };
    const tail = drain(size);
    if (size > TAIL_BYTES) tail.shift();
    if (!follow) tail.push(pending);
    const shown: string[] = [];
    for (const line of tail.reverse()) {
      if (shown.length >= lines) break;
      shown.push(...show(line));
    }
    yield* shown.reverse();
    while (follow) {
      await sleep(POLL_MS);
      if (!readRange(file, offset - anchor.length, offset).equals(anchor)) {
        [offset, pending, decoder, anchor] = [0, '', new StringDecoder('utf8'), Buffer.alloc(0)];
      }
      const { size: now } = fstatSync(file);
      if (now > offset) yield* drain(now).flatMap(show);
    }
  } finally {
    closeSync(file);
  }
}
