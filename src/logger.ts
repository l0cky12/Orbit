import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Journal } from './journal.js';
import { cleanFields, describeError, type LogFields } from './log-fields.js';

/** Only fixed text can be a message, because no rule cleans it. What changes goes in a field. */
export type Fixed<Text extends string> = {} extends Record<Text, 1> ? never : Text;
type Write = <Text extends string>(message: Fixed<Text>, fields?: LogFields) => void;
export type Logger = {
  info: Write;
  error: Write;
  /** Kept only while the user has debug mode on. */
  debug?: Write;
};

/** A failure that comes back every second would push out everything else, so only its first lines in a minute are kept. */
const REPEATS = { kept: 5, withinMs: 60_000 };
const KNOWN_REPEATS = 500;
/** Standard error ends up in a file that nothing limits. */
const STDERR_BYTES = 1_048_576;

/* A write to a full disk fails later, as an event. Nobody would hear of it, and it must not end agentd. */
let canWriteStderr = true;
process.stderr.on('error', () => (canWriteStderr = false));

export function createLogger(redactDeep: <T>(value: T) => T, journal?: Journal): Required<Logger> {
  const repeats = new Map<string, { since: number; count: number }>();
  let stderrLeft = STDERR_BYTES;

  /** How many lines like this one were left out before it, or null to leave it out too. */
  const skipped = (key: string, now: number): number | null => {
    const last = repeats.get(key);
    if (last && now - last.since < REPEATS.withinMs) return ++last.count > REPEATS.kept ? null : 0;
    repeats.delete(key);
    repeats.set(key, { since: now, count: 1 });
    const [oldest] = repeats.keys();
    if (repeats.size > KNOWN_REPEATS && oldest !== undefined) repeats.delete(oldest);
    return Math.max(0, (last?.count ?? 0) - REPEATS.kept);
  };

  const emit = (level: 'info' | 'error' | 'debug'): Write => (message, fields = {}) => {
    const isDebug = level === 'debug';
    if (isDebug && !journal?.isDebug) return;
    const now = Date.now();
    const { clean, refused } = cleanFields(redactDeep(fields) as Record<string, unknown>);
    const more = isDebug ? 0 : skipped([message, clean.attempt, clean.step, clean.error, clean.reason, clean.type, clean.code, clean.sessionId, clean.routineId].join('\n'), now);
    if (more === null) return;
    const line = `${JSON.stringify({ time: new Date(now).toISOString(), level, source: 'service', message, ...clean, ...(more > 0 && { repeated: more }), ...(refused > 0 && { refused }) })}\n`;
    journal?.write(line, isDebug ? 'debug' : 'normal');
    if (isDebug || stderrLeft <= 0 || !canWriteStderr) return;
    stderrLeft -= line.length;
    process.stderr.write(line);
  };
  return { info: emit('info'), error: emit('error'), debug: emit('debug') };
}

type End = 'finished' | 'stopped' | 'failed';
/** One try at something, from its start to its end. All its lines carry the same id. */
export type Attempt = {
  readonly id: string;
  /** A step that is worth a line each time. A step that was logged last is not repeated. */
  step(step: string, fields?: LogFields): void;
  debug(step: string, fields?: LogFields): void;
  finished(fields?: LogFields): void;
  /** For an end that someone asked for. */
  stopped(fields?: LogFields): void;
  failed(error: unknown, fields?: LogFields): void;
  /** For a failure that is part of ordinary work, such as a tool that tells its Bot what went wrong. */
  refused(error: unknown, fields?: LogFields): void;
};

type Area = 'meeting' | 'model request' | 'tool' | 'voice call' | 'Google sign-in';

/** Starts a timeline. Only the first end counts, so a caller can end it in a `finally`. */
export function startAttempt(logger: Logger, area: Area, fields: LogFields = {}): Attempt {
  const id = randomUUID().slice(0, 8);
  const startedAt = performance.now();
  const ms = () => Math.round(performance.now() - startedAt);
  let last = 'started';
  let isOver = false;
  const say = (level: 'info' | 'error' | 'debug', what: string, more: LogFields) =>
    (logger[level] as ((message: string, fields: LogFields) => void) | undefined)?.(`${area} ${what}`, { attempt: id, ...more });
  const end = (level: 'info' | 'error', what: End, more: LogFields) => {
    if (isOver) return;
    isOver = true;
    say(level, what, { ...fields, ...(last !== 'started' && { step: last }), ms: ms(), ...more });
  };
  say('info', 'started', fields);
  return {
    id,
    step(step, more = {}) {
      if (isOver || step === last) return;
      last = step;
      say('info', 'step', { step, ms: ms(), ...more });
    },
    debug: (step, more = {}) => say('debug', 'step', { step, ms: ms(), ...more }),
    finished: (more = {}) => end('info', 'finished', more),
    stopped: (more = {}) => end('info', 'stopped', more),
    failed: (error, more = {}) => end('error', 'failed', { ...describeError(error), ...more }),
    refused: (error, more = {}) => end('info', 'failed', { ...describeError(error), ...more }),
  };
}

export const errorMessage = (error: unknown) => (error instanceof z.ZodError ? z.prettifyError(error) : error instanceof Error ? error.message : String(error));
