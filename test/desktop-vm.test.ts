import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { desktopVm } from '../src/boxes/desktop-vm.js';
import { BoxError } from '../src/boxes/types.js';

const ID = 'orbit-0123abcd';
const HOME = '/home/me/.agentd';
const USER_DATA = '#cloud-config\npassword: seed-secret\n';
const RAW = 'raw-hypervisor-output';
const can = (program: string, ...args: string[]) => process.platform !== 'win32' && spawnSync(program, args, { stdio: 'ignore' }).status === 0;
const hasPython = can('python3', '--version');
const hasPwsh = can('pwsh', '-NoProfile', '-Command', 'exit 0');

let folder: string;
const { PATH } = process.env;
const at = (...names: string[]) => join(folder, ...names);
const read = (name: string) => (existsSync(at(name)) ? readFileSync(at(name), 'utf8') : '');

function program(name: string, source: string) {
  writeFileSync(at('bin', name), source);
  chmodSync(at('bin', name), 0o755);
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'skydocked-vm-'));
  mkdirSync(at('bin'));
  mkdirSync(at('vms'));
  process.env.PATH = `${at('bin')}${delimiter}${PATH}`;
  process.env.VM_FAKE = folder;
  /* It hands the command to a shell as sshd does, so a setting on the command line would run. */
  program('ssh', `#!/bin/sh
printf '%s\\n' "$*" >> '${at('ssh.log')}'
[ -f '${at('ssh.error')}' ] && { cat '${at('ssh.error')}' >&2; exit 255; }
while [ "$1" != -- ]; do shift; done
shift 2
exec sh -c "$*"
`);
});

afterEach(() => {
  process.env.PATH = PATH;
  delete process.env.VM_FAKE;
  rmSync(folder, { recursive: true, force: true });
});

async function refusal(work: Promise<unknown>): Promise<BoxError> {
  const error = await work.then(() => null, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(BoxError);
  for (const secret of [RAW, 'seed-secret', folder]) expect((error as BoxError).message).not.toContain(secret);
  return error as BoxError;
}

type Vm = ReturnType<typeof desktopVm>;
type Fake = {
  connect(address?: string, settings?: Record<string, string>): Vm;
  /** The names of the VMs that the hypervisor lists. */
  names(): string[];
  addForeign(name: string): void;
  breakAt(step: number): void;
  steps(): number;
  guestAddress: { hostname: string; port: number };
};

const VBOXMANAGE = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const folder = process.env.VM_FAKE, file = path.join(folder, 'state.json');
const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : { vms: [], media: {}, steps: 0, breakAt: 0 };
const [command, ...args] = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
const fail = () => { fs.writeFileSync(file, JSON.stringify(state)); console.error('${RAW}'); process.exit(1); };
const find = (id) => state.vms.find((vm) => vm.uuid === id) ?? fail();
const reads = ['list', 'showvminfo', 'showmediuminfo', 'guestproperty'];
if (!reads.includes(command) && ++state.steps === state.breakAt) fail();
const listing = {
  vms: () => state.vms.map((vm) => '"' + vm.name + '" {' + vm.uuid + '}').join('\\n'),
  bridgedifs: () => 'Name:            wlan0\\nStatus:          Down\\n\\nName:            eth0\\nStatus:          Up\\n\\nName:            eth1\\nStatus:          Up\\n',
  hdds: () => Object.keys(state.media).filter((name) => !name.endsWith('.iso')).map((name) => 'Location:       ' + name).join('\\n'),
  dvds: () => Object.keys(state.media).filter((name) => name.endsWith('.iso')).map((name) => 'Location:       ' + name).join('\\n'),
};
const run = {
  list: () => listing[args[0]](),
  createvm: () => void state.vms.push({ name: option('--name'), uuid: option('--uuid'), state: 'poweroff', disks: [] }),
  clonemedium: () => { fs.copyFileSync(args[1], args[2]); state.media[args[1]] ??= 3072; state.media[args[2]] = 3072; },
  showmediuminfo: () => 'Capacity:       ' + state.media[args[1]] + ' MBytes',
  modifymedium: () => void (state.media[args[1]] = Number(option('--resize'))),
  closemedium: () => state.media[args[1]] ? void delete state.media[args[1]] : fail(),
  modifyvm: () => void Object.assign(find(args[0]), { nic: option('--nic1'), forward: args.includes('--natpf1') ? option('--natpf1') : '', bridge: args.includes('--bridgeadapter1') ? option('--bridgeadapter1') : '' }),
  storagectl: () => void find(args[0]),
  storageattach: () => { find(args[0]).disks.push(option('--medium')); state.media[option('--medium')] ??= 1; },
  startvm: () => void (find(args[0]).state = 'running'),
  controlvm: () => void (find(args[0]).state = args[1] === 'resume' ? 'running' : 'poweroff'),
  unregistervm: () => { if (find(args[0]).state !== 'poweroff' || args.length > 1) fail(); state.vms = state.vms.filter((vm) => vm.uuid !== args[0]); },
  showvminfo: () => { const vm = find(args[0]); return 'VMState="' + vm.state + '"\\nForwarding(0)="' + vm.forward + '"'; },
  guestproperty: () => fs.existsSync(path.join(folder, 'address')) ? 'Value: 10.0.0.8' : 'No value set!',
};
const output = run[command]();
fs.writeFileSync(file, JSON.stringify(state));
if (output) console.log(output);
`;

/** Just enough of the Hyper-V module to run the real program in PowerShell 7. */
const HYPER_V = String.raw`
$file = Join-Path $env:VM_FAKE 'state.json'
$global:s = if (Test-Path $file) { Get-Content -Raw $file | ConvertFrom-Json } else { '{"vms":[],"steps":0,"breakAt":0}' | ConvertFrom-Json }
function Save { $global:s | ConvertTo-Json -Depth 9 | Set-Content $file }
function Step { $global:s.steps++; Save; if ($global:s.steps -eq $global:s.breakAt) { throw '${RAW}' } }
function Get-VMHost { @{ VirtualMachinePath = $env:VM_FAKE } }
function Get-VMSwitch {
  @{ Name = 'Inside'; SwitchType = 'Internal'; Id = [guid]'c08cb7b8-9b3c-408e-8e30-5e16a3aeb444' }
  @{ Name = 'Office LAN'; SwitchType = 'External'; Id = [guid]::NewGuid() }
}
function Get-VM($Id) {
  if (Test-Path (Join-Path $env:VM_FAKE 'denied')) { Write-Error '${RAW}' -Category PermissionDenied -ErrorAction Stop }
  $global:s.vms | Where-Object { -not $Id -or $_.Id -eq $Id }
}
function Convert-VHD($Path, $DestinationPath, $VHDType) { Step; Copy-Item $Path $DestinationPath }
function Get-VHD($Path) { @{ Size = 3GB } }
function Resize-VHD($Path, $SizeBytes) { Step; if ($SizeBytes -ne 32GB) { throw 'size' } }
function New-VM($Name, $Generation, $MemoryStartupBytes, $VHDPath, $Path, $SwitchName) {
  Step
  $global:s.vms = @($global:s.vms) + [pscustomobject]@{ Id = [string][guid]::NewGuid(); Name = $Name; State = 'Off'; ConfigurationLocation = (Join-Path $Path $Name); Switch = $SwitchName }
  Save
  $global:s.vms[-1]
}
function Set-VM($VM, $ProcessorCount, [switch]$StaticMemory, $AutomaticStopAction) { Step }
function Add-VMDvdDrive($VM, $Path) { Step; if (-not (Test-Path $Path)) { throw 'seed' } }
function Get-VMHardDiskDrive($VM) { 'disk' }
function Set-VMFirmware($VM, $EnableSecureBoot, $SecureBootTemplate, $FirstBootDevice) { Step }
function Start-VM($VM) { Step; $VM.State = 'Running'; Save }
function Resume-VM($VM) { Step; $VM.State = 'Running'; Save }
function Stop-VM($VM, [switch]$TurnOff, [switch]$Force, [switch]$AsJob) { Step; $VM.State = 'Off'; Save; if ($AsJob) { Start-ThreadJob { } } }
function Remove-VM($VM, [switch]$Force) { Step; if ($VM.State -ne 'Off') { throw 'running' }; $global:s.vms = @($global:s.vms | Where-Object { $_.Id -ne $VM.Id }); Save }
function Get-VMNetworkAdapter($VM) { @{ IPAddresses = @(if (Test-Path (Join-Path $env:VM_FAKE 'address')) { 'fe80::1', '169.254.3.4', '10.0.0.8' }) } }
`;

function changeState(change: (state: { vms: Record<string, unknown>[]; steps: number; breakAt: number }) => void) {
  const state = JSON.parse(read('state.json') || '{"vms":[],"media":{},"steps":0,"breakAt":0}');
  change(state);
  writeFileSync(at('state.json'), JSON.stringify(state));
}
const stateOf = () => JSON.parse(read('state.json') || '{"vms":[],"steps":0}');
const shared = {
  names: () => stateOf().vms.map((vm: { name?: string; Name?: string }) => vm.name ?? vm.Name),
  steps: () => stateOf().steps as number,
  breakAt: (step: number) => changeState((state) => Object.assign(state, { steps: 0, breakAt: step, media: {} })),
};

function fakeVirtualBox(): Fake {
  program('VBoxManage', VBOXMANAGE);
  writeFileSync(at('image.vdi'), 'image');
  return {
    ...shared,
    connect: (address = 'local', settings = {}) => desktopVm({ platform: 'vb', address, settings: { image: at('image.vdi'), storage: at('vms'), ...settings } }, HOME),
    addForeign: (name) => changeState(({ vms }) => vms.push({ name, uuid: 'aaaaaaaa-0000-4000-8000-000000000000', state: 'running', disks: [] })),
    guestAddress: { hostname: '10.0.0.8', port: 22 },
  };
}

function fakeHyperV(): Fake {
  writeFileSync(at('stubs.ps1'), HYPER_V);
  /* Linux has no drive letters, so C:\\ becomes the folder of the test. */
  program('powershell.exe', `#!/bin/sh
printf '%s\\n' "$*" >> '${at('powershell.log')}'
sed 's#^\\$name = \\$q.id#foreach ($key in "image", "storage") { $q.$key = $q.$key.Replace("C:\\\\", "${folder}/") }; $name = $q.id#' > '${at('program.ps1')}'
exec pwsh -NoProfile -NonInteractive -Command ". '${at('stubs.ps1')}'; & ([scriptblock]::Create((Get-Content -Raw '${at('program.ps1')}')))"
`);
  writeFileSync(at('image.vhdx'), 'image');
  return {
    ...shared,
    connect: (address = 'local', settings = {}) => desktopVm({ platform: 'hv', address, settings: { image: 'C:\\image.vhdx', storage: 'C:\\vms', ...settings } }, HOME),
    addForeign: (name) => changeState(({ vms }) => vms.push({ Id: 'foreign', Name: name, State: 'Running', ConfigurationLocation: '/elsewhere' })),
    guestAddress: { hostname: '10.0.0.8', port: 22 },
  };
}

describe.each([
  { platform: 'VirtualBox', make: fakeVirtualBox, isReady: hasPython },
  { platform: 'Hyper-V', make: fakeHyperV, isReady: hasPwsh },
])('a VM on $platform', ({ platform, make, isReady }) => {
  const test = it.skipIf(!isReady);

  test.each(['local', 'ssh://me@lab:2222'])('is created, stopped, started and destroyed on %s', async (address) => {
    const fake = make();
    const vm = fake.connect(address);
    fake.addForeign('other');
    await vm.check();
    expect(fake.steps()).toBe(0);
    expect(await vm.status(ID)).toBe('missing');
    expect((await refusal(vm.start(ID))).kind).toBe('missing');

    await vm.create(ID, USER_DATA);
    expect(await vm.status(ID)).toBe('running');
    expect(read(`vms/${ID}/seed.iso`)).toContain('seed-secret');
    const isNat = platform === 'VirtualBox' && address === 'local';
    if (!isNat) expect((await refusal(vm.guest(ID))).kind).toBe('not_running');
    writeFileSync(at('address'), '');
    expect(await vm.guest(ID)).toEqual(isNat ? { hostname: '127.0.0.1', port: expect.any(Number) } : fake.guestAddress);

    await vm.stop(ID);
    await vm.stop(ID);
    expect(await vm.status(ID)).toBe('stopped');
    expect((await refusal(vm.guest(ID))).kind).toBe('not_running');
    await vm.start(ID);
    await vm.start(ID);
    expect(await vm.status(ID)).toBe('running');
    expect((await refusal(vm.create(ID, USER_DATA))).kind).toBe('exists');

    await vm.destroy(ID);
    await vm.destroy(ID);
    expect(await vm.status(ID)).toBe('missing');
    expect(fake.names()).toEqual(['other']);
    expect(existsSync(at('vms', ID))).toBe(false);
    expect(read(platform === 'VirtualBox' ? 'image.vdi' : 'image.vhdx')).toBe('image');
  });

  test('never touches the VM or the folder of somebody else', async () => {
    const fake = make();
    const vm = fake.connect();
    const refuses = async () => {
      for (const act of ['create', 'status', 'start', 'stop', 'guest', 'destroy'] as const) expect((await refusal(vm[act](ID, USER_DATA))).kind).toBe('exists');
      expect(fake.steps()).toBe(0);
    };
    fake.addForeign(ID);
    await refuses();
    expect(fake.names()).toEqual([ID]);

    changeState((state) => void (state.vms = []));
    mkdirSync(at('vms', ID));
    writeFileSync(at('vms', ID, '.skydocked'), 'the marker of another home');
    writeFileSync(at('vms', ID, 'photos.vdi'), '');
    await refuses();
    expect(existsSync(at('vms', ID, 'photos.vdi'))).toBe(true);
  });

  test('leaves nothing behind when a create breaks at any step', async () => {
    const fake = make();
    const vm = fake.connect();
    await vm.create(ID, USER_DATA);
    const steps = fake.steps();
    expect(steps).toBeGreaterThan(5);
    await vm.destroy(ID);
    for (let step = 1; step <= steps; step++) {
      fake.breakAt(step);
      expect((await refusal(vm.create(ID, USER_DATA))).kind).toBe('engine_failed');
      await vm.destroy(ID);
      expect(fake.names(), `after step ${step}`).toEqual([]);
      expect(existsSync(at('vms', ID))).toBe(false);
    }
  });

  test('destroys what a killed create left', async () => {
    const fake = make();
    const vm = fake.connect();
    await vm.create(ID, USER_DATA);
    const marker = read(`vms/${ID}/.skydocked`);
    await vm.destroy(ID);
    mkdirSync(at('vms', ID));
    writeFileSync(at('vms', ID, '.skydocked'), marker);
    expect(await vm.status(ID)).toBe('missing');
    expect((await refusal(vm.create(ID, USER_DATA))).kind).toBe('exists');
    await vm.destroy(ID);
    expect(existsSync(at('vms', ID))).toBe(false);
  });

  test('names a missing image, folder or network', async () => {
    const fake = make();
    const missing = platform === 'VirtualBox' ? { image: at('none.vdi'), storage: at('none') } : { image: 'C:\\none.vhdx', storage: 'C:\\none' };
    expect((await refusal(fake.connect('local', { image: missing.image }).check())).kind).toBe('image_missing');
    expect((await refusal(fake.connect('local', { storage: missing.storage }).check())).message).toMatch(/storage/);
    expect((await refusal(fake.connect('ssh://me@lab', { bridge: 'nope' }).check())).message).toMatch(/network/);
  });

  test('keeps settings, the seed and shell code off the command line', async () => {
    const fake = make();
    const vm = fake.connect('ssh://me@lab', { network: `'; touch ${at('hacked')}; $(touch ${at('hacked')})` });
    expect((await refusal(vm.create(ID, USER_DATA))).message).toMatch(/network/);
    expect(existsSync(at('hacked'))).toBe(false);
    const log = read('ssh.log');
    expect(log).toContain('StrictHostKeyChecking=yes');
    for (const text of ['hacked', 'image', Buffer.from('seed-secret').toString('base64').slice(0, 8)]) expect(log).not.toContain(text);
  });
});

describe('the way to a hypervisor', () => {
  const connect = (address: string, settings = {}) => desktopVm({ platform: 'vb', address, settings: { image: '/image.vdi', ...settings } }, HOME);

  it.skipIf(process.platform === 'win32').each([
    ['Permission denied (publickey).', 'host_denied'],
    ['Host key verification failed.', 'host_denied'],
    ['connect to host lab port 22: Connection refused', 'host_unreachable'],
  ])('explains "%s"', async (stderr, kind) => {
    writeFileSync(at('ssh.error'), `${stderr} ${RAW}\n`);
    expect((await refusal(connect('ssh://me@lab').check())).kind).toBe(kind);
  });

  it.skipIf(!hasPwsh)('tells a user without Hyper-V rights what is missing', async () => {
    const fake = fakeHyperV();
    writeFileSync(at('denied'), '');
    expect((await refusal(fake.connect().check())).kind).toBe('host_denied');
  });

  it('refuses unsafe addresses, ids and paths before it runs anything', async () => {
    for (const address of ['ssh://lab', 'ssh://-oProxyCommand=x@lab', 'unix:///run/x', 'ssh://me@lab:99999']) expect((await refusal(connect(address).check())).kind).toBe('host_denied');
    for (const id of ['orbit-../x', 'other', 'orbit-']) expect((await refusal(connect('local').destroy(id))).kind).toBe('host_denied');
    for (const image of ['image.vdi', '', '/a\nb.vdi']) expect((await refusal(connect('local', { image }).check())).kind).toBe('image_missing');
    expect((await refusal(connect('local', { storage: 'vms' }).check())).kind).toBe('engine_failed');
    expect(read('ssh.log')).toBe('');
  });
});
