/* Node runs this file without a build for test/cloud-daemon.mjs, so it holds only syntax that Node can strip. */

export const FLY_TOKEN = 'fm2_flyOrganizationTokenForTests,fm2_flyDischargeTokenForTests';
export const FLY_DEPLOY_TOKEN = 'fm2_flyDeployTokenForOneAppOnly';
export const HETZNER_TOKEN = 'hetznerProjectTokenForTests0123456789';
export const TAILSCALE_KEY = 'tskey-auth-kTests-0123456789abcdef';

type Json = Record<string, unknown>;
export type Asked = { method: string; url: URL; authorization: string | null; body: Json };
type Machine = { id: string; state: string; region: string; config: Json };
type App = { name: string; network: unknown; secrets: Json; ips: unknown[]; volumes: { id: string; region: unknown }[]; machines: Machine[] };
type Server = { id: number; name: string; status: string; labels: Record<string, string>; server_type: Json; location: Json; userData: string; firewalls: unknown };
type Answer = { status: number; body?: unknown; headers?: Record<string, string> };

const answer = (status: number, body?: unknown, headers?: Record<string, string>): Answer => ({ status, body, ...(headers && { headers }) });
const NEXT: Record<string, string> = { created: 'started', starting: 'started', stopping: 'stopped' };
const NEXT_STATUS: Record<string, string> = { initializing: 'running', starting: 'running', stopping: 'off' };

/** Fly.io, Hetzner and an image registry behind one `fetch`. A box moves on to its next state after each look at it. */
export class FakeClouds {
  readonly asked: Asked[] = [];
  readonly apps: App[] = [];
  readonly servers: Server[] = [];
  readonly firewalls: { id: number; name: unknown; rules: unknown }[] = [];
  imageIsPublic = true;
  /** Answers a request before the cloud does. */
  intercept: ((asked: Asked) => Answer | undefined | Promise<undefined>) | null = null;
  #ids = 1;

  fetch: typeof fetch = async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init.headers);
    const asked = { method: init.method ?? 'GET', url, authorization: headers.get('authorization'), body: typeof init.body === 'string' ? (JSON.parse(init.body) as Json) : {} };
    this.asked.push(asked);
    const { status, body, headers: sent } = (await this.intercept?.(asked)) ?? this.#answer(asked);
    return new Response(body === undefined ? null : JSON.stringify(body), { status, ...(sent && { headers: sent }) });
  };

  changes(): string[] {
    return this.asked.filter(({ method }) => method !== 'GET' && method !== 'HEAD').map(({ method, url }) => `${method} ${url.host}${url.pathname}${url.search}`);
  }

  #answer(asked: Asked): Answer {
    if (asked.url.host === 'api.machines.dev') return this.#fly(asked);
    if (asked.url.host === 'api.hetzner.cloud') return this.#hetzner(asked);
    if (asked.url.host === 'ghcr.io') return this.#registry(asked);
    throw new TypeError(`fetch failed: no route to ${asked.url.host}`);
  }

  #registry({ url, authorization }: Asked): Answer {
    if (url.pathname === '/token') return this.imageIsPublic ? answer(200, { token: 'pull' }) : answer(403, { errors: [{ code: 'DENIED' }] });
    if (authorization === 'Bearer pull') return answer(200);
    return answer(401, undefined, { 'www-authenticate': `Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:l0cky12/orbit-box:pull"` });
  }

  #fly({ method, url, authorization, body }: Asked): Answer {
    const token = authorization?.replace('FlyV1 ', '');
    if (token !== FLY_TOKEN && token !== FLY_DEPLOY_TOKEN) return answer(401, { error: `the token ${token} is not valid` });
    const unknown = () => answer(404, { error: 'unknown Fly operation' });
    const path = url.pathname;
    if (method === 'GET' && path === '/v1/tokens/current') return answer(200, { tokens: [{ org_slug: 'personal', ...(token === FLY_DEPLOY_TOKEN && { apps: ['web'] }) }] });
    if (path === '/v1/apps') {
      if (method === 'GET') return answer(200, { apps: [{ name: 'my-website', network: 'default' }, ...this.apps.map(({ name, network }) => ({ name, network }))] });
      if (method !== 'POST') return unknown();
      this.apps.push({ name: String(body.name), network: body.network, secrets: {}, ips: [], volumes: [], machines: [] });
      return answer(201, { id: body.name, created_at: 0 });
    }
    const [, , , name, , id, action] = path.split('/');
    if (!name) return unknown();
    const route = `/v1/apps/${name}`;
    const app = this.apps.find((each) => each.name === name);
    if (!app) return answer(404, { error: 'app not found' });
    if (path === route) {
      if (method === 'GET') return answer(200, { name: app.name, network: app.network });
      if (method !== 'DELETE') return unknown();
      if (url.searchParams.get('force') !== 'true' && app.machines.length > 0) return answer(412, { error: 'the app still has machines' });
      this.apps.splice(this.apps.indexOf(app), 1);
      return answer(202);
    }
    if (method === 'POST' && path === `${route}/secrets`) {
      Object.assign(app.secrets, body.values);
      return answer(200, { version: 7 });
    }
    if (method === 'POST' && path === `${route}/ip_assignments`) {
      app.ips.push(body.type);
      return answer(200, {});
    }
    if (method === 'POST' && path === `${route}/volumes`) {
      const volume = { id: `vol_${this.#ids++}`, region: body.region };
      app.volumes.push(volume);
      return answer(200, volume);
    }
    if (path === `${route}/machines`) {
      if (method === 'GET') return this.#machines(app);
      return method === 'POST' ? this.#createMachine(app, body) : unknown();
    }
    if (!id) return unknown();
    const machinePath = `${route}/machines/${id}`;
    const machine = app.machines.find((each) => each.id === id);
    if (!machine) return answer(404, { error: 'machine not found' });
    if (path === machinePath) {
      if (method === 'GET') return answer(200, machine);
      if (method !== 'POST') return unknown();
      if (!Array.isArray((body.config as Json | undefined)?.mounts)) return answer(400, { error: 'a partial config would drop the volume' });
      machine.config = body.config as Json;
      return answer(200, machine);
    }
    if (method !== 'POST' || (action !== 'start' && action !== 'stop') || path !== `${machinePath}/${action}`) return unknown();
    if (machine.state !== (action === 'start' ? 'stopped' : 'started')) return answer(412, { error: `unable to ${action} machine from current state: '${machine.state}'` });
    machine.state = action === 'start' ? 'starting' : 'stopping';
    return answer(200, {});
  }

  #machines({ machines }: App): Answer {
    const shown = machines.map((machine) => ({ ...machine }));
    for (const machine of machines) machine.state = NEXT[machine.state] ?? machine.state;
    return answer(200, shown);
  }

  #createMachine(app: App, body: Json): Answer {
    const config = body.config as { mounts: { volume: string }[] } & Json;
    if (body.min_secrets_version !== 7) return answer(400, { error: 'the machine would not see the secrets' });
    if (!app.volumes.some(({ id, region }) => id === config.mounts[0]?.volume && region === body.region)) return answer(400, { error: 'volume not found in this region' });
    const machine = { id: `machine${this.#ids++}`, state: 'created', region: String(body.region), config };
    app.machines.push(machine);
    return answer(200, machine);
  }

  #hetzner({ method, url, authorization, body }: Asked): Answer {
    const refuse = (status: number, code: string, message: string) => answer(status, { error: { code, message } });
    if (authorization !== `Bearer ${HETZNER_TOKEN}`) return refuse(401, 'unauthorized', 'unable to authenticate');
    const unknown = () => refuse(404, 'not_found', 'unknown Hetzner operation');
    const path = url.pathname;
    if (path === '/v1/firewalls') {
      if (method === 'GET') return answer(200, { firewalls: this.firewalls.filter(({ name }) => name === url.searchParams.get('name')) });
      if (method !== 'POST') return unknown();
      const firewall = { id: this.#ids++, name: body.name, rules: body.rules };
      this.firewalls.push(firewall);
      return answer(201, { firewall });
    }
    if (path === '/v1/servers') {
      if (method === 'GET') return this.#serversWith(url.searchParams.get('label_selector') ?? '');
      return method === 'POST' ? this.#createServer(body) : unknown();
    }
    const [, , , id] = path.split('/');
    const route = `/v1/servers/${id}`;
    const server = this.servers.find((each) => String(each.id) === id);
    if (!server) return refuse(404, 'not_found', 'server not found');
    if (method === 'GET' && path === route) {
      const { userData: _, firewalls: __, ...shown } = server;
      return answer(200, { server: shown });
    }
    if (method === 'DELETE' && path === route) {
      this.servers.splice(this.servers.indexOf(server), 1);
      return answer(200, { action: { status: 'running' } });
    }
    if (method === 'POST' && path === `${route}/actions/poweron`) server.status = 'starting';
    else if (method === 'POST' && path === `${route}/actions/shutdown`) server.status = 'stopping';
    else return unknown();
    return answer(201, { action: { status: 'running' } });
  }

  #serversWith(selector: string): Answer {
    const [label = '', value] = selector.split('=');
    const found = this.servers.filter(({ labels }) => labels[label] !== undefined && (value === undefined || labels[label] === value));
    const shown = found.map(({ userData: _, firewalls: __, ...server }) => ({ ...server }));
    for (const server of found) server.status = NEXT_STATUS[server.status] ?? server.status;
    return answer(200, { servers: shown });
  }

  #createServer(body: Json): Answer {
    if (this.servers.some(({ name }) => name === body.name)) return answer(409, { error: { code: 'uniqueness_error', message: 'server name is already used' } });
    const server = {
      id: this.#ids++,
      name: String(body.name),
      status: 'initializing',
      labels: body.labels as Record<string, string>,
      server_type: { name: body.server_type },
      location: { name: body.location },
      userData: String(body.user_data),
      firewalls: body.firewalls,
    };
    this.servers.push(server);
    const { userData: _, firewalls: __, ...shown } = server;
    return answer(201, { server: shown, root_password: 'rootPasswordFromHetzner' });
  }
}
