# Run computers as virtual machines

Skydocked can make a virtual machine for each computer on Hyper-V, VirtualBox, Proxmox VE, TrueNAS and VMware vCenter. This page lists what each platform needs before you add it.

Each new VM has 2 processors, 4 GB of memory and a 32 GB disk. Skydocked marks each VM that it makes, and it refuses to change or delete a VM without that mark. The VMs need internet access.

A managed Skydocked Home reaches these platforms [through a connector on your network](home-boxes.md#managed-home-and-your-network).

## The image

On Hyper-V, VirtualBox and Proxmox VE there is nothing to prepare. The first VM on a host downloads Debian 13 from `cloud.debian.org`, checks it, and keeps it for the next ones. This takes a few minutes on a fast line and longer on a slow one. Hyper-V downloads 3 GB, VirtualBox and Proxmox VE less than 0.5 GB.

You can delete the file `skydocked-debian-13` at any time. The next VM then downloads the current one.

To use an image of your own, enter it under **Advanced**. It must be Debian 13 with cloud-init. Skydocked copies it and never changes it.

[TrueNAS](#truenas) and [vCenter](#vmware-vcenter) need an image from you.

## Hyper-V

- **Host:** Windows 10, 11 or Server with Hyper-V turned on.
- **Permissions:** your Windows user is in the **Hyper-V Administrators** group and can write to the VM folder.
- **Network:** Skydocked uses the Default Switch. Windows Server has none, so there it uses the first external switch. You can also name a switch.

For Hyper-V on another computer, see [Another computer](#another-computer).

## VirtualBox

- **Host:** VirtualBox 7 and Python 3.8 or later on the computer that runs the VMs.
- **Permissions:** your user can start VMs. Skydocked keeps them in your home folder, or in the folder that you choose.

A VM has a private network. Only the computer that runs it can open a connection to it.

## Another computer

Hyper-V and VirtualBox can run on another computer. Enter `ssh://user@host` as the address. Before that, run `ssh user@host` once in a terminal. It must accept your SSH key without a password, and you must confirm the key of the host.

Skydocked reaches the VMs through that computer, so it opens no port on your network. The SSH server there must allow TCP forwarding, which is the default.

## Proxmox VE

You need Proxmox VE 8.4 or later. In a shell of the node, make a user, a role and a token:

```sh
pveum role add Skydocked --privs "VM.Allocate VM.Audit VM.Config.CDROM VM.Config.CPU VM.Config.Disk VM.Config.HWType VM.Config.Memory VM.Config.Network VM.Config.Options VM.GuestAgent.Audit VM.PowerMgmt Datastore.Allocate Datastore.AllocateSpace Datastore.AllocateTemplate Datastore.Audit SDN.Use Sys.AccessNetwork"
pveum user add skydocked@pve
pveum acl modify / --users skydocked@pve --roles Skydocked
pveum user token add skydocked@pve skydocked --privsep 0
```

Enter the token as `skydocked@pve!skydocked=` followed by the value that the last command prints. This user can see and change every VM and storage on the server.

A new Proxmox server has a certificate of its own, so Skydocked shows you its fingerprint. Compare it with the one in Proxmox: select the node, then **System > Certificates**. Use `pveproxy-ssl.pem`, or `pve-ssl.pem` if there is no such row.

Skydocked finds the rest itself:

- **Node:** the only one that is online. With more than one, enter its name.
- **Disk storage:** one that accepts disk images, such as `local-lvm`.
- **Image and ISO files:** a storage that accepts **Import** and **ISO image**, such as `local`. An installation that was updated from an older version can lack **Import**. Add it in **Datacenter > Storage > local > Edit > Content**.
- **Network:** the bridge `vmbr0`, unless you name another. It needs DHCP.

## TrueNAS

- **Version:** TrueNAS 25.10.
- **Storage:** a dataset for the VMs, such as `tank/boxes`. Each VM gets its own dataset in it.
- **Image:** download [debian-13-generic-amd64.qcow2](https://cloud.debian.org/images/cloud/trixie/latest/debian-13-generic-amd64.qcow2) to the NAS. Enter its path there, such as `/mnt/tank/images/debian-13-generic-amd64.qcow2`.
- **Permissions:** an API key of an administrator who can manage VMs, datasets and files.
- **Address:** connect to the NAS through its own IPv4 address or a name for it, and through HTTPS. TrueNAS revokes an API key that it receives without encryption.

TrueNAS does not report the address of a VM. So the VM has a private network inside the NAS, and its SSH port opens on the address of the NAS, on a port from 20000 to 29999. Every device that reaches the NAS can reach that port, but only your key can sign in. Through this private network, the VM can also reach services that listen only on the NAS itself.

## VMware vCenter

- **Version:** vCenter 7.0 Update 3 or later. A single ESXi host without vCenter does not work.
- **Template:** a normal VM with Debian 13 that is switched off, not a vCenter template. Enter its id, such as `vm-123`. The address bar of the vSphere Client shows it while the VM is selected.
- **In that VM:** install `open-vm-tools` 11.3 or later and `cloud-init` 21.1 or later. Add the line `disable_vmware_customization: false` to `/etc/cloud/cloud.cfg`. Run `cloud-init clean` before you switch it off.
- **Disk:** a copy keeps the size of the disk, so give the VM 32 GB. The copy also stays on the same datastore and network.
- **Permissions:** a user who can clone, customize, reconfigure, start, stop and delete VMs, use the datastore and the resource pool, and create, edit, assign and delete vSphere tags.

Skydocked marks its VMs with tags in the category **Skydocked**. Do not remove them.
