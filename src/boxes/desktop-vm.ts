import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { parseHostAddress } from './address.js';
import { hyperV } from './desktop-vm-hyperv.js';
import { seedIso } from './vm-seed.js';
import { virtualBox } from './desktop-vm-virtualbox.js';
import { BoxError, type BoxState } from './types.js';

type Host = { platform: 'hv' | 'vb'; address: string; settings: Record<string, string> };
type Operation = 'check' | 'create' | 'status' | 'start' | 'stop' | 'destroy' | 'guest';

function ssh(address: string) {
  if (address === 'local') return [];
  const parsed = parseHostAddress(address);
  if (parsed?.kind !== 'ssh' || !parsed.target.includes('@') || (parsed.port && (+parsed.port < 1 || +parsed.port > 65535))) {
    throw new BoxError('host_denied', 'Use local or ssh://user@host for the hypervisor.');
  }
  return [
    'ssh', '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ForwardAgent=no',
    '-o', 'ClearAllForwardings=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15',
    ...(parsed.port ? ['-p', parsed.port] : []), '--', parsed.target,
  ];
}

function execute([file, ...args]: string[], input: string, operation: Operation, engine: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(file!, args, {
      windowsHide: true, timeout: operation === 'create' ? 900_000 : 180_000, maxBuffer: 64 * 1024,
    }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout.trim());
      if (file === 'ssh' && error.code === 255) {
        if (/permission denied|host key|identification has changed/i.test(stderr)) {
          return reject(new BoxError('host_denied', 'Verify the hypervisor host key and SSH agent access.'));
        }
        return reject(new BoxError('host_unreachable', 'Cannot reach the hypervisor over SSH.'));
      }
      reject(new BoxError('engine_failed', `Cannot run ${engine} on the hypervisor. Check installation and permissions.`));
    });
    // execFile reports failures, including an early exit before the seed was read.
    child.stdin?.on('error', () => {}).end(input);
  });
}

function failure(result: string, engine: string, operation: Operation): BoxError {
  switch (result) {
    case 'denied': return new BoxError('host_denied', `This user may not manage ${engine}. Add the user to the Hyper-V Administrators group.`);
    case 'no-image': return new BoxError('image_missing', 'Check the bootable cloud image path on the hypervisor.');
    case 'no-network': return new BoxError('engine_failed', 'Select an available hypervisor network with DHCP.');
    case 'no-storage': return new BoxError('engine_failed', 'Select an existing writable storage directory on the hypervisor.');
    case 'conflict': return new BoxError('exists', 'The VM name or directory belongs to another machine.');
    case 'missing': return new BoxError('missing', 'The virtual machine is missing.');
    case 'waiting': return new BoxError('not_running', 'Waiting for a guest IP address. Check DHCP and guest integration services.');
    default: return new BoxError('engine_failed', `${engine} failed to ${operation} the VM. Check hypervisor permissions and configuration.`);
  }
}

const psLoader = Buffer.from('& ([scriptblock]::Create([Console]::In.ReadToEnd()))', 'utf16le').toString('base64');

export function desktopVm(host: Host, home: string) {
  const { image = '', storage = '' } = host.settings;
  const network = host.settings.bridge || host.settings.network || '';
  const remote = host.address !== 'local';
  const hv = host.platform === 'hv';
  const engine = hv ? 'Hyper-V PowerShell' : 'VirtualBox with Python 3';
  const windows = /^[a-z]:[\\/]/i.test(image);

  async function run(operation: Operation, id: string, userData?: string) {
    if (operation !== 'check' && !/^orbit-[a-f0-9]{1,57}$/.test(id)) {
      throw new BoxError('host_denied', 'Invalid virtual machine identifier.');
    }
    const prefix = ssh(host.address);
    if (!(windows || (!hv && image.startsWith('/'))) || /[\x00-\x1f]/.test(image + network + storage)) {
      throw new BoxError('image_missing', 'Use an absolute cloud image path on the hypervisor.');
    }
    if (storage && !(windows ? /^[a-z]:[\\/]/i : /^\//).test(storage)) throw failure('no-storage', engine, operation);
    const request = {
      operation, id, image, network, storage, remote,
      owner: createHash('sha256').update(JSON.stringify([home, host.platform, id])).digest('hex'),
      seed: operation === 'create' ? seedIso(id, userData!).toString('base64') : undefined,
    };
    const encoded = Buffer.from(JSON.stringify(request)).toString('base64');
    // SSH joins the remote argv with spaces. Keep every host setting and the seed off that command line.
    const result = hv
      ? await execute([...prefix, 'powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', psLoader],
        `$request = '${encoded}'\n${hyperV}`, operation, engine)
      : await execute([...prefix, windows ? 'python' : 'python3', '-I', '-'],
        `request = '${encoded}'\n${virtualBox}`, operation, engine);
    if (operation === 'status' || operation === 'guest') return result;
    if (result !== 'ok') throw failure(result, engine, operation);
  }

  return {
    async check() { await run('check', ''); },
    async create(id: string, userData: string) { await run('create', id, userData); },
    async status(id: string): Promise<BoxState | 'missing'> {
      const state = await run('status', id);
      switch (state) {
        case 'missing': case 'running': case 'starting': case 'stopped': case 'unhealthy': return state;
        default: throw failure(state ?? '', engine, 'status');
      }
    },
    async start(id: string) { await run('start', id); },
    async stop(id: string) { await run('stop', id); },
    async destroy(id: string) { await run('destroy', id); },
    async guest(id: string) {
      const result = await run('guest', id) ?? '';
      const [hostname, rawPort] = result.split(':');
      const port = Number(rawPort);
      const nat = !hv && !remote;
      if (!hostname || !isIPv4(hostname) || result !== `${hostname}:${port}` ||
        (nat ? hostname !== '127.0.0.1' || !Number.isInteger(port) || port < 1024 || port > 65535
          : port !== 22 || /^(0\.|127\.|169\.254\.)/.test(hostname) || Number(hostname.split('.')[0]) >= 224)) {
        throw failure(result, engine, 'guest');
      }
      return { hostname, port };
    },
  };
}
