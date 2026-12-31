import { describe, expect, it, onTestFinished } from 'vitest';
import type { FlyConfig, HetznerConfig } from '../src/config.ts';
import { flyProvider } from '../src/providers/fly.ts';
import { cloudInit, hetznerProvider } from '../src/providers/hetzner.ts';
import { newBoxEnv, type Deletion } from '../src/provider.ts';
import { fakeFly } from './fake-fly.ts';
import { serve } from './server.ts';

function deletion(): Deletion {
  let server: string | null = null;
  return { get server() { return server; }, remember: (id) => void (server = id) };
}

const account = '3f1c2b9e-7a4d-4c1e-9b0a-5d6e7f8a9b0c';
const box = { image: 'registry.example/orbit-box:debian13', port: 8080, issuer: 'https://cloud.orbit.test' };

async function fly() {
  const host = await fakeFly('fly-token');
  onTestFinished(() => host.close());
  const config: FlyConfig = { BOX_PROVIDER: 'fly', FLY_API_TOKEN: 'fly-token', FLY_API_ORIGIN: host.url, FLY_ORG: 'orbit', FLY_REGION: 'iad', FLY_MEMORY_MB: 2_048, FLY_VOLUME_GB: 10 };
  return { host, config, provider: flyProvider(config, box, 1) };
}

describe('Fly.io', () => {
  it('gives a box its own app, a volume for its files, and no way to start without Skydocked', async () => {
    const { host, provider } = await fly();
    expect(await provider.createBox('b1')).toEqual({ url: 'https://orbit-box-b1.fly.dev' });
    const app = host.apps.get('orbit-box-b1');
    expect(app?.machines).toMatchObject([
      {
        state: 'started',
        config: {
          image: box.image,
          env: { ORBIT_BOX_ID: 'b1', ORBIT_BOX_PORT: '8080', ORBIT_BOX_TOKEN: expect.stringMatching(/^[0-9a-f]{64}$/), ORBIT_CLOUD_ISSUER: box.issuer },
          mounts: [{ volume: app?.volumes[0]?.id, path: '/data' }],
          services: [{ internal_port: 8080, autostart: false, autostop: 'off' }],
        },
      },
    ]);
  });

  it('tells only a Home box which account it serves, and an ordinary box nothing', async () => {
    const { host, provider } = await fly();
    await provider.createBox('b1');
    await provider.createBox('h1', account);
    const env = (name: string) => (host.apps.get(`orbit-box-${name}`)?.machines[0]?.config as { env: object } | undefined)?.env;
    expect(env('b1')).not.toHaveProperty('ORBIT_HOME_ACCOUNT_ID');
    expect(env('h1')).toMatchObject({ ORBIT_BOX_ID: 'h1', ORBIT_HOME_ACCOUNT_ID: account });
  });

  it.each(['abc', `${account}\nORBIT_BOX_TOKEN=x`, account.toUpperCase(), ''])('refuses the Home account %j before it makes anything', async (bad) => {
    const { host, provider } = await fly();
    await expect(provider.createBox('h1', bad)).rejects.toThrow('lowercase UUID');
    expect(host.apps.size).toBe(0);
  });

  it.each(['POST /v1/apps', '/ip_assignments', 'POST /v1/apps/orbit-box-b1/volumes', 'POST /v1/apps/orbit-box-b1/machines'])('finishes a box when the answer to %s got lost, and makes nothing twice', async (match) => {
    const { host, provider } = await fly();
    host.failures.push({ match, late: true });
    await expect(provider.createBox('b1')).rejects.toThrow('Fly.io answered 503');
    await provider.createBox('b1');
    const app = host.apps.get('orbit-box-b1');
    expect([host.apps.size, app?.ips.length, app?.volumes.length, app?.machines.length]).toEqual([1, 1, 1, 1]);
  });

  it('stops, starts and deletes a box, waits until it is gone, and repeats each of them without harm', async () => {
    const { host, provider } = await fly();
    await provider.createBox('b1');
    const state = () => host.apps.get('orbit-box-b1')?.machines[0]?.state;
    for (let twice = 0; twice < 2; twice++) await provider.stopBox('b1');
    expect(state()).toBe('stopped');
    for (let twice = 0; twice < 2; twice++) await provider.startBox('b1');
    expect(state()).toBe('started');
    for (let twice = 0; twice < 2; twice++) await provider.destroyBox('b1', deletion());
    expect(host.apps.size).toBe(0);
    await provider.stopBox('b1');
  });

  it('does not put the operator token into an error', async () => {
    const { config } = await fly();
    const refused = flyProvider({ ...config, FLY_API_TOKEN: 'fly-token-revoked' }, box).createBox('b1');
    await expect(refused).rejects.toThrow('Fly.io answered 401');
    await expect(refused).rejects.not.toThrow('fly-token-revoked');
  });
});

describe('Hetzner', () => {
  async function hetzner({ obeysShutdown = true, outcome = 'success', isReady = async () => true }: { obeysShutdown?: boolean; outcome?: string; isReady?: (url: string) => Promise<boolean> } = {}) {
    const host = { looks: 2, lost: '' };
    const deletions: { command: string; status: string; resources: { id: number }[] }[] = [];
    const servers: { id: number; name: string; status: string; public_net: { ipv4: { ip: string } }; user_data: string }[] = [];
    const records = new Map<string, string>();
    const calls: string[] = [];
    const api = await serve((method, url, body, { headers }) => {
      if (headers.authorization !== 'Bearer hetzner-token') return { status: 401 };
      const line = `${method} ${url.pathname}`;
      calls.push(line);
      const input = body ? JSON.parse(body) : {};
      if (line === 'GET /v1/servers') return { body: { servers: servers.filter(({ name }) => name === url.searchParams.get('name')) } };
      if (line === 'POST /v1/servers') {
        servers.push({ id: servers.length + 1, name: input.name, status: 'running', public_net: { ipv4: { ip: '203.0.113.9' } }, user_data: input.user_data });
        return { status: 201, body: { server: servers.at(-1) } };
      }
      if (line === 'GET /v1/servers/actions') {
        if (host.lost === line) return (host.lost = ''), { status: 503 };
        const others = [{ command: 'shutdown_server', status: 'success', resources: [{ id: 1 }] }, { command: 'delete_server', status: 'success', resources: [{ id: 99 }] }];
        if (url.searchParams.get('page') === '1') return { body: { actions: others, meta: { pagination: { next_page: 2 } } } };
        const status = host.looks-- > 0 ? 'running' : outcome;
        return { body: { actions: deletions.map((each) => ({ ...each, status })), meta: { pagination: { next_page: null } } } };
      }
      const [, id, action] = /^\/v1\/servers\/(\d+)(?:\/actions\/(\w+))?$/.exec(url.pathname) ?? [];
      const server = servers.find((each) => each.id === Number(id));
      if (server && method === 'DELETE') {
        servers.splice(servers.indexOf(server), 1);
        deletions.unshift({ command: 'delete_server', status: 'running', resources: [{ id: server.id }] });
        return host.lost === 'DELETE' ? ((host.lost = ''), { status: 503 }) : { body: {} };
      }
      else if (server && action === 'poweron') server.status = 'running';
      else if (server && (action === 'poweroff' || (action === 'shutdown' && obeysShutdown))) server.status = 'off';
      if (server) return { status: 201, body: {} };
      const zone = '/v1/zones/boxes.orbit.test/rrsets';
      if (line === `POST ${zone}`) return records.set(input.name, input.records[0].value), { status: 201, body: {} };
      const name = /\/rrsets\/([\w-]+)\/A/.exec(url.pathname)?.[1] ?? '';
      if (!records.has(name)) return { status: 404, body: { error: { code: 'not_found' } } };
      if (method === 'DELETE') records.delete(name);
      return { body: {} };
    });
    onTestFinished(() => api.close());
    const config: HetznerConfig = {
      BOX_PROVIDER: 'hetzner', HETZNER_API_TOKEN: 'hetzner-token', HETZNER_API_ORIGIN: api.url,
      HETZNER_DNS_ZONE: 'boxes.orbit.test', HETZNER_LOCATION: 'nbg1', HETZNER_SERVER_TYPE: 'cx23',
    };
    return { provider: hetznerProvider(config, box, 1, isReady), servers, records, calls, host };
  }

  it('creates a server and its name once, however often it is asked', async () => {
    const { provider, servers, records } = await hetzner();
    expect(await provider.createBox('b1')).toEqual({ url: 'https://orbit-box-b1.boxes.orbit.test' });
    await provider.createBox('b1');
    expect(servers).toHaveLength(1);
    expect([...records]).toEqual([['orbit-box-b1', '203.0.113.9']]);
    expect(servers[0]?.user_data).toContain('ORBIT_BOX_ID=b1');
  });

  it('puts the Home account in the server of a Home box and nowhere else', async () => {
    const { provider, servers } = await hetzner();
    await provider.createBox('b1');
    await provider.createBox('h1', account);
    const [plain, home] = servers.map(({ user_data }) => user_data as string);
    expect(plain).not.toContain('ORBIT_HOME_ACCOUNT_ID');
    expect(home).toContain(`ORBIT_HOME_ACCOUNT_ID=${account}\\n`);
  });

  it('refuses a Home account that could add lines to the env file, before it makes a server', async () => {
    const { provider, servers, calls } = await hetzner();
    await expect(provider.createBox('h1', `${account}\nORBIT_BOX_TOKEN=x`)).rejects.toThrow('lowercase UUID');
    expect(servers).toEqual([]);
    expect(calls.filter((line) => line.startsWith('POST'))).toEqual([]);
    expect(() => cloudInit('h1', 'h1.boxes.orbit.test', box, 'x\ny')).toThrow('lowercase UUID');
  });

  it('asks the system to shut down, and cuts the power only when it does not', async () => {
    const polite = await hetzner();
    await polite.provider.createBox('b1');
    await polite.provider.stopBox('b1');
    expect(polite.servers[0]?.status).toBe('off');
    expect(polite.calls).not.toContain('POST /v1/servers/1/actions/poweroff');
    const stuck = await hetzner({ obeysShutdown: false });
    await stuck.provider.createBox('b1');
    await stuck.provider.stopBox('b1');
    expect(stuck.calls).toContain('POST /v1/servers/1/actions/poweroff');
    await stuck.provider.startBox('b1');
    expect(stuck.servers[0]?.status).toBe('running');
  });

  it('is ready only when the box itself answers', async () => {
    const asked: string[] = [];
    const isReady = async (url: string) => asked.push(url) === 3;
    const { provider } = await hetzner({ isReady });
    await provider.createBox('b1');
    expect(asked).toEqual(Array(3).fill('https://orbit-box-b1.boxes.orbit.test'));
  });

  it('says so when Hetzner gives up on a deletion', async () => {
    const { provider } = await hetzner({ outcome: 'error' });
    await provider.createBox('b1');
    await expect(provider.destroyBox('b1', deletion())).rejects.toThrow('is error');
  });

  it('deletes the server and its name, waits until they are gone, and does no harm when they already are', async () => {
    const { provider, servers, records, calls } = await hetzner();
    await provider.createBox('b1');
    const { server, remember } = deletion();
    for (let twice = 0; twice < 2; twice++) await provider.destroyBox('b1', { server, remember });
    expect([servers.length, records.size]).toEqual([0, 0]);
    expect(calls.filter((line) => line === 'GET /v1/servers/actions')).toHaveLength(6);
  });

  it.each(['GET /v1/servers/actions', 'DELETE'])('waits for the same deletion on the next try when the answer to %s got lost', async (lost) => {
    const { provider, servers, host } = await hetzner();
    await provider.createBox('b1');
    const kept = deletion();
    Object.assign(host, { lost, looks: 1_000 });
    await expect(provider.destroyBox('b1', kept)).rejects.toThrow('answered 503');
    expect(servers).toEqual([]);
    await expect(provider.destroyBox('b1', kept)).rejects.toThrow('is running');
    host.looks = 0;
    await provider.destroyBox('b1', kept);
  });

  it('starts the image behind Caddy and never on a public port, and keeps both folders of the box', () => {
    const { write_files: files } = JSON.parse(cloudInit('b1', 'b1.boxes.orbit.test', box).replace('#cloud-config\n', ''));
    const [caddy, env, service] = files.map(({ content }: { content: string }) => content);
    expect(caddy).toContain('b1.boxes.orbit.test {\n\treverse_proxy 127.0.0.1:8080');
    expect(env).toMatch(/^ORBIT_BOX_ID=b1\nORBIT_BOX_PORT=8080\nORBIT_BOX_TOKEN=[0-9a-f]{64}\nORBIT_CLOUD_ISSUER=https:\/\/cloud\.orbit\.test\n$/);
    expect(service).toContain('--publish 127.0.0.1:8080:8080 --volume orbit-home:/home/orbit --volume orbit-workspace:/workspace');
    expect(files[1].permissions).toBe('0600');
    const home = JSON.parse(cloudInit('h1', 'h1.boxes.orbit.test', box, account).replace('#cloud-config\n', '')).write_files[1].content as string;
    expect(home.split('\n')).toContain(`ORBIT_HOME_ACCOUNT_ID=${account}`);
  });

  it('turns on CLI subscriptions only for a Home, and only when the operator asks', () => {
    const optedIn = { ...box, homeCli: true };
    expect(newBoxEnv('h1', optedIn, account)).toHaveProperty('ORBIT_PRIVATE_HOME_CLI', '1');
    expect(newBoxEnv('b1', optedIn)).not.toHaveProperty('ORBIT_PRIVATE_HOME_CLI');
    expect(newBoxEnv('h1', box, account)).not.toHaveProperty('ORBIT_PRIVATE_HOME_CLI');
  });
});
