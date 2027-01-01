import { execFileSync, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { stageHetznerService } from '../src/boxes/hetzner-provider.js';
import { ByoBoxes, CloudToken, type CloudView } from '../src/boxes/byo-boxes.js';
import type { BoxConnection, ByoBox, ByoBoxSpec, CloudId } from '../src/boxes/byo-types.js';
import { EncryptedFileKeychain } from '../src/keychain.js';
import { Secrets } from '../src/secrets.js';
import { FakeClouds, FLY_DEPLOY_TOKEN, FLY_TOKEN, HETZNER_TOKEN, TAILSCALE_KEY } from './fake-clouds.js';
import { makeHome, spawnDaemon } from './helpers.js';

const IMAGE = 'ghcr.io/l0cky12/orbit-box:debian13';
const TOKENS = { fly: FLY_TOKEN, hetzner: HETZNER_TOKEN };
const SPECS: Record<CloudId, ByoBoxSpec> = {
  fly: { name: 'dev', region: 'iad', size: '2x-2gb' },
  hetzner: { name: 'dev', region: 'nbg1', size: 'cx23', tailscaleKey: TAILSCALE_KEY },
};

function setUp(home = makeHome().path) {
  const clouds = new FakeClouds();
  const boxes = new ByoBoxes({ image: IMAGE, secrets: new Secrets({}), openKeychain: async () => new EncryptedFileKeychain(home), send: clouds.fetch });
  return { clouds, boxes, home };
}

async function signedIn(cloud: CloudId) {
  const world = setUp();
  await world.boxes.saveToken(cloud, TOKENS[cloud]);
  return { ...world, provider: await world.boxes.provider(cloud) };
}

const boxesOf = (views: CloudView[], cloud: CloudId) => {
  const status = views.find(({ id }) => id === cloud)?.status;
  return status?.state === 'ready' ? status.boxes : status;
};

const filesIn = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .map((name) => join(folder, name))
    .filter((path) => statSync(path).isFile());

describe.each(['fly', 'hetzner'] as const)('a box on %s', (cloud) => {
  it('is created, stopped, started and destroyed', async () => {
    const { boxes, provider } = await signedIn(cloud);
    const { region, size } = SPECS[cloud];
    expect(await boxes.create(cloud, SPECS[cloud])).toEqual({ name: 'dev', state: 'starting', region, size });
    await provider.status('dev');
    expect(await provider.status('dev')).toEqual({ name: 'dev', state: 'running', region, size });

    expect((await provider.stopBox('dev')).state).toBe('stopping');
    expect((await provider.status('dev')).state).toBe('stopped');
    expect((await provider.startBox('dev')).state).toBe('starting');
    expect((await provider.status('dev')).state).toBe('running');

    await provider.destroyBox('dev');
    expect(boxesOf(await boxes.overview(), cloud)).toEqual([]);
    await expect(provider.status('dev')).rejects.toMatchObject({ kind: 'missing' });
  });

  it('can be started, stopped and destroyed twice', async () => {
    const { boxes, clouds, provider } = await signedIn(cloud);
    await boxes.create(cloud, SPECS[cloud]);
    await provider.status('dev');
    expect((await provider.startBox('dev')).state).toBe('running');
    await provider.stopBox('dev');
    await provider.status('dev');
    const before = clouds.changes().length;
    expect((await provider.stopBox('dev')).state).toBe('stopped');
    expect(clouds.changes()).toHaveLength(before);
    await provider.destroyBox('dev');
    await provider.destroyBox('dev');
  });

  it('gives a link with a ticket that the bridge of the box accepts, and an address and token for the phone', async () => {
    const { boxes, provider } = await signedIn(cloud);
    await boxes.create(cloud, SPECS[cloud]);
    await provider.status('dev');
    const { desktopUrl, phone } = await provider.connectUrl('dev');
    const { origin, pathname, hash } = new URL(desktopUrl);
    expect(origin + pathname).toBe(`${phone.address}/desktop/vnc.html`);
    const [, expires = '', proof] = /^socket\?ticket=(\d+)\.([0-9a-f]{64})$/.exec(new URLSearchParams(hash.slice(1)).get('path') ?? '') ?? [];
    expect(Number(expires)).toBeGreaterThan(Date.now());
    expect(proof).toBe(createHmac('sha256', phone.token).update(`desktop:${expires}`).digest('hex'));
    expect(hash).not.toContain(phone.token);
  });

  it('is refused when its name is taken, and the first one keeps its key', async () => {
    const { boxes, clouds, provider } = await signedIn(cloud);
    await boxes.create(cloud, SPECS[cloud]);
    await provider.status('dev');
    const { phone } = await provider.connectUrl('dev');
    const before = clouds.changes().length;
    await expect(boxes.create(cloud, SPECS[cloud])).rejects.toMatchObject({ kind: 'exists' });
    expect(clouds.changes()).toHaveLength(before);
    expect((await provider.connectUrl('dev')).phone).toEqual(phone);
  });

  it('is not created when a cloud server cannot download the image', async () => {
    const { boxes, clouds } = await signedIn(cloud);
    clouds.imageIsPublic = false;
    const refused = await boxes.create(cloud, SPECS[cloud]).catch((error: unknown) => error);
    expect(refused).toMatchObject({ kind: 'image_missing', message: expect.stringContaining('Nothing was created') });
    expect(refused).toMatchObject({ message: expect.stringContaining('missing or private') });
    expect(clouds.changes()).toEqual([]);
  });

  it.each([
    ['its sign-in is rate limited', '/token', 429],
    ['its sign-in is down', '/token', 503],
    ['its sign-in gives no token', '/token', 200],
    ['the image is rate limited', '/v2/', 429],
    ['the image cannot be looked up', '/v2/', 500],
    ...['token', 'access_token'].flatMap(field =>
      ['', ' ', '\t'].map(value => [`its sign-in gives blank ${field} ${JSON.stringify(value)}`, '/token', 200, { [field]: value }] as [string, string, number, object])),
  ])('says to try again, not that the image is private, when %s', async (_, path, status, body?: object) => {
    const { boxes, clouds } = await signedIn(cloud);
    clouds.intercept = ({ url }) => (url.host === 'ghcr.io' && url.pathname.startsWith(path) ? { status, body } : undefined);
    const refused = await boxes.create(cloud, SPECS[cloud]).catch((error: unknown) => error);
    expect(refused).toMatchObject({ kind: 'unreachable', message: expect.stringMatching(/ghcr\.io.*Nothing was created.*Try again/) });
    expect(refused).not.toMatchObject({ message: expect.stringContaining('private') });
    expect(clouds.changes()).toEqual([]);
  });

  it.each(['token', 'access_token'])('is created when the registry calls its token %s', async field => {
    const { boxes, clouds } = await signedIn(cloud);
    clouds.intercept = ({ url }) => (url.host === 'ghcr.io' && url.pathname === '/token' ? { status: 200, body: { [field]: 'pull' } } : undefined);
    expect(await boxes.create(cloud, SPECS[cloud])).toMatchObject({ name: 'dev' });
  });

  it('is created once when the user asks twice at the same time', async () => {
    const { boxes, clouds } = await signedIn(cloud);
    const results = await Promise.allSettled([boxes.create(cloud, SPECS[cloud]), boxes.create(cloud, { ...SPECS[cloud], name: 'other' })]);
    expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'rejected']);
    expect(clouds.apps.length + clouds.servers.length).toBe(1);
  });

  it.each([
    ['region', { region: 'moon' }],
    ['size', { size: 'huge' }],
  ])('needs a %s that Skydocked offers', async (_, change) => {
    const { boxes, clouds } = await signedIn(cloud);
    await expect(boxes.create(cloud, { ...SPECS[cloud], ...change })).rejects.toMatchObject({ kind: 'invalid' });
    expect(clouds.changes()).toEqual([]);
  });

  it('keeps the last known token when a new one is refused', async () => {
    const { boxes } = await signedIn(cloud);
    await expect(boxes.saveToken(cloud, 'aTokenThatTheCloudDoesNotKnow')).rejects.toMatchObject({ kind: 'token_refused' });
    expect(boxesOf(await boxes.overview(), cloud)).toEqual([]);
  });

  it('is found again after a restart, with its key', async () => {
    const { boxes, clouds, home, provider } = await signedIn(cloud);
    await boxes.create(cloud, SPECS[cloud]);
    await provider.status('dev');
    const { phone } = await provider.connectUrl('dev');
    const later = new ByoBoxes({ image: IMAGE, secrets: new Secrets({}), openKeychain: async () => new EncryptedFileKeychain(home), send: clouds.fetch });
    expect(boxesOf(await later.overview(), cloud)).toMatchObject([{ name: 'dev' }]);
    expect((await (await later.provider(cloud)).connectUrl('dev')).phone).toEqual(phone);
  });

  it('shows why the cloud cannot be reached, without the token', async () => {
    const { boxes, clouds } = await signedIn(cloud);
    clouds.intercept = ({ authorization }) => {
      throw new TypeError(`fetch failed for ${authorization}`);
    };
    const view = (await boxes.overview()).find(({ id }) => id === cloud);
    expect(view?.status).toEqual({ state: 'error', message: expect.stringMatching(/^cannot reach .*\[redacted:/) });
    expect(JSON.stringify(view)).not.toContain(TOKENS[cloud]);
  });
});

describe('Fly.io', () => {
  it('is asked for a Machine that sleeps when idle, wakes on a request and keeps its data on a volume', async () => {
    const { boxes, clouds } = await signedIn('fly');
    await boxes.create('fly', SPECS.fly);
    const [app] = clouds.apps;
    expect(app?.name).toMatch(/^skydocked-box-dev-[0-9a-f]{8}$/);
    expect(app?.network).toBe(app?.name);
    expect(app?.ips).toEqual(['v6', 'shared_v4']);
    expect(app?.machines[0]?.config).toMatchObject({
      image: IMAGE,
      guest: { cpu_kind: 'shared', cpus: 2, memory_mb: 2048 },
      mounts: [{ volume: app?.volumes[0]?.id, path: '/data' }],
      services: [{ autostop: 'stop', autostart: true, min_machines_running: 0 }],
    });
    expect(app?.secrets.ORBIT_BOX_TOKEN).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(app?.machines)).not.toContain(app?.secrets.ORBIT_BOX_TOKEN);
  });

  it('removes everything it created when there is no room for the Machine', async () => {
    const { boxes, clouds } = await signedIn('fly');
    clouds.intercept = ({ method, url }) => (method === 'POST' && url.pathname.endsWith('/machines') ? { status: 409, body: { error: 'no capacity', status: 'insufficient_capacity' } } : undefined);
    await expect(boxes.create('fly', SPECS.fly)).rejects.toMatchObject({ kind: 'out_of_stock' });
    expect(clouds.changes().at(-1)).toMatch(/^DELETE .*\?force=true$/);
    expect(clouds.apps).toEqual([]);
  });

  it('still lists a box that it could neither finish nor remove, so the user can destroy it', async () => {
    const { boxes, clouds, provider } = await signedIn('fly');
    clouds.intercept = ({ method, url }) => (method === 'DELETE' || (method === 'POST' && url.pathname.endsWith('/machines')) ? { status: 500, body: { error: 'try later' } } : undefined);
    await expect(boxes.create('fly', SPECS.fly)).rejects.toThrow('destroy the box in the list');
    clouds.intercept = null;
    expect(boxesOf(await boxes.overview(), 'fly')).toEqual([{ name: 'dev', state: 'unhealthy', region: null, size: null }]);
    await expect(provider.startBox('dev')).rejects.toThrow('did not finish creating');
    await provider.destroyBox('dev');
    expect(clouds.apps).toEqual([]);
  });

  it('gives a link to a box that sleeps, because opening it wakes the box', async () => {
    const { boxes, provider } = await signedIn('fly');
    await boxes.create('fly', SPECS.fly);
    await provider.status('dev');
    await provider.stopBox('dev');
    expect((await provider.status('dev')).state).toBe('stopped');
    expect((await provider.connectUrl('dev')).phone.address).toMatch(/^https:\/\/skydocked-box-dev-[0-9a-f]{8}\.fly\.dev$/);
  });

  it('gives way when another computer creates a box with the same name at the same time', async () => {
    const { boxes, clouds } = await signedIn('fly');
    const other = { name: 'orbit-box-dev-0a1b2c3d', network: 'orbit-box-dev-0a1b2c3d', secrets: {}, ips: [], volumes: [], machines: [] };
    clouds.intercept = ({ method, url }) => {
      if (method === 'POST' && url.pathname === '/v1/apps') clouds.apps.push(other);
      return undefined;
    };
    await expect(boxes.create('fly', SPECS.fly)).rejects.toMatchObject({ kind: 'exists' });
    expect(clouds.apps).toEqual([other]);
    await expect((await boxes.provider('fly')).connectUrl('dev')).rejects.toThrow('does not have the key of dev');
  });

  it('lists, stops and destroys a box that has the name from before the rename, and does not make a second one', async () => {
    const { boxes, clouds, provider } = await signedIn('fly');
    await boxes.create('fly', SPECS.fly);
    const [app] = clouds.apps;
    app!.name = app!.network = 'orbit-box-dev-0a1b2c3d';
    await expect(boxes.create('fly', SPECS.fly)).rejects.toMatchObject({ kind: 'exists' });
    await provider.stopBox('dev');
    expect(boxesOf(await boxes.overview(), 'fly')).toMatchObject([{ name: 'dev', state: 'stopped' }]);
    expect((await provider.connectUrl('dev')).phone.address).toBe('https://orbit-box-dev-0a1b2c3d.fly.dev');
    await provider.destroyBox('dev');
    expect(clouds.apps).toEqual([]);
  });

  it('never touches an app that is not a box', async () => {
    const { clouds, provider } = await signedIn('fly');
    clouds.apps.push({ name: 'orbit-box-dev-0a1b2c3d', network: 'default', secrets: {}, ips: [], volumes: [], machines: [] });
    expect(await provider.listBoxes()).toEqual([]);
    for (const name of ['my-website', 'dev']) await provider.destroyBox(name);
    expect(clouds.changes()).toEqual([]);
  });

  it('takes a token as flyctl prints it, and refuses one for a single app', async () => {
    const { boxes, clouds } = setUp();
    await boxes.saveToken('fly', CloudToken.parse(`FlyV1 ${FLY_TOKEN}\n`));
    expect(clouds.asked.every(({ authorization }) => authorization === `FlyV1 ${FLY_TOKEN}`)).toBe(true);
    await expect(boxes.saveToken('fly', FLY_DEPLOY_TOKEN)).rejects.toMatchObject({ kind: 'token_refused' });
  });
});

describe('Hetzner', () => {
  it('lists each matching server once across pages and reports a later page failure', async () => {
    const { clouds, provider } = await signedIn('hetzner');
    const server = (id: number, name: string, host = name, prefix = 'skydocked-box') => ({
      id, status: 'running', server_type: { name: 'cx23' }, location: { name: 'nbg1' },
      labels: { 'orbit-box': name, 'orbit-host': `${prefix}-${host}-1234abcd` },
    });
    const last = server(1, 'zulu');
    const pages: string[] = [];
    let fail = false;
    clouds.intercept = ({ url }) => {
      const page = url.searchParams.get('page') ?? '1';
      pages.push(page);
      if (url.searchParams.get('label_selector') !== 'orbit-box' || url.searchParams.get('per_page') !== '50') return { status: 400 };
      if (page === '1') return { status: 200, body: { servers: [last, server(2, 'other', 'wrong')], meta: { pagination: { next_page: 2 } } } };
      if (fail || page !== '2') return { status: 503 };
      return { status: 200, body: { servers: [last, server(3, 'alpha', 'alpha', 'orbit-box'), server(4, 'wrong', 'other')], meta: { pagination: { next_page: null } } } };
    };
    expect((await provider.listBoxes()).map(({ name }) => name)).toEqual(['alpha', 'zulu']);
    expect(pages).toEqual(['1', '2']);
    fail = true;
    await expect(provider.listBoxes()).rejects.toMatchObject({ kind: 'failed', message: expect.stringContaining('HTTP 503') });
    expect(pages).toEqual(['1', '2', '1', '2']);
  });

  const cloudInitOf = (clouds: FakeClouds) => {
    const [header, ...rest] = (clouds.servers[0]?.userData ?? '').split('\n');
    expect(header).toBe('#cloud-config');
    return JSON.parse(rest.join('\n')) as { packages: string[]; write_files: { path: string; permissions: string; content: string }[] };
  };

  it('stages only the current service and helper, pinned to the installed image', async () => {
    const { boxes, clouds } = await signedIn('hetzner');
    await boxes.create('hetzner', SPECS.hetzner);
    const image = 'sha256:' + 'a'.repeat(64);
    const files = stageHetznerService(image);
    expect(files.map(file => file.path)).toEqual(['/usr/local/sbin/orbit-box-create', '/etc/systemd/system/orbit-box.service']);
    for (const file of files) {
      const original = cloudInitOf(clouds).write_files.find(each => each.path === file.path)!;
      expect(file).toEqual({ ...original, content: original.content.replace(IMAGE, image) });
    }
    for (const invalid of [IMAGE, 'sha256:abc', image + ' extra']) expect(() => stageHetznerService(invalid)).toThrow(/image ID/);
  });

  it('is asked for a Debian 13 server that nobody can reach from the internet, and that sets itself up', async () => {
    const { boxes, clouds } = await signedIn('hetzner');
    await boxes.create('hetzner', SPECS.hetzner);
    expect(clouds.asked.find(({ method, url }) => method === 'POST' && url.pathname === '/v1/servers')?.body).toMatchObject({ server_type: 'cx23', image: 'debian-13', location: 'nbg1' });
    expect(clouds.firewalls).toMatchObject([{ rules: [] }]);
    expect(clouds.servers[0]?.firewalls).toEqual([{ firewall: clouds.firewalls[0]?.id }]);

    const { packages, write_files } = cloudInitOf(clouds);
    const file = (path: string) => write_files.find((each) => each.path === path);
    expect(packages).toContain('docker.io');
    expect(file('/etc/orbit-box/tailscale-key')).toMatchObject({ permissions: '0600', content: TAILSCALE_KEY });
    expect(file('/etc/orbit-box/env')).toMatchObject({ permissions: '0600', content: expect.stringMatching(/^ORBIT_BOX_TOKEN=[0-9a-f]{64}\nORBIT_BOX_PORT=7720\n$/) });
    expect(packages).toContain('jq');
    const service = file('/etc/systemd/system/orbit-box.service')?.content;
    expect(service).toContain('ExecStartPre=/usr/local/sbin/orbit-box-create');
    expect(service).toContain('ExecStart=/usr/bin/docker start --attach orbit-box');
    const create = file('/usr/local/sbin/orbit-box-create')?.content;
    expect(create).toContain(IMAGE);
    expect(create).toContain('--cap-drop ALL --security-opt no-new-privileges');
    expect(create).not.toContain('systempaths=unconfined');
  });

  it.skipIf(!process.env.CI && spawnSync('jq', ['--version']).status !== 0)('keeps Docker masks and read-only paths outside /proc', async () => {
    const { boxes, clouds } = await signedIn('hetzner');
    await boxes.create('hetzner', SPECS.hetzner);
    const script = cloudInitOf(clouds).write_files.find((file) => file.path === '/usr/local/sbin/orbit-box-create')?.content;
    if (!script) throw new Error('missing container creation script');
    const defaults = {
      AutoRemove: true,
      Binds: ['orbit-home:/home/orbit', 'orbit-workspace:/workspace'],
      PortBindings: { '7720/tcp': [{ HostIp: '127.0.0.1', HostPort: '7720' }] },
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges'],
      ShmSize: 536870912,
      PidsLimit: 2048,
      MaskedPaths: ['/sys/firmware', '/sys/new-mask'],
      ReadonlyPaths: ['/sys/new-readonly', '/process/info'],
    };
    const run = `
      docker() {
        case "$1" in
          create) echo probe ;;
          inspect) cat ;;
          rm) : ;;
          *) exit 1 ;;
        esac
      }
      curl() { cat >&3; }
      exec 3>&1
      ${script.replace('/etc/orbit-box/env', '/dev/null')}
    `;
    for (const at of [0, 1, 2]) {
      const host = structuredClone(defaults);
      host.MaskedPaths.splice(at, 0, '/proc/keys');
      host.ReadonlyPaths.splice(at, 0, '/proc/sys');
      const input = JSON.stringify([{ HostConfig: host }]);
      const output = execFileSync('bash', ['-c', run], { input, encoding: 'utf8' });
      expect(JSON.parse(output).HostConfig).toEqual(defaults);
    }
  });

  it('reuses its firewall, and gives a box that is created again a new name in the tailnet', async () => {
    const { boxes, clouds, provider } = await signedIn('hetzner');
    const addressOfNew = async () => {
      await boxes.create('hetzner', SPECS.hetzner);
      await provider.status('dev');
      const { phone } = await provider.connectUrl('dev');
      await provider.destroyBox('dev');
      return phone.address;
    };
    const [first, second] = [await addressOfNew(), await addressOfNew()];
    expect(first).toMatch(/^http:\/\/skydocked-box-dev-[0-9a-f]{8}:7720$/);
    expect(second).not.toBe(first);
    expect(clouds.firewalls).toHaveLength(1);
  });

  it('connects to and destroys a server that has the names from before the rename', async () => {
    const { boxes, clouds, provider } = await signedIn('hetzner');
    await boxes.create('hetzner', SPECS.hetzner);
    const [server] = clouds.servers;
    server!.name = 'orbit-box-dev';
    server!.labels['orbit-host'] = 'orbit-box-dev-1234abcd';
    await expect(boxes.create('hetzner', SPECS.hetzner)).rejects.toMatchObject({ kind: 'exists' });
    await provider.status('dev');
    expect((await provider.connectUrl('dev')).phone.address).toBe('http://orbit-box-dev-1234abcd:7720');
    await provider.destroyBox('dev');
    expect(clouds.servers).toEqual([]);
  });

  it('still controls and destroys a server that the user renamed', async () => {
    const { boxes, clouds, provider } = await signedIn('hetzner');
    await boxes.create('hetzner', SPECS.hetzner);
    for (const server of clouds.servers) server.name = 'renamed-in-the-console';
    await provider.status('dev');
    expect((await provider.connectUrl('dev')).phone.address).toMatch(/^http:\/\/skydocked-box-dev-/);
    await boxes.destroy('hetzner', 'dev');
    expect(clouds.servers).toEqual([]);
  });

  it('never touches a server that only has the label of a box', async () => {
    const { clouds, provider } = await signedIn('hetzner');
    clouds.servers.push({ id: 9, name: 'my-website', status: 'running', labels: { 'orbit-box': 'dev' }, server_type: { name: 'cx23' }, location: { name: 'nbg1' }, userData: '', firewalls: [] });
    expect(await provider.listBoxes()).toEqual([]);
    await provider.destroyBox('dev');
    expect(clouds.changes()).toEqual([]);
  });

  it('needs a Tailscale key, and does not connect to a server that is off', async () => {
    const { boxes, provider } = await signedIn('hetzner');
    const { tailscaleKey: _, ...withoutKey } = SPECS.hetzner;
    await expect(boxes.create('hetzner', withoutKey)).rejects.toMatchObject({ kind: 'invalid' });
    await boxes.create('hetzner', SPECS.hetzner);
    await provider.status('dev');
    await provider.stopBox('dev');
    await expect(provider.connectUrl('dev')).rejects.toMatchObject({ kind: 'not_running' });
  });

  it.each([
    [412, 'resource_unavailable', 'out_of_stock'],
    [403, 'resource_limit_exceeded', 'limit'],
    [403, 'forbidden', 'token_refused'],
    [423, 'locked', 'busy'],
    [500, 'server_error', 'failed'],
  ])('explains HTTP %i %s as %s', async (status, code, kind) => {
    const { boxes, clouds } = await signedIn('hetzner');
    clouds.intercept = ({ method, url }) => (method === 'POST' && url.pathname === '/v1/servers' ? { status, body: { error: { code, message: 'the reason' } } } : undefined);
    await expect(boxes.create('hetzner', SPECS.hetzner)).rejects.toMatchObject({ kind, message: expect.stringContaining('the reason') });
  });
});

it('says that the keychain failed, not that a token is stored or missing', async () => {
  const boxes = new ByoBoxes({ image: IMAGE, secrets: new Secrets({}), openKeychain: async () => Promise.reject(new Error('the keyring is locked')), send: new FakeClouds().fetch });
  const states = (await boxes.overview()).map(({ status }) => status);
  expect(states).toEqual(Array(2).fill({ state: 'keychain_error', message: 'cannot use the keychain: the keyring is locked' }));
});

it.each(['fly', 'hetzner'] as const)('does not destroy a box on %s while it is created', async (cloud) => {
  const { boxes, clouds } = await signedIn(cloud);
  let finish = () => {};
  const paused = new Promise<undefined>((resolve) => (finish = () => resolve(undefined)));
  clouds.intercept = ({ method, url }) => (method === 'POST' && /\/(machines|servers)$/.test(url.pathname) ? paused : undefined);
  const creating = boxes.create(cloud, SPECS[cloud]);
  await expect(boxes.destroy(cloud, 'dev')).rejects.toMatchObject({ kind: 'busy' });
  finish();
  await creating;
  await boxes.destroy(cloud, 'dev');
  expect(boxesOf(await boxes.overview(), cloud)).toEqual([]);
});

it('keeps every token out of answers, logs and readable files, from the first save to the end', async () => {
  const home = makeHome();
  /* Without a session bus the daemon uses its encrypted file, so the test never writes to the keyring of this computer. */
  const daemon = await spawnDaemon(home, { entry: 'test/cloud-daemon.mjs', env: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/dev/null', XDG_RUNTIME_DIR: home.path } });
  const { api, log } = daemon;
  const answers: unknown[] = [];
  const ask = async <T>(method: string, path: string, body?: unknown) => {
    const answer = await api.call<T>(method, path, body).catch((error: unknown) => String(error) as T);
    answers.push(answer);
    return answer;
  };
  for (const cloud of ['fly', 'hetzner'] as const) {
    await ask('PUT', `/v1/byo-boxes/${cloud}/token`, { value: TOKENS[cloud] });
    expect(await ask<{ box: ByoBox }>('POST', `/v1/byo-boxes/${cloud}/boxes`, SPECS[cloud])).toMatchObject({ box: { name: 'dev', state: 'starting' } });
    await ask('GET', '/v1/byo-boxes');
  }
  const { connection } = await api.call<{ connection: BoxConnection }>('POST', '/v1/byo-boxes/hetzner/boxes/dev/connect', {});
  const wrong = 'fm2_aWrongTokenThatFlyRepeats';
  expect(await ask('PUT', '/v1/byo-boxes/fly/token', { value: wrong })).toMatch(/^Error: 400: Fly.io refused the token: the token \[redacted:FLY_API_TOKEN\]/);
  expect(await ask('PUT', '/v1/byo-boxes/aws/token', { value: wrong })).toBe('Error: 404: Skydocked does not know this cloud');
  expect(await ask('DELETE', '/v1/byo-boxes/fly/boxes/dev')).toEqual({ removed: true });
  expect(await ask<{ cloud: CloudView }>('DELETE', '/v1/byo-boxes/fly/token')).toMatchObject({ cloud: { status: { state: 'no_token' } } });
  expect(await ask('POST', '/v1/byo-boxes/fly/boxes', SPECS.fly)).toMatch(/Skydocked has no API token for Fly.io/);
  await daemon.kill('SIGTERM');

  const secrets = [...FLY_TOKEN.split(','), HETZNER_TOKEN, TAILSCALE_KEY, wrong, connection.phone.token, 'rootPasswordFromHetzner'];
  const written = filesIn(home.path).map((path) => readFileSync(path, 'latin1'));
  for (const secret of secrets) {
    expect(JSON.stringify(answers)).not.toContain(secret);
    expect(log.join('\n')).not.toContain(secret);
    expect(written.some((text) => text.includes(secret))).toBe(false);
  }
});
