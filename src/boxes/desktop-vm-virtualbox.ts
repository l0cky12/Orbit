// The same host-side program runs locally and over SSH. Only VBoxManage sees VM paths as arguments.
export const virtualBox = String.raw`
import base64, json, os, re, shutil, socket, subprocess, time, uuid
from pathlib import Path

q = json.loads(base64.b64decode(request))
action, name, owner = q['operation'], q['id'], q['owner']
image = Path(q['image'])
storage = Path(q['storage']) if q['storage'] else Path.home()
root = storage / name
marker = root / '.skydocked'
disk, seed = root / 'system.vdi', root / 'seed.iso'
machine = str(uuid.UUID(owner[:32], version=4))
binary = shutil.which('VBoxManage')
if not binary and os.name == 'nt':
    binary = str(Path(os.environ['ProgramFiles']) / 'Oracle/VirtualBox/VBoxManage.exe')

def vbox(*args):
    return subprocess.run([binary, *args], check=True, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, encoding='utf-8').stdout

def inventory():
    return re.findall(r'^"(.*)" \{([a-fA-F0-9-]+)\}$', vbox('list', 'vms'), re.M)

def info():
    return vbox('showvminfo', machine, '--machinereadable')

def state(details):
    match = re.search(r'^VMState="([^"]+)"', details, re.M)
    return match.group(1) if match else 'unknown'

def media(listing):
    return [Path(found) for found in re.findall(r'^Location:\s+(.+)$', vbox('list', listing), re.M)]

def capacity():
    return int(re.search(r'^Capacity:\s+(\d+) MBytes', vbox('showmediuminfo', 'disk', str(disk)), re.M).group(1))

def cleanup():
    if (name, machine) in inventory():
        if state(info()) not in ('poweroff', 'aborted', 'saved', 'aborted-saved'):
            vbox('controlvm', machine, 'poweroff')
        vbox('unregistervm', machine)
    # --delete also removes disks the operator may have attached later.
    for kind, listing, path in [('disk', 'hdds', disk), ('dvd', 'dvds', seed)]:
        if path in media(listing):
            vbox('closemedium', kind, str(path))
    shutil.rmtree(root)

def bridge():
    for item in re.split(r'\n\s*\n', vbox('list', 'bridgedifs')):
        adapter = re.search(r'^Name:\s+(.+)$', item, re.M)
        if adapter and re.search(r'^Status:\s+Up\s*$', item, re.M | re.I):
            if not q['network'] or q['network'] == adapter.group(1):
                return adapter.group(1)

def provision(adapter):
    root.mkdir(mode=0o700)
    marker.write_text(owner)
    try:
        seed.write_bytes(base64.b64decode(q['seed']))
        vbox('createvm', '--name', name, '--uuid', machine, '--basefolder', str(root),
             '--ostype', 'Ubuntu_64', '--register')
        known = image in media('hdds')
        vbox('clonemedium', 'disk', str(image), str(disk), '--format', 'VDI')
        # Cloning also registers the image, which would refuse a newer image at the same path.
        if not known:
            vbox('closemedium', 'disk', str(image))
        # VirtualBox 7.2 loses a new size when another command follows before the size is read back.
        for _ in range(5):
            if capacity() >= 32768: break
            vbox('modifymedium', 'disk', str(disk), '--resize', '32768')
        else:
            raise RuntimeError
        if adapter:
            nic = ['--nic1', 'bridged', '--bridgeadapter1', adapter]
        else:
            with socket.socket() as sock:
                sock.bind(('127.0.0.1', 0))
                port = sock.getsockname()[1]
            nic = ['--nic1', 'nat', '--natpf1', f'skydocked,tcp,127.0.0.1,{port},,22']
        vbox('modifyvm', machine, '--memory', '4096', '--cpus', '2', '--ioapic', 'on',
             '--firmware', 'efi', '--boot1', 'disk', '--boot2', 'none', '--nat-localhostreachable1', 'off',
             # Cloud images write their console to the first serial port.
             '--uart1', '0x3F8', '4', '--uartmode1', 'disconnected', *nic)
        vbox('storagectl', machine, '--name', 'SATA', '--add', 'sata', '--controller', 'IntelAhci', '--portcount', '2')
        for port, kind, path in [('0', 'hdd', disk), ('1', 'dvddrive', seed)]:
            vbox('storageattach', machine, '--storagectl', 'SATA', '--port', port, '--device', '0',
                 '--type', kind, '--medium', str(path))
        vbox('startvm', machine, '--type', 'headless')
        return 'ok'
    except Exception:
        cleanup()
        raise

def main():
    machines = inventory()
    exists = (name, machine) in machines
    if action in ('check', 'create'):
        if not image.is_file() or not os.access(image, os.R_OK) or image.suffix.lower() not in ('.vdi', '.vhd', '.vmdk'):
            return 'no-image'
        if not storage.is_dir() or not os.access(storage, os.W_OK):
            return 'no-storage'
        adapter = bridge() if q['remote'] else None
        if q['remote'] and not adapter:
            return 'no-network'
        if action == 'check':
            return 'ok'
        if root.exists() or any(n == name or uid == machine for n, uid in machines):
            return 'conflict'
        return provision(adapter)

    if any((n == name) != (uid == machine) for n, uid in machines):
        return 'conflict'
    if root.is_symlink() or root.resolve() != storage.resolve() / name:
        return 'conflict'
    if exists or root.exists():
        if marker.is_symlink() or not marker.is_file() or marker.read_text() != owner:
            return 'conflict'
        if action == 'destroy':
            cleanup()
            return 'ok'
    if not exists:
        return 'ok' if action == 'destroy' else 'missing'

    details = info()
    current = state(details)
    stopped = current in ('poweroff', 'saved', 'aborted', 'aborted-saved')
    starting = current in ('starting', 'restoring')
    if action == 'status':
        if stopped: return 'stopped'
        if starting: return 'starting'
        return 'running' if current == 'running' else 'unhealthy'
    if action == 'guest':
        if current != 'running': return 'waiting'
        if not q['remote']:
            rule = re.search(r'^Forwarding\(\d+\)="skydocked,tcp,127\.0\.0\.1,(\d+),,22"', details, re.M)
            return '127.0.0.1:' + rule.group(1) if rule else 'failed'
        result = vbox('guestproperty', 'get', machine, '/VirtualBox/GuestInfo/Net/0/V4/IP')
        ip = re.search(r'^Value:\s+([0-9.]+)$', result, re.M)
        return ip.group(1) + ':22' if ip else 'waiting'
    if action == 'start':
        if stopped: vbox('startvm', machine, '--type', 'headless')
        elif current == 'paused': vbox('controlvm', machine, 'resume')
        elif current != 'running' and not starting: return 'failed'
    if action == 'stop' and not stopped:
        vbox('controlvm', machine, 'acpipowerbutton')
        for _ in range(60):
            if state(info()) == 'poweroff': return 'ok'
            time.sleep(1)
        # A guest that is still starting ignores the power button.
        vbox('controlvm', machine, 'poweroff')
    return 'ok'

print(main())
`;
