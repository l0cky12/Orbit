import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { duplexPair, pipeline, type Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { Destination, HomeRoute } from '../home-route.js';
import type { HostAddress } from './address.js';
import { BoxError } from './types.js';
import { proofOf } from './vm-guest.js';

const run = promisify(execFile);
const HELPER = fileURLToPath(new URL('../../dist/boxes/private-dial.js', import.meta.url));
const ASK_BYTES = 1_024;
const SCAN_WITHIN_MS = 20_000;
type SshAddress = Extract<HostAddress, { kind: 'ssh' }>;

const Asked = z.object({ host: z.string().min(1).max(253), port: z.coerce.number().int().min(1).max(65_535), vm: z.string().regex(/^orbit-[a-f0-9]{1,57}$/).optional() });

/** What a managed Home needs to reach hosts in the network of its owner. It never connects to them directly. */
export class PrivateNetwork {
  readonly #home: string;
  readonly #route: HomeRoute;
  readonly #folder: string;
  #server: Server | undefined;

  constructor(home: string, route: HomeRoute) {
    this.#home = home;
    this.#route = route;
    this.#folder = join(home, 'box-ssh');
  }

  get isConnected(): boolean {
    return this.#route.active() === 'home';
  }

  get #socket(): string {
    return join(this.#folder, 'dial.sock');
  }

  get #proxy(): string {
    return `"${process.execPath}" "${HELPER}" "${this.#socket}" %h %p`;
  }

  /** A connector opens a VM only with the proof of that VM. */
  proxyFor = (id: string) => `ProxyCommand=${this.#proxy} ${id}`;

  /** ssh reads its key, its known hosts and the way out from here, also when it jumps through a host. */
  get sshConfig(): string {
    return join(this.#folder, 'config');
  }

  dial = (destination: Destination): Duplex => {
    const stream = this.#route.dial(destination);
    if (!stream) throw new BoxError('host_unreachable', 'No computer connects Home to your network. Start the connector on a computer there, then try again.');
    /* The stream of the route fails when its user closes it, and a TLS socket passes that on to nobody. This pair only closes. */
    const [near, far] = duplexPair();
    /* When the host ends the connection, this ends the other direction too. Otherwise both wait for each other, and the connection stays open. */
    near.allowHalfOpen = false;
    pipeline(far, stream, far, () => near.destroy());
    near.once('close', () => stream.destroy());
    return near;
  };

  async open(): Promise<void> {
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    const key = join(this.#folder, 'key');
    if (!existsSync(key)) await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'skydocked-home', '-f', key]);
    const socket = this.#socket;
    rmSync(socket, { force: true });
    writeFileSync(this.sshConfig, [
      `IdentityFile "${key}"`, 'IdentitiesOnly yes', 'IdentityAgent none', `UserKnownHostsFile "${this.#knownHosts}"`, 'GlobalKnownHostsFile none',
      `ProxyCommand ${this.#proxy}`, '',
    ].join('\n'), { mode: 0o600 });
    const server = createServer((client) => {
      client.on('error', () => client.destroy());
      let asked = '';
      const read = (chunk: Buffer) => {
        asked += chunk.toString('latin1');
        const end = asked.indexOf('\n');
        if (end < 0 && asked.length < ASK_BYTES) return;
        client.off('data', read).pause();
        try {
          const { host, port, vm } = Asked.parse(JSON.parse(asked.slice(0, end)));
          const far = this.dial({ host, port, ...(vm !== undefined && { vm: proofOf(this.#home, vm) }) });
          const rest = asked.slice(end + 1);
          if (rest) far.write(Buffer.from(rest, 'latin1'));
          pipeline(client, far, client, () => far.destroy());
        } catch {
          client.destroy();
        }
      };
      client.on('data', read);
    });
    this.#server = server;
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(socket, resolve));
    chmodSync(socket, 0o600);
  }

  close(): void {
    this.#server?.close();
  }

  /** The owner adds this to the accounts that Home may use on an SSH host. Empty when ssh is missing. */
  publicKey(): string {
    const file = join(this.#folder, 'key.pub');
    return existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  }

  /** The fingerprint of the key that the host has now. This offers the host no key of Home, because the owner compares the fingerprint first. */
  async #keyOf({ target, port }: SshAddress): Promise<{ lines: string; fingerprint: string }> {
    const folder = mkdtempSync(join(tmpdir(), 'skydocked-scan-'));
    const file = join(folder, 'known');
    try {
      await run('ssh', ['-F', this.sshConfig, '-T', '-o', 'BatchMode=yes', '-o', 'PreferredAuthentications=none', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'HashKnownHosts=no', '-o', 'UpdateHostKeys=no', '-o', `UserKnownHostsFile=${file}`,
        ...(port === null ? [] : ['-p', port]), '--', target, 'exit'], { timeout: SCAN_WITHIN_MS }).catch(() => {});
      if (!existsSync(file)) {
        if (!this.isConnected) this.dial({ host: target, port: 22 });
        throw new BoxError('host_unreachable', 'Home cannot reach the SSH server of this host. Allow its address and port in the connector, and check that SSH is on.');
      }
      const { stdout } = await run('ssh-keygen', ['-l', '-f', file]);
      const fingerprint = /\b(SHA256:[\w+/]{43})/.exec(stdout)?.[1];
      if (fingerprint === undefined) throw new BoxError('host_denied', 'This host has an SSH key that Skydocked cannot read.');
      return { lines: readFileSync(file, 'utf8'), fingerprint };
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  /** Returns the fingerprint that the owner has to compare, or null when they trusted this one. */
  async trust(address: SshAddress, trusted: string | undefined): Promise<string | null> {
    const { lines, fingerprint } = await this.#keyOf(address);
    if (trusted === undefined) return fingerprint;
    if (trusted !== fingerprint) throw new BoxError('host_denied', 'The SSH host has another key than the one that you trusted. If you installed it again, remove the host and add it again.');
    const names = new Set(lines.split('\n').map((line) => line.split(' ')[0]));
    const others = existsSync(this.#knownHosts) ? readFileSync(this.#knownHosts, 'utf8').split('\n').filter((line) => line && !names.has(line.split(' ')[0])) : [];
    writeFileSync(this.#knownHosts, `${[...others, lines.trim()].join('\n')}\n`, { mode: 0o600 });
    return null;
  }

  get #knownHosts(): string {
    return join(this.#folder, 'known_hosts');
  }
}
