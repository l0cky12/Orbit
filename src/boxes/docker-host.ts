import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { json } from 'node:stream/consumers';
import { z } from 'zod';
import { errorMessage } from '../logger.js';
import type { HostAddress } from './address.js';
import { BoxError } from './types.js';

/* Docker 20.10 and Podman 4 speak this minor version of API 1. Some later engines refuse it and name the oldest one that they accept. */
const OLDEST_API = 41;
const Version = z.object({ MinAPIVersion: z.templateLiteral(['1.', z.int()]) });
const ANSWER_WITHIN_MS = 8_000;
const MAX_ERROR_CHARS = 2_000;
/* A Unix socket path has at most 107 bytes. ssh adds "/ssh-", a hash of 40 and 17 more, and gives spaces, % and $ a meaning. Each request signs in again without it. */
const CONTROL_FOLDER = /^[\w./-]{1,45}$/;

type SshAddress = Extract<HostAddress, { kind: 'ssh' }>;
export type EngineAnswer = { status: number; body: unknown };

const Refusal = z.object({ message: z.string() });
export const messageOf = ({ status, body }: EngineAnswer) => Refusal.safeParse(body).data?.message ?? `it answered ${status}`;
const isApiRefused = (answer: EngineAnswer) => answer.status === 400 && /client version \S+ is too old/i.test(messageOf(answer));

const commandFor = ({ target, port }: SshAddress) => `ssh ${port === null ? '' : `-p ${port} `}${target}`;

function sshProblem(address: SshAddress, code: number | null, stderr: string): BoxError {
  const { target } = address;
  if (/host key verification failed|identification has changed/i.test(stderr))
    return new BoxError('host_denied', `ssh does not trust the key of ${target}. Run "${commandFor(address)}" once in a terminal, check the key, then try again.`);
  if (/permission denied while trying to connect/i.test(stderr)) return new BoxError('host_denied', `the user of ${target} may not use Docker. Add the user to the docker group on the host.`);
  if (/permission denied/i.test(stderr)) return new BoxError('host_denied', `${target} refused your SSH key. Skydocked cannot type a password, so "${commandFor(address)}" must work without one.`);
  if (code === 127) return new BoxError('host_unreachable', `Docker is not installed on ${target}`);
  return new BoxError('host_unreachable', `cannot reach ${target}: ${stderr.trim().split('\n').at(-1) || `ssh ended with ${code}`}`);
}

/** The standard input and output of an ssh command as one stream. A failed ssh ends it with a `BoxError`, never with a silent end. */
class SshStream extends Duplex {
  readonly #child: ChildProcessWithoutNullStreams;

  constructor(address: SshAddress, [program, ...prefix]: [string, ...string[]], args: string[]) {
    super();
    this.#child = spawn(program, [...prefix, ...args], { windowsHide: true });
    let stderr = '';
    this.#child.stderr.on('data', (chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-MAX_ERROR_CHARS)));
    this.#child.stdout.on('data', (chunk: Buffer) => {
      if (!this.push(chunk)) this.#child.stdout.pause();
    });
    this.#child.stdin.on('error', () => {});
    this.#child.on('error', (error) => this.destroy(new BoxError('host_unreachable', `cannot run ssh: ${errorMessage(error)}`)));
    this.#child.on('close', (code) => {
      if (code === 0) this.push(null);
      else this.destroy(sshProblem(address, code, stderr));
    });
  }

  override _read(): void {
    this.#child.stdout.resume();
  }

  override _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void): void {
    this.#child.stdin.write(chunk, () => done());
  }

  override _final(done: () => void): void {
    this.#child.stdin.end(done);
  }

  override _destroy(error: Error | null, done: (error: Error | null) => void): void {
    this.#child.kill();
    done(error);
  }
}

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

function finished(program: string, args: string[], withinMs: number, problemOf: (code: unknown, stderr: string) => BoxError | null = () => null): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(program, args, { timeout: withinMs, windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      if (error.code === 'ENOENT') return reject(new BoxError('engine_failed', `${program} is not installed on this computer`));
      const known = problemOf(error.code, stderr);
      if (known) return reject(known);
      const why = stderr.trim().split('\n').filter(Boolean).slice(-3).join(' ').slice(-MAX_ERROR_CHARS);
      reject(new BoxError('engine_failed', error.killed ? `the command did not finish within ${withinMs / 60_000} minutes` : why || errorMessage(error)));
    });
  });
}

/** Speaks to the Docker Engine API over its Unix socket, on this computer or through ssh, so the host opens no port for it. */
export class DockerHost {
  readonly #address: HostAddress;
  readonly #sshCommand: [string, ...string[]];
  readonly #sshOptions: string[];
  #api: number | null = null;

  constructor(address: HostAddress, controlFolder: string, sshCommand: [string, ...string[]] = ['ssh']) {
    this.#sshCommand = sshCommand;
    this.#address = address;
    const shared = ['ControlMaster=auto', 'ControlPersist=60', `ControlPath=${join(controlFolder, 'ssh-%C')}`];
    this.#sshOptions = ['BatchMode=yes', 'StrictHostKeyChecking=yes', 'ConnectTimeout=6', 'ServerAliveInterval=15', ...(CONTROL_FOLDER.test(controlFolder) ? shared : [])].flatMap((option) => ['-o', option]);
  }

  get isRemote(): boolean {
    return this.#address.kind === 'ssh';
  }

  async request(method: string, path: string, body?: unknown, withinMs = ANSWER_WITHIN_MS): Promise<EngineAnswer> {
    const used = (this.#api ??= await this.#chooseApi());
    const answer = await this.#send(method, `/v1.${used}${path}`, body, withinMs);
    if (!isApiRefused(answer)) return answer;
    /* The engine was updated in the meantime. */
    this.#api = await this.#chooseApi();
    return this.#send(method, `/v1.${this.#api}${path}`, body, withinMs);
  }

  async #chooseApi(): Promise<number> {
    const answer = Version.safeParse((await this.#send('GET', '/version', undefined, ANSWER_WITHIN_MS)).body);
    return Math.max(OLDEST_API, Number(answer.data?.MinAPIVersion.slice('1.'.length) ?? 0));
  }

  async #send(method: string, path: string, body: unknown, withinMs: number): Promise<EngineAnswer> {
    const payload = body === undefined ? '' : JSON.stringify(body);
    const signal = AbortSignal.timeout(withinMs);
    try {
      const outgoing = httpRequest({
        method,
        path,
        headers: { host: 'docker', connection: 'close', 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
        signal,
        createConnection: () => this.#dialEngine(),
      });
      outgoing.end(payload);
      const [response] = (await once(outgoing, 'response')) as [IncomingMessage];
      return { status: response.statusCode ?? 0, body: await json(response).catch(() => null) };
    } catch (error) {
      if (signal.aborted) throw new BoxError('host_unreachable', `the Docker host did not answer within ${withinMs / 1_000} seconds`);
      throw this.#problem(error);
    }
  }

  /** Runs a docker command, on the host itself when it is a remote one. */
  docker(args: string[], withinMs: number): Promise<void> {
    if (this.#address.kind === 'ssh') return this.run(['docker', ...args.map(quoted)], withinMs).then(() => {});
    const { path } = this.#address;
    return finished('docker', ['--host', path.startsWith('\\\\') ? `npipe://${path.replaceAll('\\', '/')}` : `unix://${path}`, ...args], withinMs).then(() => {});
  }

  /** Runs a command on a remote host. The shell of the host reads `command`. */
  run(command: string[], withinMs: number): Promise<string> {
    const address = this.#address;
    if (address.kind !== 'ssh') throw new Error('only a remote host runs commands');
    const [program, ...prefix] = this.#sshCommand;
    /* ssh itself ends with 255. Every other code comes from the command. */
    return finished(program, [...prefix, ...this.#argumentsFor(address, ['-T'], command)], withinMs, (code, stderr) => (code === 255 ? sshProblem(address, code, stderr) : null));
  }

  /** Reaches a port that only the host itself can open. */
  dialLoopback(port: number): Duplex {
    return this.#address.kind === 'ssh' ? this.#ssh(this.#address, ['-W', `127.0.0.1:${port}`], []) : connect(port, '127.0.0.1');
  }

  #dialEngine(): Duplex {
    return this.#address.kind === 'ssh' ? this.#ssh(this.#address, ['-T'], ['docker', 'system', 'dial-stdio']) : connect(this.#address.path);
  }

  #ssh(address: SshAddress, flags: string[], command: string[]): Duplex {
    return new SshStream(address, this.#sshCommand, this.#argumentsFor(address, flags, command));
  }

  #argumentsFor({ target, port }: SshAddress, flags: string[], command: string[]): string[] {
    return [...this.#sshOptions, ...(port === null ? [] : ['-p', port]), ...flags, '--', target, ...command];
  }

  #problem(error: unknown): BoxError {
    if (error instanceof BoxError) return error;
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'EACCES') return new BoxError('host_denied', 'your user may not use this Docker socket. Add the user to the docker group, then sign in again.');
    if (code === 'ENOENT' || code === 'ECONNREFUSED') return new BoxError('host_unreachable', 'Docker is not running at this address');
    return new BoxError('host_unreachable', `the Docker host did not answer: ${errorMessage(error)}`);
  }
}
