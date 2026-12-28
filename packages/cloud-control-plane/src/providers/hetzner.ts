import { z } from 'zod';
import type { HetznerConfig } from '../config.ts';
import { newBoxEnv, upstreamName, type BoxImage, type BoxProvider } from '../provider.ts';
import { eventually, orIfStatus, upstream } from './upstream.ts';

const Server = z.object({ id: z.number(), status: z.string(), public_net: z.object({ ipv4: z.object({ ip: z.string() }).nullable() }) });
type Server = z.infer<typeof Server>;
const Servers = z.object({ servers: z.array(Server) });
const Created = z.object({ server: Server });
const Actions = z.object({
  actions: z.array(z.object({ command: z.string(), status: z.string(), resources: z.array(z.object({ id: z.number() })) })),
  meta: z.object({ pagination: z.object({ next_page: z.number().nullable() }) }),
});
const DNS_TTL_SECONDS = 60;
const TRIES = 60;
const SETUP_TRIES = 150;

async function answers(url: string): Promise<boolean> {
  try {
    return (await fetch(`${url}/healthz`, { redirect: 'error', signal: AbortSignal.timeout(5_000) })).ok;
  } catch {
    return false;
  }
}

/**
 * Bots run their commands inside bubblewrap, which needs namespaces and mounts that the default profiles of Docker refuse.
 */
export const DOCKER_FLAGS =
  '--cap-drop ALL --security-opt no-new-privileges --security-opt apparmor=unconfined --security-opt seccomp=unconfined --shm-size 512m --pids-limit 2048';

/** The user data of the server holds the token of the box, so nothing in the box may read it from the metadata address. */
const serviceFor = ({ image, port }: BoxImage) => `[Unit]
Description=Skydocked box
Requires=docker.service
Wants=network-online.target
After=docker.service network-online.target

[Service]
TimeoutStartSec=infinity
ExecStartPre=/bin/sh -c 'iptables -C DOCKER-USER -d 169.254.169.254 -j DROP || iptables -I DOCKER-USER -d 169.254.169.254 -j DROP'
ExecStartPre=-/usr/bin/docker rm --force orbit-box
ExecStart=/usr/bin/docker run --rm --name orbit-box --env-file /etc/orbit-box.env --publish 127.0.0.1:${port}:${port} --volume orbit-home:/home/orbit --volume orbit-workspace:/workspace ${DOCKER_FLAGS} ${image}
ExecStop=/usr/bin/docker stop orbit-box
Restart=always
RestartSec=15

[Install]
WantedBy=multi-user.target
`;

/** Caddy gets the certificate, so the box needs a name in a DNS zone that Hetzner hosts for the operator. JSON is valid YAML. */
export function cloudInit(id: string, host: string, box: BoxImage, homeAccountId?: string): string {
  const env = Object.entries(newBoxEnv(id, box, homeAccountId)).map(([name, value]) => `${name}=${value}\n`).join('');
  return `#cloud-config\n${JSON.stringify({
    ssh_pwauth: false,
    package_update: true,
    packages: ['caddy', 'docker.io', 'iptables'],
    write_files: [
      { path: '/etc/caddy/Caddyfile', content: `${host} {\n\treverse_proxy 127.0.0.1:${box.port}\n}\n` },
      { path: '/etc/orbit-box.env', permissions: '0600', content: env },
      { path: '/etc/systemd/system/orbit-box.service', content: serviceFor(box) },
    ],
    runcmd: [
      ['systemctl', 'disable', '--now', 'ssh.socket', 'ssh.service'],
      ['systemctl', 'daemon-reload'],
      ['systemctl', 'enable', '--now', '--no-block', 'orbit-box.service'],
      ['systemctl', 'restart', 'caddy'],
    ],
  })}\n`;
}

export function hetznerProvider(config: HetznerConfig, box: BoxImage, pauseMs = 2_000, isReady = answers): BoxProvider {
  const call = upstream('Hetzner', config.HETZNER_API_ORIGIN, config.HETZNER_API_TOKEN);
  const zone = `/v1/zones/${config.HETZNER_DNS_ZONE}/rrsets`;
  const hostOf = (id: string) => `${upstreamName(id)}.${config.HETZNER_DNS_ZONE}`;
  const urlOf = (id: string) => `https://${hostOf(id)}`;

  const serversOf = async (id: string) => Servers.parse(await call('GET', `/v1/servers?name=${upstreamName(id)}`)).servers;
  const serverOf = async (id: string) => (await serversOf(id)).find(({ status }) => status !== 'deleting') ?? null;

  /** Hetzner lists a deletion longer than the server, so it can be found again after an answer got lost. */
  const deletionOf = async (server: string): Promise<string | null> => {
    for (let page: number | null = 1; page !== null; ) {
      const { actions, meta } = Actions.parse(await call('GET', `/v1/servers/actions?sort=started:desc&per_page=50&page=${page}`));
      const deletion = actions.find(({ command, resources }) => command === 'delete_server' && resources.some(({ id }) => String(id) === server));
      if (deletion) return deletion.status;
      page = meta.pagination.next_page;
    }
    return null;
  };

  const reaches = (id: string, wanted: string) => eventually(async () => (await serverOf(id))?.status === wanted, TRIES, pauseMs);

  const start = async (id: string, server: Server) => {
    if (server.status === 'off') await call('POST', `/v1/servers/${server.id}/actions/poweron`);
    if (!(await reaches(id, 'running'))) throw new Error(`the Hetzner server of box ${id} did not start`);
    // A new server runs long before it has installed Docker, fetched the image and got a certificate.
    if (!(await eventually(() => isReady(urlOf(id)), SETUP_TRIES, pauseMs))) throw new Error(`box ${id} does not answer at ${urlOf(id)} yet`);
  };

  const createServer = async (id: string, homeAccountId?: string): Promise<Server> => {
    const created = await call('POST', '/v1/servers', {
      name: upstreamName(id),
      server_type: config.HETZNER_SERVER_TYPE,
      location: config.HETZNER_LOCATION,
      image: 'debian-13',
      user_data: cloudInit(id, hostOf(id), box, homeAccountId),
      labels: { 'orbit-box': id },
    });
    return Created.parse(created).server;
  };

  return {
    async createBox(id, homeAccountId) {
      const server = (await serverOf(id)) ?? (await createServer(id, homeAccountId));
      const address = server.public_net.ipv4?.ip;
      if (!address) throw new Error(`the Hetzner server of box ${id} has no IPv4 address`);
      const record = { name: upstreamName(id), type: 'A', ttl: DNS_TTL_SECONDS, records: [{ value: address }] };
      const isKnown = (await orIfStatus([404], null, call('GET', `${zone}/${record.name}/A`))) !== null;
      if (isKnown) await call('POST', `${zone}/${record.name}/A/actions/set_records`, { records: record.records });
      else await call('POST', zone, record);
      await start(id, server);
      return { url: urlOf(id) };
    },
    async startBox(id) {
      const server = await serverOf(id);
      if (!server) throw new Error(`Hetzner has no server for box ${id}`);
      await start(id, server);
    },
    async stopBox(id) {
      const server = await serverOf(id);
      if (!server || server.status === 'off') return;
      await call('POST', `/v1/servers/${server.id}/actions/shutdown`);
      if (await reaches(id, 'off')) return;
      await call('POST', `/v1/servers/${server.id}/actions/poweroff`);
      if (!(await reaches(id, 'off'))) throw new Error(`the Hetzner server of box ${id} did not stop`);
    },
    async destroyBox(id, { server: known, remember }) {
      await orIfStatus([404], null, call('DELETE', `${zone}/${upstreamName(id)}/A`));
      const [listed] = await serversOf(id);
      const server = listed ? String(listed.id) : known;
      if (server === null) return;
      if (listed && server !== known) remember(server);
      if (listed && listed.status !== 'deleting') await call('DELETE', `/v1/servers/${server}`);
      // The server leaves the list at once, but Hetzner is done only when the deletion succeeded.
      let status: string | null = null;
      const isSettled = async () => ['success', 'error'].includes((status = await deletionOf(server)) ?? '');
      await eventually(isSettled, TRIES, pauseMs);
      if (status !== 'success') throw new Error(`the deletion of the Hetzner server of box ${id} is ${status ?? 'not known'}`);
      if (!(await eventually(async () => (await serversOf(id)).length === 0, TRIES, pauseMs))) throw new Error(`Hetzner did not delete the server of box ${id}`);
    },
  };
}
