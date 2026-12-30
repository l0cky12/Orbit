# Run Bots on a computer that stays on

A box is a small Debian 13 desktop in a container, with its own files and its own `agentd`. Its Bots keep working while your laptop is off.
You run boxes on your own Docker host. The steps below use a Debian 13 VM on Proxmox, but any Debian 13 machine works.

You manage boxes in **Settings > Boxes**, in the desktop app. [Reference](reference.md#boxes) lists the routes, and [Architecture](architecture.md#boxes) explains how a box is isolated.

## Prepare the VM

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

## Attach the host

1. In a terminal, run the `ssh` command that the script printed. Check the key of the host, and accept it. Skydocked never accepts a new key for you.
2. In **Settings > Boxes**, select **Attach** next to **Proxmox VM or another server**.
3. Type a name, and paste the `ssh://` address that the script printed.

To try boxes without a server, attach **This computer**. [Build the image](#build-the-image-yourself) first.
When Docker runs directly on Linux, a box shares the kernel of your computer. It can read some facts that Docker hides by default, such as the interrupt counters and the list of SCSI disks, and a bug in the kernel could let it out. So use a VM for Bots that you leave running. [Architecture](architecture.md#how-a-box-is-isolated) has the details.

On a host that the script did not prepare, no firewall stands between a box and your home network, so a box can reach the devices there.
If the Docker of that host is older than version 28, those devices can also reach the port of a box. They still need its token.

## Create and open a box

1. Select **New box**, and type a name.
2. When the box says **Running**, select **Connect**, then **Open the desktop**.
3. In the box, open a terminal and give its `agentd` a model. A box shares no key with your computer.

	```sh
	(umask 077 && cat > ~/.agentd/secrets.json)
	```

	Paste `{ "ANTHROPIC_API_KEY": "sk-ant-..." }`, press **Enter**, then **Ctrl+D**. Then restart the box with **Stop** and **Start**.

**Stop** keeps the files of a box. **Delete** removes its files, conversations, and sign-ins.

## Use a box from your iPhone

The host needs Tailscale, and so does the phone.

1. Select **Connect** next to the box.
2. In the Skydocked app on the iPhone, type the address and the token that the dialog shows.

The phone connects to the box itself, so it works while your computer is off.
The chat window of the desktop app talks to the `agentd` on your own computer. To chat with a Bot in one of these boxes, use the iPhone app, or `agentctl` in the terminal of the box.

A Bot of the desktop app can move to a box in your own cloud account, which **BYO Cloud** creates. Ask the Bot, for example "move to my cloud computer dev". These things do not move with it: your Vault, memories, skills, files and connected apps. Its rooms, voice calls and routines still run on your own computer.

## Build the image yourself

From the root of this repository:

```sh
docker build -t orbit-box:debian13 -f docker/orbit-box-debian13/Dockerfile .
```

## When a host does not work

| Message | What to do |
| --- | --- |
| ssh does not trust the key | Run the `ssh` command from the message once in a terminal, and check the key. |
| refused your SSH key | Run the script again with the public key of this computer. |
| no box image | Run the script again, or build the image on the host. |
| **Not answering** next to a box | Select **Stop**, then **Start**. `docker logs orbit-box-<name>` on the host shows why. |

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
