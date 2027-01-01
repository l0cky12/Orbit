import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { CloudApi, type Send } from './byo-api.js';
import {
  alreadyExists,
  ByoError,
  connectionTo,
  noSuchBox,
  type BoxConnection,
  type BoxState,
  type BoxTokens,
  type ByoBox,
  type ByoBoxProvider,
  type ByoBoxSpec,
} from './byo-types.js';

const API = 'https://api.hetzner.cloud/v1';
/* An http client proves the address it reached with this port, so the box, Docker and Tailscale all use the same one. */
const PORT = 7720;
const FIREWALL = 'orbit-box';
const BOX_LABEL = 'orbit-box';
const HOST_LABEL = 'orbit-host';
const HOST = /^(?:skydocked|orbit)-box-(.+)-[0-9a-f]{8}$/;

const STATES: Record<string, BoxState> = {
  initializing: 'starting',
  starting: 'starting',
  rebuilding: 'starting',
  migrating: 'starting',
  running: 'running',
  stopping: 'stopping',
  deleting: 'stopping',
  off: 'stopped',
};

const Anything = z.unknown();
const Server = z.object({
  id: z.number(),
  status: z.string(),
  labels: z.record(z.string(), z.string()),
  server_type: z.object({ name: z.string() }),
  location: z.object({ name: z.string() }),
});
type Server = z.infer<typeof Server>;
const Servers = z.object({
  servers: z.array(Server),
  meta: z.object({ pagination: z.object({ next_page: z.number().int().positive().nullable() }) }).optional(),
});
const OneServer = z.object({ server: Server });
const Firewalls = z.object({ firewalls: z.array(z.object({ id: z.number() })) });
const OneFirewall = z.object({ firewall: z.object({ id: z.number() }) });

/* systemd repeats this until it works, so a download that fails once does not leave a server that costs money and does nothing. */
const setupScript = (host: string) => `#!/bin/sh
set -eu
# The user data of this server holds the token, and a Bot in the box must reach neither it nor the other devices of the tailnet.
for range in 169.254.169.254 100.64.0.0/10; do
  iptables -C DOCKER-USER -d "$range" -j DROP 2>/dev/null || iptables -I DOCKER-USER -d "$range" -j DROP
done
if ! command -v tailscale >/dev/null; then
  curl -fsSL -o /usr/share/keyrings/tailscale-archive-keyring.gpg https://pkgs.tailscale.com/stable/debian/trixie.noarmor.gpg
  curl -fsSL -o /etc/apt/sources.list.d/tailscale.list https://pkgs.tailscale.com/stable/debian/trixie.tailscale-keyring.list
  apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get install --yes tailscale
fi
if [ -e /etc/orbit-box/tailscale-key ]; then
  tailscale up --auth-key=file:/etc/orbit-box/tailscale-key --hostname=${host} --accept-dns=false
  rm /etc/orbit-box/tailscale-key
fi
tailscale serve --bg --tcp=${PORT} tcp://127.0.0.1:${PORT}
`;

/* docker run can only remove all system path protections together. Ask the engine for
 * its defaults and keep every path outside /proc so bubblewrap can mount its own procfs. */
const createScript = (image: string) => String.raw`#!/bin/bash
set -euo pipefail
probe=$(docker create --rm --publish 127.0.0.1:${PORT}:${PORT} \
  --volume orbit-home:/home/orbit --volume orbit-workspace:/workspace \
  --cap-drop ALL --security-opt no-new-privileges \
  --security-opt apparmor=unconfined --security-opt seccomp=unconfined \
  --shm-size 512m --pids-limit 2048 ${image})
trap 'docker rm -v "$probe" >/dev/null' EXIT
docker inspect "$probe" | jq -e --rawfile env /etc/orbit-box/env '
  def outside_proc: map(select(startswith("/proc/") | not));
  .[0] | {
    Image, Env: ($env | split("\n") | map(select(length > 0))),
    ExposedPorts: .Config.ExposedPorts,
    HostConfig: (.HostConfig | {
      AutoRemove, Binds, PortBindings, CapDrop, SecurityOpt, ShmSize, PidsLimit,
      MaskedPaths: (.MaskedPaths | outside_proc),
      ReadonlyPaths: (.ReadonlyPaths | outside_proc)
    })
  }
' | curl -fsS --unix-socket /var/run/docker.sock -H 'Content-Type: application/json' \
  --data-binary @- 'http://localhost/containers/create?name=orbit-box' >/dev/null
`;

/* bubblewrap in the box needs user namespaces and mounts, which the default profiles of Docker refuse. The server runs nothing else, so the server is the boundary. */
const service = () => `[Unit]
Description=Skydocked box
Requires=docker.service
Wants=network-online.target
After=docker.service network-online.target

[Service]
TimeoutStartSec=infinity
ExecStartPre=/usr/local/sbin/orbit-box-setup
ExecStartPre=-/usr/bin/docker rm --force orbit-box
ExecStartPre=/usr/local/sbin/orbit-box-create
ExecStart=/usr/bin/docker start --attach orbit-box
ExecStop=/usr/bin/docker stop orbit-box
Restart=always
RestartSec=15

[Install]
WantedBy=multi-user.target
`;

function serviceFiles(image: string) {
  return [
    { path: '/usr/local/sbin/orbit-box-create', permissions: '0755', content: createScript(image) },
    { path: '/etc/systemd/system/orbit-box.service', permissions: '0644', content: service() },
  ];
}

/** Offline recovery keeps the installed image, credentials, Tailscale identity and named volumes. */
export function stageHetznerService(image: string) {
  if (!/^sha256:[0-9a-f]{64}$/.test(image)) throw new Error('Expected the full local Docker image ID of the existing box');
  return serviceFiles(image);
}

/** JSON is valid YAML, so no value can break out of its place. */
function cloudInit({ image, host, token, tailscaleKey }: { image: string; host: string; token: string; tailscaleKey: string }): string {
  return `#cloud-config\n${JSON.stringify({
    package_update: true,
    packages: ['ca-certificates', 'curl', 'docker.io', 'iptables', 'jq'],
    write_files: [
      { path: '/etc/orbit-box/env', permissions: '0600', content: `ORBIT_BOX_TOKEN=${token}\nORBIT_BOX_PORT=${PORT}\n` },
      { path: '/etc/orbit-box/tailscale-key', permissions: '0600', content: tailscaleKey },
      { path: '/usr/local/sbin/orbit-box-setup', permissions: '0755', content: setupScript(host) },
      ...serviceFiles(image),
    ],
    runcmd: [
      ['systemctl', 'daemon-reload'],
      ['systemctl', 'enable', '--now', '--no-block', 'orbit-box.service'],
    ],
  })}\n`;
}

/** Hetzner holds the whole list of boxes, in the labels of the servers. */
export class HetznerProvider implements ByoBoxProvider {
  readonly #api: CloudApi;
  readonly #image: string;
  readonly #tokens: BoxTokens;

  constructor({ token, image, tokens, redact, send }: { token: string; image: string; tokens: BoxTokens; redact: (text: string) => string; send: Send }) {
    this.#api = new CloudApi({ label: 'Hetzner', baseUrl: API, authorization: `Bearer ${token}`, redact, send });
    this.#image = image;
    this.#tokens = tokens;
  }

  async checkToken(): Promise<void> {
    await this.#servers();
  }

  async listBoxes(): Promise<ByoBox[]> {
    return (await this.#servers()).map(boxOf).sort((a, b) => a.name.localeCompare(b.name));
  }

  async createBox({ name, region, size, tailscaleKey }: ByoBoxSpec): Promise<ByoBox> {
    if (tailscaleKey === undefined) throw new ByoError('invalid', 'a Hetzner box needs a Tailscale auth key');
    if ((await this.#servers(name)).length > 0) throw alreadyExists(name);
    const firewall = await this.#firewall();
    /* Tailscale renames a device whose name an older one still has, so each server gets a name that was never used. */
    const host = `skydocked-box-${name}-${randomBytes(4).toString('hex')}`;
    const token = await this.#tokens.create(name);
    const request = this.#api.call('POST', '/servers', OneServer, {
      /* Hetzner refuses a second server with the same name, so a repeated request cannot create two. */
      name: `skydocked-box-${name}`,
      server_type: size,
      location: region,
      image: 'debian-13',
      firewalls: [{ firewall }],
      labels: { [BOX_LABEL]: name, [HOST_LABEL]: host },
      user_data: cloudInit({ image: this.#image, host, token, tailscaleKey }),
    });
    try {
      return boxOf((await request).server);
    } catch (error) {
      /* After any other error the server can exist, and then this key is the only one that opens it. */
      if (error instanceof ByoError && error.kind === 'exists') await this.#tokens.forget(name);
      throw error;
    }
  }

  async startBox(name: string): Promise<ByoBox> {
    return this.#change(name, 'poweron', ['running', 'starting']);
  }

  async stopBox(name: string): Promise<ByoBox> {
    return this.#change(name, 'shutdown', ['stopped', 'stopping']);
  }

  async destroyBox(name: string): Promise<void> {
    for (const { id } of await this.#servers(name)) {
      try {
        await this.#api.call('DELETE', `/servers/${id}`, Anything);
      } catch (error) {
        if (!(error instanceof ByoError && error.kind === 'missing')) throw error;
      }
    }
    await this.#tokens.forget(name);
  }

  async status(name: string): Promise<ByoBox> {
    return boxOf(await this.#server(name));
  }

  /** A server never sleeps. */
  async setAlwaysOn(): Promise<void> {}

  async connectUrl(name: string): Promise<BoxConnection> {
    const server = await this.#server(name);
    const { state } = boxOf(server);
    if (state !== 'running') throw new ByoError('not_running', `${name} is ${state}. Wait until it is running, then connect.`);
    return connectionTo(`http://${server.labels[HOST_LABEL]}:${PORT}`, await this.#tokens.get(name));
  }

  /** Both labels together show that Skydocked made the server. Its name does not count, because the user can change it. */
  async #servers(name?: string): Promise<Server[]> {
    const selector = name === undefined ? BOX_LABEL : `${BOX_LABEL}=${name}`;
    const path = `/servers?label_selector=${encodeURIComponent(selector)}&per_page=50`;
    const found = new Map<number, Server>();
    let page = 1;
    for (;;) {
      const { servers, meta } = await this.#api.call('GET', `${path}&page=${page}`, Servers);
      for (const server of servers) {
        const box = server.labels[BOX_LABEL];
        if (box && (name === undefined || box === name) && HOST.exec(server.labels[HOST_LABEL] ?? '')?.[1] === box) {
          found.set(server.id, server);
        }
      }
      const next = meta?.pagination.next_page;
      if (next == null) return [...found.values()];
      if (next <= page) throw new ByoError('failed', 'Hetzner returned a repeated server page');
      page = next;
    }
  }

  async #server(name: string): Promise<Server> {
    const [server] = await this.#servers(name);
    if (!server) throw noSuchBox(name);
    return server;
  }

  async #change(name: string, action: 'poweron' | 'shutdown', done: BoxState[]): Promise<ByoBox> {
    const server = await this.#server(name);
    if (done.includes(boxOf(server).state)) return boxOf(server);
    await this.#api.call('POST', `/servers/${server.id}/actions/${action}`, Anything);
    return this.status(name);
  }

  /** Hetzner drops everything that comes in when a firewall has no rules. The box needs only connections that it opens itself. */
  async #firewall(): Promise<number> {
    const { firewalls } = await this.#api.call('GET', `/firewalls?name=${FIREWALL}`, Firewalls);
    if (firewalls[0]) return firewalls[0].id;
    return (await this.#api.call('POST', '/firewalls', OneFirewall, { name: FIREWALL, rules: [] })).firewall.id;
  }
}

const boxOf = ({ status, labels, server_type, location }: Server): ByoBox => ({
  name: labels[BOX_LABEL] ?? '',
  state: STATES[status] ?? 'unhealthy',
  region: location.name,
  size: server_type.name,
});
