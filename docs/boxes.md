# Give Bots their own computers

A box is a small Debian 13 desktop that Skydocked makes for your Bots. It has its own files and programs, and each Bot in it has its own screen and its own browser.
Bots can share one box, or a Bot can have a private one. Without a box, a Bot works on this PC.

You manage boxes in **Settings > Boxes**, in the desktop app. [Reference](reference.md#boxes) lists the routes, and [Architecture](architecture.md#boxes) explains how a box is isolated.
See [Host compatibility and recovery](boxes-parity.md) for prerequisites and what stays on each device when you use Home.

## Add a host

A host is the software that runs the boxes. Skydocked looks for Docker, VirtualBox and Hyper-V on this PC and shows what it finds.

1. Select **Add host**, and choose the platform.
2. Type a name and the address. Proxmox VE, TrueNAS and VMware vSphere also need an API token or a password, which Skydocked keeps in the keychain of this computer.
   If the server uses a certificate that it made itself, Skydocked shows the fingerprint before it sends the token. Compare it with the one on the server, then select **Trust this server**.
   To use a new token or a new certificate later, add the host again with the same name, platform and address.
3. Select **Check connection**, then **Save host**.

| Host | A box is | Address |
| --- | --- | --- |
| Docker | A container | A local socket, or `ssh://user@host` |
| VirtualBox, Hyper-V | A VM with one container in it | This PC, or `ssh://user@host` |
| Proxmox VE, TrueNAS, VMware vSphere | A VM with one container in it | `https://host:port` |

[Virtual machine hosts](vm-hosts.md) lists what each platform needs. For another computer that you reach through `ssh`, first run `ssh user@host` in a terminal, check the key of the host, and accept it. Skydocked never accepts a new key for you.

## Create a computer

1. Select **New computer**, type a name, and choose the host.
2. Check the review, then create it.

Skydocked creates everything and shows what it is doing. Only TrueNAS and vCenter first need [something from you](vm-hosts.md#the-image). The first box on a Docker host takes several minutes, because the host builds the image when it cannot download it. The next ones take seconds. A new VM takes about ten minutes or more, and it needs the internet.

**Stop** keeps the files of a box. **Delete** removes its files and sign-ins. Move the Bots that use a box to another one before you delete it. If the computer changed while you were confirming deletion, refresh the list and check the new computer before trying again.

When you assign a Bot or set a default, Skydocked saves the Docker container ID on this device. For a new computer still in setup, it saves an identifier that Docker keeps on the container. A replacement with the same name cannot take over that assignment. Move the Bots and clear the default before assigning a shared replacement. For a private computer, ask the host administrator to restore the original or back up and remove the replacement before clearing the reservation.

The app checks the computer you reviewed again before saving the assignment. If it changed, go back and select it again. Update the app and server together before changing assignments or releasing a missing computer.

Older assignments without an identifier still use their existing name and owner checks. Verify the computer on its host, then select it again to save the identifier. Back up your local profile before upgrading. Earlier versions cannot read the additional identifiers in `box-placement.json`.

## Choose where a Bot works

Open **Bot assignments**, and select a Bot:

- **Use default computer** follows the default. That is this PC until you choose another default.
- **Use an existing computer** keeps the Bot on one shared box.
- **Create a private computer** makes a box that no other Bot can use. A Bot can have one.

Bots in one box share its files and programs. Each has its own screen and its own browser sign-ins. To watch a Bot work, or to sign in to a site for it, open its screen.

These things do not move with a Bot:

- This PC runs the Bot and manages its approvals, so it must be awake. If you approve a **Website Login**, the selected box receives that login for the browser. Only use a box and administrator you trust. See [Vault access](vault-parity.md).
- Its files stay where they are. In a new box it starts without the files it had. Files that you send in the chat are copied to the box, and files that a Bot makes in a box do not appear in the Library.

An approval names the box where the action runs. If you move the Bot before you answer, Skydocked does not run the action. When a box is off, its Bots get an error. Their work never moves to this PC by itself.

## Prepare a server of your own for Docker

You only need this for a Docker host that keeps boxes away from your home network, or that a phone reaches. The steps use a Debian 13 VM on Proxmox, but any Debian 13 machine works.

Use a VM, not an LXC container, because boxes share the kernel of their host. Give it at least 4 GB of memory and 20 GB of disk, and keep nothing else on it.

1. On the computer that runs Skydocked, print your public SSH key:

	```sh
	cat ~/.ssh/id_ed25519.pub
	```

2. In the VM, download the script and read it:

	```sh
	curl -fsSLO https://raw.githubusercontent.com/l0cky12/grok-bot-clone/main/scripts/proxmox-box-host.sh
	```

3. Run it as root with your key:

	```sh
	sudo bash proxmox-box-host.sh --ssh-key "ssh-ed25519 AAAA... you@laptop"
	```

	Tailscale prints a link. Open it to add the VM to your tailnet. To skip the link, add `--ts-authkey`.

The script installs Docker and Tailscale, adds the user `orbit`, sets the firewall, and builds the box image. You can run it again to update the image. A box that exists already keeps its old image, so make a new box to use the new one.

| Option | Effect |
| --- | --- |
| `--lan-only` | Skips Tailscale. Your computer reaches the VM over your network, and phones cannot reach the boxes. |
| `--allow-lan` | Lets boxes reach the other devices in your home. Without it, a box reaches the internet and your DNS server only. |
| `--ref` | Builds the image from another branch or tag. |

The firewall lets a box reach the DNS servers that the VM uses when the script runs. If they change, run the script again.

Run the `ssh` command that the script prints once, check the key, and accept it. Then add a **Docker** host with the `ssh://` address that the script printed.

When Docker runs directly on Linux, a box shares the kernel of your computer. It can read some facts that Docker hides by default, such as the interrupt counters and the list of SCSI disks, and a bug in the kernel could let it out. So use a VM for Bots that you leave running. [Architecture](architecture.md#how-a-box-is-isolated) has the details.

On a Docker host that the script did not prepare, no firewall stands between a box and your home network, so a box can reach the devices there. The VMs that Skydocked creates have the firewall.
If the Docker of that host is older than version 28, those devices can also reach the port of a box. They still need its token.

## Use a box from your iPhone

The host needs Tailscale, and so does the phone.

1. Select **Connect** next to the box.
2. In the Skydocked app on the iPhone, type the address and the token that the dialog shows.

The phone connects to the `agentd` of the box itself, so it works while your computer is off. That `agentd` has its own Bots and conversations, and it needs a model of its own. In a terminal in the box, type:

```sh
(umask 077 && cat > ~/.agentd/secrets.json)
```

Paste `{ "ANTHROPIC_API_KEY": "sk-ant-..." }`, press **Enter**, then **Ctrl+D**. Then restart the box with **Stop** and **Start**.

A Bot of the desktop app can also move to a box in your own cloud account, which **BYO Cloud** in **Settings > Boxes** creates. Ask the Bot, for example "move to my cloud computer dev". These things do not move with it: your Vault, memories, skills, files and connected apps. Its rooms, voice calls and routines still run on your own computer.

## Build the image yourself

Skydocked builds the image from `boxSource` in the [configuration](reference.md). To use your own changes instead, build it on the host, from the root of this repository:

```sh
docker build -t orbit-box:debian13 -f docker/orbit-box-debian13/Dockerfile .
```

## When a host does not work

| Message | What to do |
| --- | --- |
| ssh does not trust the key | Run the `ssh` command from the message once in a terminal, and check the key. |
| refused your SSH key | Run the script again with the public key of this computer. |
| Setup failed | Read the reason next to the box, fix it, delete the box, and create it again. |
| made by an older version of Skydocked | Create a new box for this Bot. |
| **Not answering** next to a box | Select **Stop**, then **Start**. `docker logs skydocked-box-<name>` on the host shows why. An older box is called `orbit-box-<name>`. |

If the connection drops while Skydocked makes a box, a container with the label `orbit.probe` can stay on the host. It never runs, and it takes a few kilobytes. While it is there, Docker also keeps the box image that it was made from, even after you build a new one.
Skydocked does not delete it later, because nothing proves that it is not in use. To delete it yourself, do these steps on the host while nobody makes a box:

1. List the containers with the label:

	```sh
	docker ps -a --filter label=orbit.probe
	```

2. Find one with the status **Created** that is as old as the failed attempt. A copy that you made of such a container has the label too, so do not delete everything in the list.
3. Look for files that somebody put in it. If this command prints anything, keep the container:

	```sh
	docker diff <container-id>
	```

	The command can miss a change, for example a file that replaced one with the same size and date. If you are not sure that nobody used the container, keep it.

4. Delete that one container. Do not add `-f` or `-v`:

	```sh
	docker rm <container-id>
	```

On an Ubuntu host, Bots in a box cannot run commands until an administrator allows bubblewrap. [Troubleshooting](troubleshooting.md#bots-cannot-run-commands-on-ubuntu) has the fix.
