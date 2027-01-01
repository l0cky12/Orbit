# Host compatibility and recovery

Open **Settings → Boxes** on the computer that should manage the host. [Add a host](boxes.md#add-a-host), check the connection and save it. For a public cloud, choose **BYO Cloud** and connect the provider account first. Use **Stop**, then **Start** to restart a computer. Move assigned Bots and change the default before deleting a computer. Deleting it destroys its files. Removing a cloud token leaves resources running and billable.

## Where a request goes

The pre-Home version at `0e11df14` already had local Docker and BYO Cloud adapters. The VM and placement work followed in `194fb69d` and `e16f618c`. The managed workspace introduced in `67fcd7c0` selected a remote daemon. Its gateway excludes device infrastructure management. That is why both host lists could show **No such Home endpoint**.

Enrolling in sync keeps the desktop on its local daemon. It contacts the chosen host or cloud directly, even when Home authentication expires. A stopped or unreachable destination returns an error. The Bot does not silently run here instead. The restricted legacy workspace remains a separate destination.

The local profile keeps host settings in `box-hosts.json`, placement in `box-placement.json` and VM identifiers and installation steps in `box-machines.json`. The host and cloud tokens use the local keychain. SSH uses this computer's keys and trusted hosts. Keep these together when recovering a profile. Home does not copy them, assign Bots to machines, enroll hosts or provision a second copy. A second device must establish its own trust and connectivity. Attaching a Docker host can reveal existing labelled containers. A new profile cannot adopt a managed VM simply by entering the server address.

## Compatibility

| Destination | Where it runs and what it needs | Verification |
| --- | --- | --- |
| Docker | Local Unix socket or Windows Docker named pipe, or SSH to a Docker host. Image pull or build requires network access. | Live Linux Docker lifecycle and Chromium management. Simulated SSH and native restart tests. Windows pipe unverified here. |
| VirtualBox | This computer or SSH. VirtualBox 7, Python 3.8 or later, permission to create VMs. | Simulated command and VM lifecycle tests. |
| Hyper-V | Local Windows or SSH to Windows with Hyper-V, administrator group membership, writable VM folder and a virtual switch. | Simulated command and VM lifecycle tests. |
| Proxmox VE | HTTPS to version 8.4 or later. Scoped API token, node, disk and image storage, DHCP bridge. | Simulated API and lifecycle tests. |
| TrueNAS | HTTPS to 25.10. Administrative API key, dataset and a prepared Debian 13 image. | Simulated API and lifecycle tests. |
| VMware vSphere | HTTPS to vCenter 7.0 Update 3 or later. Clone and tag permissions, powered-off Debian VM with open-vm-tools and cloud-init. Standalone ESXi is unsupported. | Simulated API and lifecycle tests. |
| Fly.io | Organization token, billing setup and a pullable Box image. The machine can sleep and wake on connection. | Simulated cloud API and Chromium workflow. |
| Hetzner Cloud | Read/write project token, Tailscale auth key, access to the tailnet and a pullable image. Stopped servers remain billable. | Simulated cloud API and Chromium workflow. |

See [VM host setup](vm-hosts.md) for permissions and image preparation. For SSH, verify the host key first and configure key authentication. For a private HTTPS certificate, compare the displayed fingerprint with the server before trusting it. A Box receives an approved Website Login when it runs that browser operation. Trust its administrator and follow the [Vault boundaries](vault-parity.md).

## Interrupted and concurrent work

- Two simultaneous requests previously both received acceptance for the same Docker name. A direct create could also race a background setup. Both paths now claim the name on that provider before contacting Docker. Concurrent requests for different names also used to create two private computers for the same Bot. The daemon now reserves the owner through placement. A duplicate gets HTTP 409. These races were independent of Home.
- These reservations last within one daemon. They cannot coordinate other devices or external scripts. Before retrying an interrupted operation, refresh the list and inspect the host or cloud console for a machine, disk or running charge. Reconcile those resources before creating another. Keep credentials until cleanup is complete.
- Docker discovers existing containers by label. The daemon saves a private reservation and its assignment in one atomic file replacement. If it stops during image preparation, it keeps that assignment blocked. When Docker next answers successfully, a missing assigned or reserved computer appears as a failed setup. Check the host and back up any remaining volumes. Choose **Delete** on that entry to clear its assignments, then use **New computer** to retry. If the computer is still missing, clearing the entry sends no delete request to Docker. Reusing its name can clean up leftover volumes. Bots without an assignment follow the default again.
- If placement cannot be saved, the previous assignment stays in effect. The daemon starts no image download, container creation, key generation or VM creation for the rejected request. It removes the new VM recovery record if the placement write fails. Correct the local storage problem before retrying. A second disk failure or a crash between file replacements can leave a recovery record without a VM. Check the host before removing that entry.
- VM setup can resume installation on a running VM. A failed or missing machine can require manual cleanup and a fresh setup. Confirm its identity and back up any data first.

- If the Docker owner label no longer matches a private reservation, inspect the host with an administrator. Move the conflicting replacement off that name first. Access and deletion stay blocked during the conflict.
- If VM removal succeeded but placement failed to save, refresh the host and verify the VM is gone. Retry **Delete** on the missing entry to clear the assignment. A concurrent change to that target must finish first.

## Evidence

The Linux native test in `src-tauri/tests/boxes_sync.rs` uses the real desktop connection and built daemon against a disposable Docker socket and a simulated Home server. It checks and attaches a host locally, provisions and stops a Box while enrolled, restarts the daemon and client, receives an expired session, lists both clouds, starts and connects to the same Box, disconnects sync, deletes the Box and detaches the host. It checks that the gateway receives only Home requests.

The simulated host check replaces a computer while the Bot picker is open and verifies that the user has to choose again. Update the desktop and daemon together to assign a computer or release a missing reservation.

The six Vitest suites for Boxes, Bot computers, BYO, desktop VMs, server VMs and VM provisioning exercise the adapters, permissions, placement and recovery. The two repository Chromium flows exercised 19 host steps and 13 BYO steps with a real local daemon, simulated infrastructure and a fake model. Connection dialogs are omitted from the recordings because they display access details. No live cloud purchases, hypervisor installations or production host operations were performed. Live VM and public cloud compatibility remain unverified.

A separate live Linux run passed seven Docker contract cases. The new-image setup timed out during download. For the recording, the local API created a disposable computer from an existing image. Settings connected to the host, discovered the computer, stopped it, started it again, deleted it and detached the host. The test checked removal of the container and its volumes. The recording does not verify a fresh image install or Bot screen control.
