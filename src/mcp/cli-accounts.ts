import { z } from 'zod';
import type { CliRunner } from '../cli-runner.js';
import { errorMessage } from '../logger.js';
import type { CommandResult } from '../process.js';
import { SignInNeeded } from './oauth.js';

export const CliProgram = z.enum(['gh', 'vercel']);
export type CliProgram = z.infer<typeof CliProgram>;

export type CliLogin = { state: 'missing' } | { state: 'signed_out' | 'failed'; error: string } | { state: 'ready'; account: string };

const CLI_TIMEOUT_MS = 20_000;
const MAX_SAID_LENGTH = 300;
const SIGNED_OUT = /no oauth token found|no existing credentials|logged out|bad credentials|HTTP 401|token is not valid/i;
const LIKE_A_TOKEN = /(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{20,}/gi;
const ESCAPE_CODES = /\x1b\[[0-9;]*m/g;

export const SIGN_IN_COMMANDS: Record<CliProgram, string> = { gh: 'gh auth login', vercel: 'vercel login' };

const VercelUser = z.object({ user: z.object({ username: z.string() }) });

const signedOut = (program: CliProgram) => new SignInNeeded(`${program} is not signed in; run "${SIGN_IN_COMMANDS[program]}" in a terminal, then reconnect`);

const textOf = ({ bytes }: CommandResult['stderr']) => bytes.toString('utf8').replace(ESCAPE_CODES, '').trim();

/** Leaves out stdout, where these tools print tokens, and hides what looks like a token: Skydocked does not know its value yet, so it cannot redact it. */
function reasonFrom(result: CommandResult): string {
  const said = textOf(result.stderr).replace(LIKE_A_TOKEN, '[hidden]').slice(0, MAX_SAID_LENGTH);
  return said || 'it gave no reason';
}

function parseJson<T>(program: CliProgram, text: string, schema: z.ZodType<T>): T {
  try {
    return schema.parse(JSON.parse(text));
  } catch {
    throw new Error(`${program} answered in a form that Skydocked does not know; update ${program}`);
  }
}

/** Uses the sign-ins of the command-line tools on this computer. Skydocked never saves their tokens. */
export class CliAccounts {
  readonly #runner: CliRunner;

  constructor(runner: CliRunner) {
    this.#runner = runner;
  }

  async githubToken(signal: AbortSignal): Promise<string> {
    const token = (await this.#run('gh', ['auth', 'token', '--hostname', 'github.com'], signal)).trim();
    if (token === '') throw signedOut('gh');
    return token;
  }

  async vercel(path: string, signal: AbortSignal): Promise<unknown> {
    return parseJson('vercel', await this.#run('vercel', ['api', path, '--raw'], signal), z.unknown());
  }

  async inspect(program: CliProgram, signal: AbortSignal): Promise<CliLogin> {
    if (this.#runner.find(program) === null) return { state: 'missing' };
    try {
      return { state: 'ready', account: await this.#account(program, signal) };
    } catch (error) {
      return { state: error instanceof SignInNeeded ? 'signed_out' : 'failed', error: errorMessage(error) };
    }
  }

  async #account(program: CliProgram, signal: AbortSignal): Promise<string> {
    if (program === 'vercel') return parseJson('vercel', JSON.stringify(await this.vercel('/v2/user', signal)), VercelUser).user.username;
    await this.githubToken(signal);
    return (await this.#run('gh', ['api', '--hostname', 'github.com', 'user', '--jq', '.login'], signal)).trim();
  }

  async #run(program: CliProgram, args: string[], signal: AbortSignal): Promise<string> {
    const result = await this.#runner.run(program, args, { timeoutMs: CLI_TIMEOUT_MS, signal });
    const { outcome, stdout } = result;
    if (outcome.kind === 'exited' && outcome.code === 0) return stdout.bytes.toString('utf8');
    if (outcome.kind === 'timed_out') throw new Error(`${program} did not answer within ${CLI_TIMEOUT_MS / 1000} seconds`);
    if (outcome.kind === 'killed') throw new Error(`${program} was stopped by ${outcome.signal}`);
    if (SIGNED_OUT.test(`${textOf(result.stderr)}\n${textOf(stdout)}`)) throw signedOut(program);
    throw new Error(`${program} failed: ${reasonFrom(result)}`);
  }
}
