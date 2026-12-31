import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';

/*
 * The log files of agentd and of the desktop app, in one folder: `<writer>-<level>-<time of the first line>.jsonl`.
 * Each writer has its own files, so no two processes share one. The desktop app writes its own in src-tauri/src/journal.rs.
 */

const MB = 1_048_576;
const DAY_MS = 86_400_000;
export const KEEP_MS = 30 * DAY_MS;
/** With the share of the desktop app, 25 MB of ordinary lines and 25 MB of debug lines. */
const LIMITS = { normal: 20 * MB, debug: 20 * MB };
const SEGMENT_BYTES = 2 * MB;
/** Limits how long a line can outlive its file, because whole files are removed. */
const SEGMENT_MS = DAY_MS;
const RETRY_MS = 30_000;
const LOOK_FOR_SWITCH_MS = 1_000;
const DEBUG_SWITCH = 'debug-on';

type Level = keyof typeof LIMITS;
type Segment = { path: string; startedAt: number; bytes: number };
type Limits = { normal: number; debug: number; segment: number };

const NAME = /^(service|app)-(normal|debug)-(\d{13})\.jsonl$/;
export const logFolder = (home: string) => join(home, 'logs');

function segmentsOf(folder: string, mine: (writer: string, level: string) => boolean): Segment[] {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const [, writer = '', level = '', time] = NAME.exec(name) ?? [];
    const path = join(folder, name);
    if (time === undefined || !mine(writer, level)) return [];
    const bytes = statSync(path, { throwIfNoEntry: false })?.size;
    return bytes === undefined ? [] : [{ path, startedAt: Number(time), bytes }];
  }).sort((one, other) => one.startedAt - other.startedAt);
}

/** Lines of one level. A problem with the disk never reaches the caller: the line is lost, and the next one that fits says so. */
class Segments {
  readonly #folder: string;
  readonly #level: Level;
  readonly #limits: Limits;
  #file: { fd: number; startedAt: number; bytes: number } | null = null;
  #lost = 0;
  #failedAt = -Infinity;

  constructor(folder: string, level: Level, limits: Limits) {
    this.#folder = folder;
    this.#level = level;
    this.#limits = limits;
  }

  write(line: string, now: number, lostLine: (lost: number) => string): void {
    if (Math.abs(now - this.#failedAt) < RETRY_MS) return void this.#lost++;
    try {
      const text = this.#lost > 0 ? lostLine(this.#lost) + line : line;
      const file = this.#open(now, Buffer.byteLength(text));
      const bytes = Buffer.from(text);
      let written = 0;
      while (written < bytes.length) written += writeSync(file.fd, bytes, written);
      file.bytes += bytes.length;
      this.#lost = 0;
      this.#failedAt = -Infinity;
    } catch {
      this.#lost++;
      this.#failedAt = now;
      this.close();
    }
  }

  close(): void {
    const file = this.#file;
    this.#file = null;
    if (!file) return;
    try {
      closeSync(file.fd);
    } catch { /* The disk may be gone. */ }
  }

  #open(now: number, coming: number) {
    // A clock that was set back leaves a file from the future, which goes on.
    const fits = (startedAt: number, bytes: number) => bytes + coming <= this.#limits.segment && now - startedAt < SEGMENT_MS;
    if (this.#file && fits(this.#file.startedAt, this.#file.bytes)) return this.#file;
    this.close();
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    const segments = this.prune(now, this.#limits.segment);
    const last = segments.at(-1);
    const startedAt = last && fits(last.startedAt, last.bytes) ? last.startedAt : Math.max(now, (last?.startedAt ?? 0) + 1);
    const fd = openSync(join(this.#folder, `service-${this.#level}-${startedAt}.jsonl`), 'a+', 0o600);
    const { size } = fstatSync(fd);
    this.#file = { fd, startedAt, bytes: size };
    // A line that a full disk cut short must not swallow the next one.
    const end = Buffer.alloc(1);
    if (size > 0 && readSync(fd, end, 0, 1, size - 1) === 1 && end[0] !== 10) this.#file.bytes += writeSync(fd, '\n');
    return this.#file;
  }

  /** Removes the oldest files until `room` more bytes fit. */
  prune(now: number, room = 0): Segment[] {
    const segments = segmentsOf(this.#folder, (writer, level) => writer === 'service' && level === this.#level);
    let total = segments.reduce((sum, { bytes }) => sum + bytes, room);
    while (segments[0] && (total > this.#limits[this.#level] || now - segments[0].startedAt > KEEP_MS)) {
      const [oldest] = segments.splice(0, 1);
      if (!oldest) break;
      rmSync(oldest.path, { force: true });
      total -= oldest.bytes;
    }
    return segments;
  }
}

export type Journal = {
  /** Whether the user turned on debug mode. The file is the switch, so it works while agentd is stopped. */
  readonly isDebug: boolean;
  write(line: string, level: Level): void;
  prune(): void;
  close(): void;
};

export function openJournal(folder: string, { now = Date.now, limits = {} }: { now?: () => number; limits?: Partial<Limits> } = {}): Journal {
  const all = { ...LIMITS, segment: SEGMENT_BYTES, ...limits };
  const levels = { normal: new Segments(folder, 'normal', all), debug: new Segments(folder, 'debug', all) };
  const lostLine = (lost: number) => `${JSON.stringify({ time: new Date(now()).toISOString(), level: 'error', source: 'service', message: 'log lines were lost, because the disk refused them', lost })}\n`;
  let debug = { on: false, checkedAt: -Infinity };
  return {
    get isDebug() {
      const at = now();
      if (Math.abs(at - debug.checkedAt) >= LOOK_FOR_SWITCH_MS) debug = { on: existsSync(join(folder, DEBUG_SWITCH)), checkedAt: at };
      return debug.on;
    },
    write: (line, level) => levels[level].write(line, now(), lostLine),
    prune() {
      for (const level of Object.values(levels)) {
        try {
          level.prune(now());
        } catch { /* The next hour tries again. */ }
      }
    },
    close() {
      for (const level of Object.values(levels)) level.close();
    },
  };
}

const timeOf = (line: string) => /"time":"([^"]{20,30})"/.exec(line)?.[1] ?? '';

/** The newest lines of all writers in the order of their time, without those that are too old. */
export function readJournal(folder: string, maxBytes: number, now = Date.now()): string[] {
  const oldest = new Date(now - KEEP_MS).toISOString();
  const lines: string[] = [];
  // Every kind gets its own share, so that a flood of debug lines cannot push out the errors.
  for (const kind of ['service-normal', 'app-normal', 'service-debug', 'app-debug']) {
    let room = maxBytes / 4;
    for (const { path } of segmentsOf(folder, (writer, level) => `${writer}-${level}` === kind).reverse()) {
      if (room <= 0) break;
      let text: string;
      try {
        text = readFileSync(path, 'utf8');
      } catch {
        continue;
      }
      const found = text.split('\n').filter((line) => line.startsWith('{') && line.endsWith('}') && timeOf(line) >= oldest);
      const kept: string[] = [];
      for (let line = found.pop(); line !== undefined && room > 0; line = found.pop()) {
        kept.push(line);
        room -= line.length + 1;
      }
      lines.push(...kept.reverse());
    }
  }
  return lines.map((line) => ({ line, time: timeOf(line) })).sort((one, other) => (one.time < other.time ? -1 : one.time > other.time ? 1 : 0)).map(({ line }) => line);
}

export const journalFiles = (folder: string): string[] => segmentsOf(folder, () => true).map(({ path }) => path);
export const hasJournal = (folder: string): boolean => journalFiles(folder).length > 0;

const ENDS = ['"message":"daemon stopped"', '"message":"agentd could not start"'];
/** False if the newest line of agentd is neither its goodbye nor a start that failed: it crashed, or something ended it or this computer. */
export function endedCleanly(folder: string): boolean {
  const last = segmentsOf(folder, (writer, level) => writer === 'service' && level === 'normal').at(-1);
  if (!last || last.bytes === 0) return true;
  try {
    const line = readFileSync(last.path, 'utf8').trimEnd().split('\n').at(-1) ?? '';
    return ENDS.some((end) => line.includes(end));
  } catch {
    return true;
  }
}
