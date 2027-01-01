import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { parseHostAddress } from './address.js';
import { hyperV } from './desktop-vm-hyperv.js';
import { seedIso } from './vm-seed.js';
import { virtualBox } from './desktop-vm-virtualbox.js';
import { BoxError, type BoxState } from './types.js';
import type { Guest } from './vm-guest.js';
import { debianImage, DOWNLOAD_WITHIN_MS, inTurn } from './vm-image.js';

type Host = { platform: 'hv' | 'vb'; address: string; settings: Record<string, string> };
type Operation = 'check' | 'image' | 'create' | 'status' | 'start' | 'stop' | 'destroy' | 'guest';

function ssh(address: string, config?: string) {
  if (address === 'local') return [];
  const parsed = parseHostAddress(address);
  if (parsed?.kind !== 'ssh' || !parsed.target.includes('@') || (parsed.port && (+parsed.port < 1 || +parsed.port > 65535))) {
    throw new BoxError('host_denied', 'Use local or ssh://user@host for the hypervisor.');
  }
  return [
    'ssh', ...(config === undefined ? [] : ['-F', config]), '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ForwardAgent=no',
    '-o', 'ClearAllForwardings=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15',
    ...(parsed.port ? ['-p', parsed.port] : []), '--', parsed.target,
  ];
}

const WITHIN_MS: Partial<Record<Operation, number>> = { image: DOWNLOAD_WITHIN_MS, create: 900_000 };

/** The program could not run at all. */
class CannotRun extends BoxError {}

function execute([file, ...args]: string[], input: string, operation: Operation, engine: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(file!, args, {
      windowsHide: true, timeout: WITHIN_MS[operation] ?? 180_000, maxBuffer: 64 * 1024,
    }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout.trim());
      if (file === 'ssh' && error.code === 255) {
        if (/permission denied|host key|identification has changed/i.test(stderr)) {
          return reject(new BoxError('host_denied', 'Verify the hypervisor host key and SSH agent access.'));
        }
        return reject(new BoxError('host_unreachable', 'Cannot reach the hypervisor over SSH.'));
      }
      if (error.killed) return reject(new BoxError('engine_failed', `${engine} did not finish in time.`));
      reject(new CannotRun('engine_failed', `Cannot run ${engine} on the hypervisor. Check installation and permissions.`));
    });
    // execFile reports failures, including an early exit before the seed was read.
    child.stdin?.on('error', () => {}).end(input);
  });
}

function failure(result: string, engine: string, operation: Operation): BoxError {
  switch (result) {
    case 'denied': return new BoxError('host_denied', `This user may not manage ${engine}. Add the user to the Hyper-V Administrators group.`);
    case 'no-image': return new BoxError('image_missing', 'Check the bootable cloud image path on the hypervisor.');
    case 'no-download': return new BoxError('image_missing', 'The hypervisor could not download the Debian image. Check its internet connection and its free disk space, then try again.');
    case 'no-engine': return new BoxError('engine_failed', 'Cannot find VirtualBox on the hypervisor. Install it, then try again.');
    case 'no-network': return new BoxError('engine_failed', 'Hyper-V has no such virtual switch. Check the virtual switch setting, or leave it empty.');
    case 'no-storage': return new BoxError('engine_failed', 'Select an existing writable storage directory on the hypervisor.');
    case 'conflict': return new BoxError('exists', 'The VM name or directory belongs to another machine.');
    case 'missing': return new BoxError('missing', 'The virtual machine is missing.');
    case 'waiting': return new BoxError('not_running', 'Waiting for a guest IP address. Check DHCP and guest integration services.');
    default: return new BoxError('engine_failed', `${engine} failed to ${operation} the VM. Check hypervisor permissions and configuration.`);
  }
}

const psLoader = Buffer.from('& ([scriptblock]::Create([Console]::In.ReadToEnd()))', 'utf16le').toString('base64');

const isWindowsPath = (path: string) => /^[a-z]:[\\/]/i.test(path);

/** `sshConfig` replaces the ssh settings of the user. */
export function desktopVm(host: Host, home: string, sshConfig?: string) {
  const { image = '', storage = '', network = '' } = host.settings;
  const hv = host.platform === 'hv';
  const engine = hv ? 'Hyper-V PowerShell' : 'VirtualBox with Python 3';
  const known = image || storage;
  const windows = hv || isWindowsPath(known);
  const isPath = (path: string) => path === '' || (windows ? isWindowsPath(path) : path.startsWith('/'));
  /* Without a path nothing tells which system the host runs. */
  const pythons = windows ? ['python'] : known ? ['python3'] : ['python3', 'python'];

  async function launch(prefix: string[], request: string, operation: Operation): Promise<string> {
    // SSH joins the remote argv with spaces. Keep every host setting and the seed off that command line.
    if (hv) {
      return execute([...prefix, 'powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', psLoader],
        `$request = '${request}'\n${hyperV}`, operation, engine);
    }
    let problem: unknown;
    for (const python of pythons) {
      try {
        return await execute([...prefix, python, '-I', '-'], `request = '${request}'\n${virtualBox}`, operation, engine);
      } catch (error) {
        if (!(error instanceof CannotRun)) throw error;
        problem = error;
      }
    }
    throw problem;
  }

  async function ask(operation: Operation, id: string, more: object = {}): Promise<string> {
    if (operation !== 'check' && !/^orbit-[a-f0-9]{1,57}$/.test(id)) {
      throw new BoxError('host_denied', 'Invalid virtual machine identifier.');
    }
    const prefix = ssh(host.address, sshConfig);
    if (!isPath(image) || /[\x00-\x1f]/.test(image + network + storage)) {
      throw new BoxError('image_missing', 'Use an absolute cloud image path on the hypervisor.');
    }
    if (!isPath(storage)) throw failure('no-storage', engine, operation);
    const request = {
      operation, id, image, network, storage,
      owner: createHash('sha256').update(JSON.stringify([home, host.platform, id])).digest('hex'),
      ...more,
    };
    return launch(prefix, Buffer.from(JSON.stringify(request)).toString('base64'), operation);
  }

  async function run(operation: Operation, id: string, more?: object): Promise<void> {
    const result = await ask(operation, id, more);
    if (result !== 'ok') throw failure(result, engine, operation);
  }

  return {
    async check() { await run('check', ''); },
    async create(id: string, userData: string) {
      const seed = { seed: seedIso(id, userData).toString('base64') };
      if (image) return run('create', id, seed);
      await inTurn(JSON.stringify([host.platform, host.address, storage]), async () => {
        const result = await ask('create', id, seed);
        if (result === 'ok') return;
        if (result !== 'no-image') throw failure(result, engine, 'create');
        await run('image', id, await debianImage(hv ? 'raw' : 'tar.xz'));
        await run('create', id, seed);
      });
    },
    async status(id: string): Promise<BoxState | 'missing'> {
      const state = await ask('status', id);
      switch (state) {
        case 'missing': case 'running': case 'starting': case 'stopped': case 'unhealthy': return state;
        default: throw failure(state, engine, 'status');
      }
    },
    async start(id: string) { await run('start', id); },
    async stop(id: string) { await run('stop', id); },
    async destroy(id: string) { await run('destroy', id); },
    async guest(id: string): Promise<Guest> {
      const result = await ask('guest', id);
      const [hostname, rawPort] = result.split(':');
      const port = Number(rawPort);
      if (!hostname || !isIPv4(hostname) || result !== `${hostname}:${port}` ||
        (hv ? port !== 22 || /^(0\.|127\.|169\.254\.)/.test(hostname) || Number(hostname.split('.')[0]) >= 224
          : hostname !== '127.0.0.1' || !Number.isInteger(port) || port < 1024 || port > 65535)) {
        throw failure(result, engine, 'guest');
      }
      /* The private network of the hypervisor ends there. */
      return { hostname, port, ...(host.address !== 'local' && { via: host.address }) };
    },
  };
}
