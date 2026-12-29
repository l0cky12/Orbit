import type { Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { z } from 'zod';
import type { CliRunner } from './cli-runner.js';
import type { CommandResult } from './process.js';
import { parseJson } from './provider.js';

type Launch = { program: string; args: string[]; env: Record<string, string> };
type SetUp = (folder: string) => Promise<Launch>;
type Editor = { edit(text: string, signal: AbortSignal): Promise<CommandResult>; dismiss(): void };
type Waiting = { key: string; editor: Promise<Editor> };

const TIMEOUT_MS = 30 * 60_000;
const WAIT_MS = 2 * 60_000;
const EXIT_MS = 10_000;
const MAX_LINE_CHARS = 1_048_576;
const captured = (text: string) => ({ bytes: Buffer.from(text), truncated: false });
const Finished = z.object({ type: z.literal('result'), is_error: z.literal(false) });

/**
 * Gives the first line that reports success. A failure is not reported early, because the exit code and stderr explain it.
 * After a line that is too long it gives nothing, and the complete output at the exit counts.
 */
function finishedLine(onLine: (line: string) => void) {
  const decoder = new StringDecoder('utf8');
  let rest = '';
  let tooLong = false;
  return (chunk: Buffer) => {
    if (tooLong) return;
    const lines = (rest + decoder.write(chunk)).split('\n');
    rest = lines.pop() ?? '';
    tooLong = rest.length > MAX_LINE_CHARS;
    const line = lines.find((each) => Finished.safeParse(parseJson(each)).success);
    if (line !== undefined) onLine(line);
  };
}

/**
 * Starts one Claude Code process for one dictation. It sends nothing to a model until `edit` gives it the text.
 * Starting takes about 0.4 seconds and so does exiting, so `edit` returns with the answer and lets the process exit by itself.
 */
export function startEditor(runner: CliRunner, setUp: SetUp, onEnd = () => {}): Promise<Editor> {
  return new Promise((resolve, reject) => {
    const work = runner.withFolder(async (folder) => {
      const { program, args, env } = await setUp(folder);
      const killed = new AbortController();
      let answer: (result: CommandResult) => void = () => {};
      const answered = new Promise<CommandResult>((resolve) => (answer = resolve));
      const read = finishedLine((line) => answer({ outcome: { kind: 'exited', code: 0 }, stdout: captured(line), stderr: captured('') }));
      let input: Writable | undefined;
      const ended = runner.run(program, args, {
        env,
        feed: (stdin) => void (input = stdin),
        onOutput: (chunk, from) => {
          if (from === 'stdout') read(chunk);
        },
        timeoutMs: TIMEOUT_MS,
        signal: killed.signal,
      });
      const kill = () => killed.abort();
      const exitSoon = () => {
        const late = setTimeout(kill, EXIT_MS);
        void ended.catch(() => {}).finally(() => clearTimeout(late));
      };
      resolve({
        async edit(text, signal) {
          if (signal.aborted) {
            kill();
            signal.throwIfAborted();
          }
          signal.addEventListener('abort', kill, { once: true });
          input?.end(`${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })}\n`);
          try {
            return await Promise.race([answered, ended]);
          } finally {
            signal.removeEventListener('abort', kill);
            exitSoon();
          }
        },
        dismiss() {
          input?.end();
          exitSoon();
        },
      });
      await ended.catch(() => {});
    });
    work.catch(reject).finally(onEnd);
  });
}

/** One per daemon: only the last prepared dictation can still come. */
const waiting = new WeakMap<CliRunner, Waiting>();

export function takeEditor(runner: CliRunner, key: string): Promise<Editor> | undefined {
  const found = waiting.get(runner);
  if (found?.key !== key) return undefined;
  waiting.delete(runner);
  return found.editor;
}

export async function prepareEditor(runner: CliRunner, key: string, setUp: SetUp): Promise<void> {
  const last = waiting.get(runner);
  if (last?.key === key) return void (await last.editor);
  const forget = () => {
    if (waiting.get(runner) !== next) return false;
    return waiting.delete(runner);
  };
  const next: Waiting = { key, editor: startEditor(runner, setUp, forget) };
  waiting.set(runner, next);
  void last?.editor.then((editor) => editor.dismiss(), () => {});
  const editor = await next.editor;
  setTimeout(() => {
    if (forget()) editor.dismiss();
  }, WAIT_MS).unref();
}
