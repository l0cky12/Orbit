import type { Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import { errorMessage } from './logger.js';
import type { CliTool, LoginMethod } from './cli-provider.js';
import type { CliRunner } from './cli-runner.js';
import type { CommandResult } from './process.js';

export type LoginRefusal = 'unsupported' | 'waiting' | 'stopping';
export type LoginView = {
  state: 'pending' | 'completed' | 'failed' | 'cancelled' | 'timed_out';
  method: LoginMethod;
  url: string | null;
  code: string | null;
  acceptsCode: boolean;
  error: string | null;
  startedAt: string;
};
type Login = { view: LoginView; output: string; input: Writable | null; controller: AbortController; done: Promise<void> };

const LOGIN_TIMEOUT_MS = 15 * 60_000;
const OUTPUT_LIMIT = 65_536;
const DEVICE_CODE = /(?:^|\bcode:)[ \t]*([A-Z0-9]{4,}-[A-Z0-9]{4,})[ \t\r]*$/m;

/** Without `domains`, any https page counts. The last word may still grow, so it does not count yet. */
export function signInUrl(output: string, domains?: string[]): string | null {
  const urls = output.split(/\s/).slice(0, -1).flatMap((word) => {
    const start = word.indexOf('https://');
    return start < 0 ? [] : [word.slice(start)];
  });
  return urls.find((url) => {
    if (!URL.canParse(url)) return false;
    const { hostname, username, password } = new URL(url);
    // A user name can look like the host of the page.
    return !username && !password && (domains?.some((domain) => `.${hostname}`.endsWith(`.${domain}`)) ?? true);
  }) ?? null;
}

export const deviceCode = (output: string): string | null => DEVICE_CODE.exec(output)?.[1] ?? null;

function ending({ outcome }: CommandResult, cancelled: boolean): Pick<LoginView, 'state' | 'error'> {
  if (outcome.kind === 'exited' && outcome.code === 0) return { state: 'completed', error: null };
  if (cancelled) return { state: 'cancelled', error: null };
  if (outcome.kind === 'timed_out') return { state: 'timed_out', error: 'nobody finished the sign-in in time' };
  return { state: 'failed', error: outcome.kind === 'killed' ? `the sign-in crashed with ${outcome.signal}` : `the sign-in stopped with exit code ${outcome.code}` };
}

export class CliLogins {
  readonly #runner: CliRunner;
  readonly #timeoutMs: number;
  readonly #logins = new Map<string, Login>();
  #closed = false;

  constructor(runner: CliRunner, timeoutMs = LOGIN_TIMEOUT_MS) {
    this.#runner = runner;
    this.#timeoutMs = timeoutMs;
  }

  view(tool: CliTool): LoginView | null {
    return this.#logins.get(tool.account ?? tool.kind)?.view ?? null;
  }

  forgetAccount(id: string): void {
    this.#logins.delete(id);
  }

  start(tool: CliTool, method: LoginMethod): LoginView | LoginRefusal {
    const args = tool.login.args[method];
    if (!args) return 'unsupported';
    if (this.#closed) return 'stopping';
    if (this.#pending(tool)) return 'waiting';
    const login: Login = {
      view: { state: 'pending', method, url: null, code: null, acceptsCode: tool.login.acceptsCode, error: null, startedAt: new Date().toISOString() },
      output: '',
      input: null,
      controller: new AbortController(),
      done: Promise.resolve(),
    };
    this.#logins.set(tool.account ?? tool.kind, login);
    login.done = this.#follow(tool, login, args);
    return login.view;
  }

  /** Resolves when the latest sign-in of this account is over. */
  async ended(tool: CliTool): Promise<LoginView | null> {
    const login = this.#logins.get(tool.account ?? tool.kind);
    await login?.done;
    return login?.view ?? null;
  }

  submitCode(tool: CliTool, code: string): boolean {
    const login = this.#pending(tool);
    if (!login?.view.acceptsCode || !login.input) return false;
    login.input.write(`${code}\n`);
    return true;
  }

  async cancel(tool: CliTool): Promise<LoginView | null> {
    const login = this.#pending(tool);
    if (!login) return null;
    login.controller.abort();
    await login.done;
    return login.view;
  }

  async close(): Promise<void> {
    this.#closed = true;
    const logins = [...this.#logins.values()];
    for (const { controller } of logins) controller.abort();
    await Promise.all(logins.map(({ done }) => done));
  }

  #pending(tool: CliTool): Login | undefined {
    const login = this.#logins.get(tool.account ?? tool.kind);
    return login?.view.state === 'pending' ? login : undefined;
  }

  async #follow(tool: CliTool, login: Login, args: string[]): Promise<void> {
    const { signal } = login.controller;
    const onOutput = (chunk: Buffer) => {
      if (login.output.length > OUTPUT_LIMIT) return;
      login.output += chunk.toString();
      const output = stripVTControlCharacters(login.output);
      login.view.url = signInUrl(output, tool.login.domains);
      if (login.view.method === 'device') login.view.code = deviceCode(output);
    };
    const feed = (input: Writable) => {
      login.input = input;
    };
    const end = await this.#runner.run(tool.program, args, { env: tool.loginEnv ?? {}, feed, onOutput, timeoutMs: this.#timeoutMs, signal }).then(
      (result) => ending(result, signal.aborted),
      (error: unknown) => ({ state: 'failed' as const, error: errorMessage(error) }),
    );
    login.view = { ...login.view, ...end, url: null, code: null, acceptsCode: false };
    login.output = '';
    login.input = null;
  }
}
