import { createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createZstdDecompress } from 'node:zlib';
import { download, type Progress } from '../download.js';
import { errorMessage } from '../logger.js';
import { clearOthers, moveInto, tarProgram, unpack } from '../npm.js';
import { ownerEnv, plainEnv, runProcess } from '../process.js';
import type { Gpu } from './computer.js';

/** The checksums come from sha256sum.txt of this release. The archives need no administrator, which the installer for Linux does. */
const VERSION = '0.40.26';
const FILES = {
  'linux-x64': { name: 'ollama-linux-amd64.tar.zst', sha256: 'af4d3fd9162092b20626fcf1c28903d45fffe4b32a58a10343121467122a802d', size: 1_757_318_934 },
  'linux-arm64': { name: 'ollama-linux-arm64.tar.zst', sha256: '9be76f2e6c315b9d60b4a4bdcf6620e91bb742ab238f0daffb71a4c8e110aaaa', size: 1_822_722_683 },
  'win32-x64': { name: 'ollama-windows-amd64.zip', sha256: '29af00634c3e9122d0c48bc4973b96b5a1fd62ce359b0a25043c36c522bfc891', size: 1_812_044_673 },
  'win32-arm64': { name: 'ollama-windows-arm64.zip', sha256: 'fe1fd4d173883f2f4cc2dee2b33df05412afdc7ca4635690a3048aaa67687984', size: 467_698_014 },
} as const;
/** A Radeon card needs these files next to the others. */
const ROCM = {
  'linux-x64': { name: 'ollama-linux-amd64-rocm.tar.zst', sha256: '989e254f25f70c16662db7b0119b919900c4b1a693c8bc83de38e0fcf935ea30', size: 1_089_350_042 },
  'win32-x64': { name: 'ollama-windows-amd64-rocm.zip', sha256: '8a02edbdb748f02c37d19e489bc9d2f014ef67a8461f40952a4076be0599ade6', size: 344_537_155 },
} as const;
type Server = { controller: AbortController; failure: string | null; done: Promise<void> };
type Part = { name: string; sha256: string; size: number };
/** Unpacked, the files take about half as much again, next to the archive. */
export const UNPACKED = 2.5;
const UNPACK_MS = 15 * 60_000;
const START_MS = 60_000;
/** Node runs a longer timer at once. */
const LONGEST_TIMER_MS = 2_147_483_647;
/** What somebody can set for the graphics card, the models and the network. */
const SERVER_ENV = /^(OLLAMA_\w+|CUDA_\w+|HSA_\w+|HIP_\w+|ROCR_\w+|GGML_\w+|LD_LIBRARY_PATH|XDG_\w+|SSL_CERT_(FILE|DIR)|(HTTPS?|ALL|NO)_PROXY)$/i;

const partsFor = (gpu: Gpu['maker'] | undefined, here = `${process.platform}-${process.arch}`): Part[] => {
  const main = (FILES as Record<string, Part>)[here];
  const extra = gpu === 'amd' ? (ROCM as Record<string, Part>)[here] : undefined;
  return main ? [main, ...(extra ? [extra] : [])] : [];
};
/** Null where Skydocked cannot install Ollama. */
export const programSize = (gpu: Gpu['maker'] | undefined): number | null => partsFor(gpu).reduce((sum, { size }) => sum + size, 0) || null;

async function unpackZstd(archive: string, folder: string, signal: AbortSignal): Promise<void> {
  // Few computers have the zstd program that tar would need.
  const { outcome, stderr } = await runProcess({
    file: tarProgram(), args: ['-xf', '-', '-C', folder], cwd: folder, env: plainEnv(), inputFd: 0,
    feed: (input) => void createReadStream(archive).on('error', () => input.destroy()).pipe(createZstdDecompress()).on('error', () => input.destroy()).pipe(input),
    captureBytes: 65_536, timeoutMs: UNPACK_MS, signal,
  });
  signal.throwIfAborted();
  if (outcome.kind !== 'exited' || outcome.code !== 0) throw new Error(`could not unpack Ollama: ${stderr.bytes.toString().trim().slice(-300) || outcome.kind}`);
}

const executable = process.platform === 'win32' ? 'ollama.exe' : join('bin', 'ollama');

/** Ollama on this computer: the user's own, or one that Skydocked keeps in its home folder. */
export class OllamaProgram {
  readonly #home: string;
  readonly #find: (name: string) => string | null;
  #server: Server | null = null;

  constructor(home: string, find: (name: string) => string | null) {
    this.#home = home;
    this.#find = find;
  }

  get #folder() {
    return join(this.#home, 'ollama', VERSION);
  }

  /** The user's own Ollama wins, so its updates keep working. */
  path(): string | null {
    const own = join(this.#folder, executable);
    return this.#find('ollama') ?? (existsSync(own) ? own : null);
  }

  async install(gpu: Gpu['maker'] | undefined, signal: AbortSignal, onProgress: Progress): Promise<void> {
    const parts = partsFor(gpu);
    if (parts.length === 0) throw new Error('Skydocked cannot install Ollama on this computer. Install it from https://ollama.com/download, then try again.');
    const root = join(this.#home, 'ollama');
    mkdirSync(root, { recursive: true, mode: 0o700 });
    clearOthers(root, VERSION);
    const draft = mkdtempSync(join(root, 'new-'));
    const total = parts.reduce((sum, { size }) => sum + size, 0);
    let before = 0;
    try {
      const files = join(draft, 'files');
      mkdirSync(files);
      for (const { name, sha256, size } of parts) {
        const archive = join(draft, name);
        const done = before;
        await download({ url: `https://github.com/ollama/ollama/releases/download/v${VERSION}/${name}`, sha256 }, archive, signal, (received) => onProgress(done + received, total));
        await (name.endsWith('.zst') ? unpackZstd(archive, files, signal) : unpack(archive, files, signal, UNPACK_MS));
        rmSync(archive);
        before += size;
      }
      await moveInto(files, this.#folder);
    } finally {
      rmSync(draft, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  /** Starts a server at this address, which ends with agentd. Whoever asks while it starts waits for the same one. */
  async start(origin: string, isUp: () => Promise<unknown>, signal: AbortSignal): Promise<void> {
    const server = (this.#server ??= this.#serve(origin));
    const deadline = Date.now() + START_MS;
    try {
      while (Date.now() < deadline) {
        signal.throwIfAborted();
        if (await isUp()) return;
        if (server.failure !== null) throw new Error(`Ollama did not start: ${server.failure}. Restart the computer, then try again.`);
        await sleep(250, undefined, { signal });
      }
      throw new Error('Ollama did not start in time. Try again.');
    } catch (error) {
      if (this.#server === server) await this.close();
      throw error;
    }
  }

  #serve(origin: string): Server {
    const program = this.path();
    if (!program) throw new Error('Ollama is not installed.');
    const controller = new AbortController();
    const server: Server = { controller, failure: null, done: Promise.resolve() };
    // This also ends the processes that Ollama starts for a model, on Windows too.
    server.done = runProcess({
      file: program, args: ['serve'], cwd: this.#home, inputFd: 0, feed: (input) => void input.end(), captureBytes: 4_096, timeoutMs: LONGEST_TIMER_MS,
      env: { ...plainEnv(SERVER_ENV), HOME: homedir(), OLLAMA_HOST: new URL(origin).host, ...ownerEnv(this.#home, 'ollama') }, signal: controller.signal,
    }).then(({ outcome }) => (outcome.kind === 'exited' ? `it ended with exit code ${outcome.code}` : 'it was stopped'), errorMessage).then((failure) => {
      server.failure = failure;
      if (this.#server === server) this.#server = null;
    });
    return server;
  }

  async close(): Promise<void> {
    const server = this.#server;
    this.#server = null;
    server?.controller.abort();
    await server?.done;
  }
}
