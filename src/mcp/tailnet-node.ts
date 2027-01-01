import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const buildCommand = process.platform === 'win32' ? 'npm run build:tailnet:windows' : 'npm run build:tailnet';
const MAX_STDERR_LENGTH = 300;

/** Only a checkout has the source of the program, so nobody else is told to build it. */
export const missingProgram = (isCheckout = existsSync(fileURLToPath(new URL('../../sidecar/tailnet/go.mod', import.meta.url)))) =>
  isCheckout
    ? `the Tailscale part of Skydocked is missing; build it with "${buildCommand}"`
    : 'Tailscale is missing from this version of Skydocked; update Skydocked on the computer or server that it runs on';

const Self = z.object({ login: z.string(), tailnet: z.string() });
export type Self = z.infer<typeof Self>;

const Line = z.union([
  z.object({ event: z.literal('needs_login'), url: z.url().optional() }),
  z.object({ event: z.enum(['needs_approval', 'running']), self: Self }),
  z.object({ event: z.literal('error'), message: z.string() }),
  z.object({ id: z.number(), error: z.string() }),
  z.object({ id: z.number(), result: z.unknown() }),
]);

export type NodeState =
  | { status: 'connecting' }
  | { status: 'needs_sign_in'; url: string | null }
  | { status: 'needs_approval' | 'connected'; self: Self }
  | { status: 'error'; error: string };

export type NodeCommand = { file: string; args: string[]; cwd: string; env: Record<string, string> };
type Answer = { resolve(result: unknown): void; reject(error: Error): void };

/** One device in one tailnet: a process of `sidecar/tailnet`, whose `main.go` describes the protocol. */
export class TailnetNode {
  readonly #process: ChildProcessWithoutNullStreams;
  readonly #changes = new EventEmitter<{ change: [] }>().setMaxListeners(0);
  readonly #answers = new Map<number, Answer>();
  readonly #ended: Promise<unknown>;
  readonly #changed: (state: NodeState) => void;
  #state: NodeState = { status: 'connecting' };
  #asked = 0;
  #stderr = '';

  constructor({ file, args, cwd, env }: NodeCommand, changed: (state: NodeState) => void) {
    this.#changed = changed;
    this.#process = spawn(file, args, { cwd, env, windowsHide: true });
    this.#ended = new Promise((resolve) => this.#process.once('close', resolve));
    this.#process.once('error', (error: NodeJS.ErrnoException) =>
      this.#end(error.code === 'ENOENT' ? missingProgram() : error.message),
    );
    this.#process.once('close', () => this.#end(this.#stderr.trim() || 'the Tailscale part of Skydocked stopped'));
    this.#process.stdin.on('error', () => undefined);
    this.#process.stderr.setEncoding('utf8').on('data', (text: string) => (this.#stderr = (this.#stderr + text).slice(-MAX_STDERR_LENGTH)));
    createInterface({ input: this.#process.stdout }).on('line', (line) => this.#read(line));
  }

  get state(): NodeState {
    return this.#state;
  }

  async until(isDone: (state: NodeState) => boolean, signal: AbortSignal): Promise<NodeState> {
    try {
      while (!isDone(this.#state)) await once(this.#changes, 'change', { signal });
      return this.#state;
    } catch {
      const reason = signal.reason as Error;
      throw reason.name === 'TimeoutError' ? new Error('Tailscale did not answer in time; check the internet connection of this computer') : reason;
    }
  }

  /** Asks for a page to sign in on. Tailscale gives a new one when the last one is too old. */
  async askToSignIn(signal: AbortSignal): Promise<void> {
    this.#set({ status: 'needs_sign_in', url: null });
    await this.ask('login', {}, signal);
  }

  async ask(method: string, params: object, signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted();
    if (this.#state.status === 'error') throw new Error(this.#state.error);
    const id = ++this.#asked;
    try {
      return await new Promise((resolve, reject) => {
        this.#answers.set(id, { resolve, reject });
        signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
        this.#process.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
      });
    } finally {
      this.#answers.delete(id);
    }
  }

  /** The device writes its state in one step, so it loses nothing when it is killed. */
  async stop(): Promise<void> {
    this.#process.kill('SIGKILL');
    await this.#ended;
  }

  #read(text: string): void {
    let line: z.infer<typeof Line>;
    try {
      line = Line.parse(JSON.parse(text));
    } catch {
      return this.#set({ status: 'error', error: `the Tailscale part of Skydocked answered in a form that Skydocked does not know; build it again with "${buildCommand}"` });
    }
    if ('id' in line) {
      const answer = this.#answers.get(line.id);
      if ('error' in line) answer?.reject(new Error(line.error));
      else answer?.resolve(line.result);
    } else if (line.event === 'needs_login') {
      const known = this.#state.status === 'needs_sign_in' ? this.#state.url : null;
      this.#set({ status: 'needs_sign_in', url: line.url ?? known });
    } else if (line.event === 'error') this.#set({ status: 'error', error: line.message });
    else this.#set({ status: line.event === 'running' ? 'connected' : 'needs_approval', self: line.self });
  }

  #end(error: string): void {
    this.#set({ status: 'error', error });
    for (const { reject } of this.#answers.values()) reject(new Error(error));
  }

  #set(state: NodeState): void {
    this.#state = state;
    this.#changes.emit('change');
    this.#changed(state);
  }
}
