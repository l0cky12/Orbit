# Run computers as virtual machines

Skydocked can make a virtual machine for each computer on Hyper-V, VirtualBox, Proxmox VE, TrueNAS and VMware vCenter. This page lists what each platform needs before you add it.

Each new VM has 2 processors, 4 GB of memory and a 32 GB disk. Skydocked copies your image and never changes it. It marks each VM that it makes, and it refuses to change or delete a VM without that mark.

## Get an image

You need a Linux cloud image with cloud-init. The Debian 13 "generic" image works on Proxmox VE and TrueNAS as it is:

```sh
curl -fLO https://cloud.debian.org/images/cloud/trixie/latest/debian-13-generic-amd64.qcow2
```

The other platforms need another format:

| Platform | Command or source |
| --- | --- |
| Hyper-V | `qemu-img convert -O vhdx -o subformat=dynamic debian-13-generic-amd64.qcow2 debian.vhdx` |
| VirtualBox | `qemu-img convert -O vdi debian-13-generic-amd64.qcow2 debian.vdi` |
| vCenter | A VM that you prepare once. See [vCenter](#vmware-vcenter). |

The network of the VMs needs DHCP and internet access.

## Hyper-V

- **Host:** Windows 10, 11 or Server with Hyper-V turned on.
- **Permissions:** your Windows user is in the **Hyper-V Administrators** group.
- **Image:** the full path of a Generation 2 `.vhdx` on the Hyper-V computer. The first start must install `hyperv-daemons` (Debian) or `linux-cloud-tools-virtual` (Ubuntu), because Hyper-V learns the address of the VM from it.
- **Network:** on this computer, Skydocked uses the Default Switch. On another computer, it uses the first external switch, so that you can reach the VM. You can also name a switch.
- **Another computer:** use `ssh://user@host`. Your SSH key must work without a password, and you must have accepted the host key.

## VirtualBox

- **Host:** VirtualBox 7 and Python 3 on the computer that runs the VMs.
- **Permissions:** your user can start VMs. Skydocked keeps them in your home folder, or in the storage folder that you choose.
- **Image:** the full path of a `.vdi`, `.vhd` or `.vmdk` file that starts with UEFI.
- **This computer:** nothing else is needed. The VM is reachable only from this computer.
- **Another computer:** use `ssh://user@host`, as for Hyper-V. The VM joins your network through a network card of the host. A wired card works best, because many Wi-Fi networks refuse this. The guest must install the VirtualBox Guest Additions, because VirtualBox learns the address of the VM from them. Debian 13 has no package for them. Ubuntu has `virtualbox-guest-utils`.

## Proxmox VE

1. In **Datacenter > Storage**, edit a storage of the type **Directory**, such as `local`. Allow **Import** and **ISO image** as content.
2. Open that storage, select **Import > Download from URL**, and paste the address of the image. The image setting is then `local:import/debian-13-generic-amd64.qcow2`.
3. In a shell of the node, make a user, a role and a token:

	```sh
	pveum role add Skydocked --privs "VM.Allocate VM.Audit VM.Config.CDROM VM.Config.CPU VM.Config.Disk VM.Config.HWType VM.Config.Memory VM.Config.Network VM.Config.Options VM.GuestAgent.Audit VM.PowerMgmt Datastore.Allocate Datastore.AllocateSpace Datastore.AllocateTemplate Datastore.Audit SDN.Use"
	pveum user add skydocked@pve
	pveum acl modify /vms --users skydocked@pve --roles Skydocked
	pveum acl modify /storage --users skydocked@pve --roles Skydocked
	pveum acl modify /sdn/zones/localnetwork --users skydocked@pve --roles Skydocked
	pveum user token add skydocked@pve skydocked --privsep 0
	```

4. Enter the token as `skydocked@pve!skydocked=` followed by the value that the last command prints.

The role can see and change every VM on the server. To limit it, give the permissions on single storages instead of `/storage`.

The VM needs `qemu-guest-agent`, which Skydocked installs. A new Proxmox server has a certificate of its own. Add `/etc/pve/pve-root-ca.pem` from the node to the trusted certificates of Skydocked.

## TrueNAS

- **Version:** TrueNAS 25.10.
- **Storage:** a dataset for the VMs, such as `tank/boxes`. Each VM gets its own dataset in it.
- **Image:** the path of the image on the NAS, such as `/mnt/tank/images/debian.qcow2`. The name must end in `qcow2`, `qed`, `raw`, `vdi`, `vhdx` or `vmdk`.
- **Permissions:** an API key of an administrator who can manage VMs, datasets and files.
- **Address:** connect to the NAS through its own IPv4 address or a name for it, and through HTTPS. TrueNAS revokes an API key that it receives without encryption.

TrueNAS does not report the address of a VM. So the VM has a private network inside the NAS, and its SSH port opens on the address of the NAS, on a port from 20000 to 29999. Every device that reaches the NAS can reach that port, but only your key can sign in. Through this private network, the VM can also reach services that listen only on the NAS itself.

## VMware vCenter

- **Version:** vCenter 7.0 Update 3 or later. A single ESXi host without vCenter does not work.
- **Template:** a normal VM that is switched off, not a vCenter template. Enter its id, such as `vm-123`. The address bar of the vSphere Client shows it while the VM is selected.
- **In that VM:** install `open-vm-tools` 11.3 or later and `cloud-init` 21.1 or later. Add the line `disable_vmware_customization: false` to `/etc/cloud/cloud.cfg`. Run `cloud-init clean` before you switch it off.
- **Disk:** a copy keeps the size of the disk, so give the VM 32 GB. The copy also stays on the same datastore and network.
- **Permissions:** a user who can clone, customize, reconfigure, start, stop and delete VMs, use the datastore and the resource pool, and create, edit, assign and delete vSphere tags.

Skydocked marks its VMs with tags in the category **Skydocked**. Do not remove them.
