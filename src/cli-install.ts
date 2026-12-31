import { homedir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { CliTool } from './cli-provider.js';
import type { CliRunner } from './cli-runner.js';
import { errorMessage } from './logger.js';
import { ownNpm } from './npm.js';
import type { CommandResult } from './process.js';
import type { CliKind } from './selection.js';

export type InstallRefusal = 'running' | 'stopping';
export type InstallView = { state: 'pending' | 'completed' | 'failed' | 'cancelled' | 'timed_out'; output: string; error: string | null; startedAt: string };
type Install = { view: InstallView; output: string; controller: AbortController; done: Promise<void> };

const INSTALL_TIMEOUT_MS = 10 * 60_000;
const OUTPUT_LIMIT = 8_192;
const INSTALLER = 'npm';
const FOLDER = '.local';

const installArgs = (tool: CliTool, folder: string) => ['install', '--global', '--prefix', folder, tool.package];
export const installCommand = (tool: CliTool) => [INSTALLER, ...installArgs(tool, `~/${FOLDER}`)].join(' ');

function ending({ outcome }: CommandResult, cancelled: boolean): Pick<InstallView, 'state' | 'error'> {
  if (outcome.kind === 'exited' && outcome.code === 0) return { state: 'completed', error: null };
  if (cancelled) return { state: 'cancelled', error: null };
  if (outcome.kind === 'timed_out') return { state: 'timed_out', error: 'the installation did not finish in time' };
  return { state: 'failed', error: outcome.kind === 'killed' ? `the installation crashed with ${outcome.signal}` : `the installation stopped with exit code ${outcome.code}` };
}

export class CliInstalls {
  readonly #runner: CliRunner;
  readonly #home: string;
  readonly #timeoutMs: number;
  readonly #installs = new Map<CliKind, Install>();
  #closed = false;

  constructor(runner: CliRunner, home: string, timeoutMs = INSTALL_TIMEOUT_MS) {
    this.#runner = runner;
    this.#home = home;
    this.#timeoutMs = timeoutMs;
  }

  view(tool: CliTool): InstallView | null {
    return this.#installs.get(tool.kind)?.view ?? null;
  }

  start(tool: CliTool): InstallView | InstallRefusal {
    if (this.#closed) return 'stopping';
    if (this.#pending(tool)) return 'running';
    const install: Install = {
      view: { state: 'pending', output: '', error: null, startedAt: new Date().toISOString() },
      output: '',
      controller: new AbortController(),
      done: Promise.resolve(),
    };
    this.#installs.set(tool.kind, install);
    install.done = this.#follow(tool, install);
    return install.view;
  }

  async cancel(tool: CliTool): Promise<InstallView | null> {
    const install = this.#pending(tool);
    if (!install) return null;
    install.controller.abort();
    await install.done;
    return install.view;
  }

  async close(): Promise<void> {
    this.#closed = true;
    const installs = [...this.#installs.values()];
    for (const { controller } of installs) controller.abort();
    await Promise.all(installs.map(({ done }) => done));
  }

  #pending(tool: CliTool): Install | undefined {
    const install = this.#installs.get(tool.kind);
    return install?.view.state === 'pending' ? install : undefined;
  }

  async #follow(tool: CliTool, install: Install): Promise<void> {
    const { signal } = install.controller;
    const onOutput = (chunk: Buffer) => {
      install.output = (install.output + chunk.toString()).slice(-2 * OUTPUT_LIMIT);
      install.view.output = stripVTControlCharacters(install.output).slice(-OUTPUT_LIMIT);
    };
    const run = async () => {
      const script = this.#runner.find(INSTALLER) === null ? await ownNpm(this.#home, signal) : undefined;
      return this.#runner.run(INSTALLER, installArgs(tool, join(homedir(), FOLDER)), { script, onOutput, timeoutMs: this.#timeoutMs, signal });
    };
    const end = await run().then(
      (result) => ending(result, signal.aborted),
      (error: unknown) => (signal.aborted ? { state: 'cancelled' as const, error: null } : { state: 'failed' as const, error: errorMessage(error) }),
    );
    install.view = { ...install.view, ...end };
  }
}
