import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parseHostAddress } from './address.js';
import { DockerHost } from './docker-host.js';
import type { Destination } from '../home-route.js';
import type { Platform } from './types.js';
import { PROOF_NAMESPACE, statementOf } from './vm-proof.js';

const run = promisify(execFile);
const USER = 'orbit';
export const FAILED_MARK = '/var/lib/skydocked-failed';
/* ssh adds a dot and 16 characters to this name while it opens the socket, and a socket path has at most 107 bytes. */
const LONGEST_CONTROL_PATH = 85;

const GUEST_TOOLS: Partial<Record<Platform, string>> = { hv: 'hyperv-daemons', vs: 'open-vm-tools', pve: 'qemu-guest-agent', nas: 'qemu-guest-agent' };

/** Where the ssh of a VM answers. `via` is the ssh address of the host when only that host can reach the VM. */
export type Guest = { hostname: string; port: number; via?: string };

export type VmKeys = { userKey: string; hostKey: string; hostPublicKey: string };

const folderOf = (home: string, id: string) => join(home, 'box-keys', id);

/** Each VM gets its own keys. The VM learns its host key from Skydocked, so the first connection is checked too. */
export async function makeKeys(home: string, id: string, of?: { host: string; port: number }): Promise<VmKeys> {
  const folder = folderOf(home, id);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const make = (name: string) => run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `skydocked-${name}`, '-f', join(folder, name)], { windowsHide: true });
  await Promise.all([make('user'), make('host')]);
  const read = (name: string) => readFileSync(join(folder, name), 'utf8').trim();
  const keys = { userKey: read('user.pub'), hostKey: read('host'), hostPublicKey: read('host.pub') };
  if (of) {
    writeFileSync(join(folder, 'statement'), statementOf(of));
    await run('ssh-keygen', ['-Y', 'sign', '-n', PROOF_NAMESPACE, '-f', join(folder, 'host'), join(folder, 'statement')], { windowsHide: true });
    writeFileSync(join(folder, 'proof.json'), JSON.stringify({ of, proof: read('statement.sig') }), { mode: 0o600 });
    for (const name of ['statement', 'statement.sig']) rmSync(join(folder, name));
  }
  rmSync(join(folder, 'host'));
  const [type, key] = keys.hostPublicKey.split(' ');
  writeFileSync(join(folder, 'known_hosts'), `${id} ${type} ${key}\n`, { mode: 0o600 });
  return keys;
}

/** What a connector needs to know that Skydocked made this VM. */
export function proofOf(home: string, id: string): NonNullable<Destination['vm']> {
  return JSON.parse(readFileSync(join(folderOf(home, id), 'proof.json'), 'utf8')) as NonNullable<Destination['vm']>;
}

export const forgetKeys = (home: string, id: string) => rmSync(folderOf(home, id), { recursive: true, force: true });

const indented = (text: string, by: number) => text.split('\n').map((line) => ' '.repeat(by) + line).join('\n');

/** What the VM does when it starts for the first time: it builds the box image from the source of Skydocked, behind the firewall of scripts/proxmox-box-host.sh. */
export function userData({ userKey, hostKey, hostPublicKey }: VmKeys, platform: Platform, repository: string): string {
  const [url, ref] = repository.split('#');
  const tools = GUEST_TOOLS[platform];
  const source = '/opt/skydocked-source';
  return `#cloud-config
ssh_deletekeys: true
ssh_genkeytypes: []
ssh_keys:
  ed25519_private: |
${indented(hostKey, 4)}
  ed25519_public: ${hostPublicKey}
disable_root: true
ssh_pwauth: false
groups: [docker]
users:
  - name: ${USER}
    shell: /bin/bash
    lock_passwd: true
    groups: [docker]
    ssh_authorized_keys:
      - ${userKey}
package_update: true
packages: [git${tools ? `, ${tools}` : ''}]
runcmd:
${tools === 'qemu-guest-agent' ? '  - [systemctl, start, --no-block, qemu-guest-agent]\n' : ''}  - |
    rm -rf ${source}
    { git clone --quiet --depth 1 --branch '${ref}' '${url}' ${source} &&
      bash ${source}/scripts/proxmox-box-host.sh --lan-only --ssh-key '${userKey}' --image-context ${source}; } || touch ${FAILED_MARK}
    rm -rf ${source}
`;
}

/* Windows does not search PATH for a ProxyCommand. */
const SSH = process.platform === 'win32' ? `${(process.env.SystemRoot ?? 'C:/Windows').replaceAll('\\', '/')}/System32/OpenSSH/ssh.exe` : 'ssh';

/** Signs in to the host as the user does, with their own keys. ProxyJump does not pass BatchMode on, so it could wait for a password forever. */
function through(via: string, config?: string): string {
  const host = parseHostAddress(via);
  if (host?.kind !== 'ssh') throw new Error(`${via} is not an ssh address`);
  return `ProxyCommand=${SSH}${config === undefined ? '' : ` -F "${config}"`} -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=6 ${host.port === null ? '' : `-p ${host.port} `}-W [%h]:%p ${host.target}`;
}

/** Docker inside the VM, through ssh with the keys of this VM only. */
export function dockerIn(home: string, id: string, { hostname, port, via }: Guest, network?: { sshConfig: string; proxyFor(id: string): string }): DockerHost {
  const folder = folderOf(home, id);
  const control = join(folder, 'ssh');
  const options = [
    `IdentityFile="${join(folder, 'user')}"`, 'IdentitiesOnly=yes', 'IdentityAgent=none', `UserKnownHostsFile="${join(folder, 'known_hosts')}"`, 'GlobalKnownHostsFile=none', `HostKeyAlias=${id}`,
    ...(via === undefined ? (network ? [network.proxyFor(id)] : []) : [through(via, network?.sshConfig)]),
    ...(process.platform !== 'win32' && !/[\s%$"]/.test(control) && control.length <= LONGEST_CONTROL_PATH ? ['ControlMaster=auto', 'ControlPersist=60', `ControlPath=${control}`] : ['ControlMaster=no', 'ControlPath=none']),
  ];
  return new DockerHost({ kind: 'ssh', target: `${USER}@${hostname}`, port: String(port) }, '', ['ssh', ...(network ? ['-F', network.sshConfig] : []), ...options.flatMap((option) => ['-o', option])]);
}
