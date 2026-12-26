import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseHostAddress } from '../src/boxes/address.js';
import { DockerHost } from '../src/boxes/docker-host.js';
import { DockerHostProvider, IMAGE } from '../src/boxes/docker-provider.js';
import { ApiClient } from '../src/client.js';
import { becomes, boxProviderContract, newBoxName } from './box-contract.js';

const host = parseHostAddress(process.env.ORBIT_BOX_TEST_HOST ?? '');

/** Needs a real Docker host with the box image: `ORBIT_BOX_TEST_HOST=unix:///var/run/docker.sock npx vitest run test/boxes-live.test.ts` */
describe.skipIf(host === null)('a real Docker host', () => {
  const folder = mkdtempSync(join(tmpdir(), 'orbit-box-'));
  afterAll(() => rm(folder, { recursive: true, force: true }));
  const connect = () => {
    if (!host) throw new Error('set ORBIT_BOX_TEST_HOST');
    return new DockerHostProvider(new DockerHost(host, folder));
  };

  const docker = (...command: string[]) => execFileSync('docker', ['--host', process.env.ORBIT_BOX_TEST_HOST ?? '', ...command], { encoding: 'utf8' }).trim();

  it('deletes the container that it made to read the covers, but not the one that another computer uses', async () => {
    const name = newBoxName();
    const label = `orbit.probe=${name}`;
    const theirs = `orbit-probe-${randomBytes(6).toString('hex')}`;
    const provider = connect();
    try {
      docker('create', '--name', theirs, '--label', label, '--tmpfs', '/workspace', '--tmpfs', '/home/orbit', IMAGE);
      await provider.createBox({ name });
      expect(docker('ps', '--all', '--filter', `label=${label}`, '--format', '{{.Names}}')).toBe(theirs);
    } finally {
      docker('rm', theirs);
      await provider.destroyBox(name);
      provider.close();
    }
  });

  describe('keeps the contract', () => {
    boxProviderContract(async () => connect());
  });

  describe('runs a box', () => {
    const name = newBoxName();
    let provider: DockerHostProvider;
    let desktopUrl: URL;
    beforeAll(async () => {
      provider = connect();
      await provider.createBox({ name });
      await becomes(provider, name, 'running');
      desktopUrl = new URL((await provider.connectUrl(name)).desktopUrl);
    });
    afterAll(async () => {
      await provider.destroyBox(name);
      provider.close();
    });
    const socketAt = (path: string) => new URL(path, desktopUrl.href.replace('http:', 'ws:'));
    const firstMessage = (address: URL) =>
      new Promise<string>((resolve, reject) => {
        const socket = new WebSocket(address);
        socket.binaryType = 'arraybuffer';
        socket.onmessage = ({ data }) => {
          resolve(Buffer.from(data as ArrayBuffer).toString());
          socket.close();
        };
        socket.onerror = () => reject(new Error('the box refused the connection'));
      });

    it('answers that agentd and the desktop are up', async () => {
      expect(await (await fetch(new URL('/healthz', desktopUrl))).json()).toEqual({ agentd: true, desktop: true });
    });

    it('shows the desktop to a ticket, and to nothing else', async () => {
      expect(await (await fetch(desktopUrl)).text()).toContain('noVNC');
      const path = new URLSearchParams(desktopUrl.hash.slice(1)).get('path') ?? '';
      expect(await firstMessage(socketAt(path))).toMatch(/^RFB 003/);
      await expect(firstMessage(socketAt('socket'))).rejects.toThrow('refused');
      await expect(firstMessage(socketAt(path.replace(/\d{13}/, (expires) => String(Number(expires) + 1))))).rejects.toThrow('refused');
      await expect(firstMessage(socketAt(`socket?ticket=1.${'0'.repeat(64)}`))).rejects.toThrow('refused');
      expect((await fetch(new URL('/desktop/..%2f..%2fetc/passwd', desktopUrl))).status).toBe(404);
    });

    it('refuses the API without the token', async () => {
      expect((await fetch(new URL('/v1/tools', desktopUrl))).status).toBe(401);
    });

    describe('inside', () => {
      const inBox = (...command: string[]) => docker('exec', `orbit-box-${name}`, ...command);

      /* agentd proves the address that a client reached, and an ssh tunnel has a port of its own. */
      it.skipIf(host?.kind !== 'unix')('lets a client with the token use agentd', async () => {
        const api = new ApiClient(desktopUrl.origin, inBox('cat', '/home/orbit/.agentd/token'));
        expect(await api.call('GET', '/v1/tools')).toHaveProperty('tools');
      });

      it('has a sandbox that can run the commands of a Bot', () => {
        const listTools = `
          const authorization = 'Bearer ' + require('node:fs').readFileSync('/home/orbit/.agentd/token', 'utf8');
          fetch('http://127.0.0.1:7717/v1/tools', { headers: { authorization } }).then(async (answer) => console.log(await answer.text()));`;
        const { tools } = JSON.parse(inBox('node', '--eval', listTools)) as { tools: { name: string }[] };
        expect(tools).toContainEqual(expect.objectContaining({ name: 'run_command', available: true }));
      });

      it('has agentctl in its terminal', () => {
        expect(inBox('agentctl', 'status')).toMatch(/^daemon +running/);
      });

      it('opens no port and no abstract socket that leads to the screen', () => {
        const ports = inBox('cat', '/proc/net/tcp', '/proc/net/tcp6')
          .split('\n')
          .map((line) => line.trim().split(/\s+/))
          .filter(([, local, , state]) => state === '0A' && !local?.startsWith('0B00007F'))
          .map(([, local]) => Number.parseInt(local?.split(':')[1] ?? '', 16));
        expect(ports.sort()).toEqual([7717, Number(inBox('printenv', 'ORBIT_BOX_PORT'))]);
        expect(inBox('cat', '/proc/net/unix')).not.toContain('@');
      });

      it('has no capability on the host', () => {
        expect(inBox('grep', '-E', 'CapBnd|NoNewPrivs', '/proc/self/status')).toBe('CapBnd:\t0000000000000000\nNoNewPrivs:\t1');
      });

      it('cannot change a kernel setting of the host, not even as root of its own namespace', () => {
        const writable = ['sh', '-c', 'id -u; for file in /proc/sys/kernel/core_pattern /proc/sysrq-trigger; do (: >> "$file") 2>/dev/null && echo "$file"; done; true'];
        expect(inBox(...writable)).toBe('1000');
        expect(inBox('unshare', '--user', '--map-root-user', '--net', ...writable)).toBe('0');
      });

      it('keeps the covers of Docker outside /proc', () => {
        const covers = (container: string) => JSON.parse(docker('inspect', '--format', '{{json .HostConfig.MaskedPaths}}', container)) as string[];
        const plain = docker('create', IMAGE);
        try {
          expect(covers(`orbit-box-${name}`)).toEqual(covers(plain).filter((path) => !path.startsWith('/proc/')));
        } finally {
          docker('rm', '--volumes', plain);
        }
      });
    });
  });
});
