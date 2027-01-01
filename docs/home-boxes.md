# Boxes on Skydocked Home

Open **Settings > Boxes**. In local mode, “This PC” means the computer running the desktop app. On a private Home, detection, key storage, SSH, sockets and direct Bot execution belong to the **Home server**. Moving to Home leaves your previous host list, keys and Box assignments on the original computer.

| Deployment | Docker and VM hosts | BYO Cloud | Where credentials live |
| --- | --- | --- | --- |
| Local | Available | Available | Local daemon keychain and local SSH configuration |
| Private Home | Owner opt-in | Same opt-in | Home daemon keychain and server SSH configuration |
| Managed Home | Through a connector on your network | Fly.io and Hetzner through an updated gateway | Account daemon keychain |

The owner of a **dedicated private server** can set `SKYDOCKED_PRIVATE_HOME_BOXES=1` in the daemon environment and restart it. Every signed-in device on that Home can then manage hosts, create and delete computers, change assignments and authorize paid cloud resources. Docker access can give control over a whole machine. Enable this only for trusted devices. Unset the variable and restart to turn access off. This leaves existing resources, costs and assignments in place. Remove unwanted resources and credentials before disabling access.

To use your own computer from Home, configure a dedicated host reachable from the Home server over a private network. Verify its SSH host key on the Home server and use a dedicated SSH key. Enter `ssh://user@host` in **Add host**. A local socket or the address `local` selects the Home server. The desktop's public-internet relay cannot reach private hosts. A [managed Home](#managed-home-and-your-network) uses a connector instead. **Connect** and **Screen** for Docker and VM hosts require a loopback link on the daemon machine and remain local-only. BYO Cloud uses separate, cloud-issued addresses. Moving a Bot's conversation to BYO Cloud remains a local-mode feature.

**Check connection** tests access without provisioning. Saving a host records its configuration. Creating a computer checks prerequisites again. Wait for **Running** before use. Stop and then start to restart it. When a request times out, refresh the list and check the original name before trying again. Concurrent requests for that name on one host, or for a second private computer for one Bot, are refused during setup. A failed setup can require manual cleanup. Check the provider before deleting or provisioning another resource. See [Boxes](boxes.md) and [VM requirements](vm-hosts.md).

## Managed Home and your network

A managed Home runs in the cloud, so it cannot open a connection to your network. A computer on your network connects out to Home instead, and that computer decides what Home may reach. Your desktop can be off. You open no port on your router.

Use a Linux computer that stays on. It needs Skydocked and the OpenSSH client.

1. Sign in with your Skydocked account:

	```sh
	agentctl home login https://cloud.example.com me@example.com
	```

2. Allow each host with its port. Proxmox VE uses 8006, TrueNAS and vCenter use 443, and SSH uses 22:

	```sh
	agentctl home network allow 192.168.1.5:8006
	```

3. Connect, and keep the command running:

	```sh
	agentctl home network run
	```

4. Open **Settings > Boxes** on any device. When it says that Home is connected, choose **Add host**.

To start the connector with the computer, save this as `~/.config/systemd/user/skydocked-network.service`. Then run `systemctl --user enable --now skydocked-network` and `loginctl enable-linger`:

```ini
[Unit]
Description=Connect Skydocked Home to this network

[Service]
ExecStart=agentctl home network run
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
```

**Hyper-V, VirtualBox and Docker** use SSH. Home has a key of its own. Copy it from **SSH key for Hyper-V, VirtualBox and Docker** on the same page, and add it to the user that Home signs in as. Home shows the fingerprint of the host before it signs in for the first time.

### What Home can reach

- **The hosts that you allowed.** Each entry is one address and one port. A name keeps the address that it had when you allowed it. When the address changes, allow the name again.
- **The VMs that Skydocked made.** Skydocked makes the SSH host key of each VM and signs a statement with it. The connector checks the signature, and then opens an address only when the machine there shows that key. To see the key, it starts an SSH connection to that private address, on port 22 or a port from 20000 to 29999, and sends nothing from Home.
- **Nothing else.** The connector refuses loopback, link-local addresses and cloud metadata addresses.

`agentctl home network list` shows the list. `agentctl home network forget 192.168.1.5:8006` ends the access within a second or two, and also closes the open connections to that host and its VMs. The VMs themselves keep running.

One computer can connect a Home at a time. Update Skydocked Cloud before the Home image. An older Cloud or Home answers that it does not know these operations, and nothing else changes.

## Compatibility and verification

The versions below are adapter requirements. They do not imply testing on each release.

| Provider | Prerequisites | Evidence in this change |
| --- | --- | --- |
| Docker | Linux containers, Engine API 1.41 or newer, local Unix socket, Windows Docker pipe or SSH. Bridge filtering must support disabling communication between containers. | Live host check and attach on disposable rootless Docker 29.1.3 on Ubuntu 26.04. Creation blocked by missing kernel bridge filtering. Lifecycle integration verified with the simulated engine. |
| Podman | Docker-compatible socket alone is insufficient | Live host check and image download on 5.7.0. Refused provisioning because the bridge lacked the required isolation setting. |
| Proxmox VE | 8.4+, HTTPS token, storage, DHCP bridge | Proxmox VE 9.3 in a nested VM, through a managed Home and a connector: create, Bot command, stop, start, restart of Home, lost connection, revoke and delete. |
| TrueNAS | 25.10, HTTPS API key, IPv4, VM dataset and Debian 13 QCOW2 | TrueNAS 25.10.3 in a nested VM, with the same steps as Proxmox VE. |
| VMware | vCenter 7.0 Update 3+, VM cloning and tagging, powered-off Debian 13 source VM with open-vm-tools 11.3+ and cloud-init 21.1+. Standalone ESXi unsupported. | Simulated server API. Hardware unverified. |
| Hyper-V | Windows 10, 11 or Server, Hyper-V Administrators access, virtual switch | Adapter tests. Windows host unverified. |
| VirtualBox | VirtualBox 7, Python 3.8+, permissions to start VMs | Adapter tests. Hypervisor unverified. |
| Fly.io and Hetzner | Provider token and downloadable box image. Hetzner also needs a one-time Tailscale key. | Simulated APIs. Live accounts and managed control plane unverified. |

## Repeat the checks

Run `npx vitest run test/bot-computers.test.ts test/boxes.test.ts test/byo-boxes.test.ts test/vm-provider.test.ts test/server-vm.test.ts test/desktop-vm.test.ts`. The private Home test starts an authenticated gateway, provisions on a simulated Docker engine, checks stop, restarts the daemon, signs in again, starts the same computer, checks that desktop forwarding is denied and deletes the computer.

For a disposable, authorized Docker host with the Skydocked image already installed, set `SKYDOCKED_HOME_BOX_TEST_HOST` to its socket or SSH address and run `npx vitest run test/bot-computers.test.ts -t "private Home"`. This creates a real computer with a random name. Use an isolated host and check for leftovers if interrupted. The test exercises the daemon and gateway. For UI checks using simulated desktop responses, build the app and run `node tools/visual/home-settings.mjs "Home Boxes"`.
