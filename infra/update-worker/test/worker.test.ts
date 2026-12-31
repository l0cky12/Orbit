import { env, exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';

const signature = (name: string) => btoa(`untrusted comment: signature from tauri secret key\n${name}`);

const release = {
  killed: false,
  rollout: 100,
  version: '1.2.0',
  notes: 'Faster start.',
  pub_date: '2026-12-20T10:00:00Z',
  platforms: {
    'linux-x86_64-deb': { url: 'https://downloads.example.com/skydocked.deb', signature: signature('deb') },
    'linux-x86_64-appimage': { url: 'https://downloads.example.com/skydocked.AppImage', signature: signature('appimage') },
    'linux-aarch64': { url: 'https://downloads.example.com/skydocked-arm.AppImage', signature: signature('arm') },
  },
};

const put = (channel: string, body: unknown) =>
  env.R2_BUCKET.put(`channels/${channel}.json`, typeof body === 'string' ? body : JSON.stringify(body));
const get = (path: string, init?: RequestInit) => exports.default.fetch(`https://updates.example.com${path}`, init);
const check = (version = '1.0.0', query = '', headers = {}) => get(`/stable/linux/x86_64/${version}?bundle_type=deb${query}`, { headers });
const decision = (response: Response) => [response.status, response.headers.get('X-Orbit-Decision')];

const OFFER = [200, 'offer'];
const none = (reason: string) => [204, reason];

beforeEach(async () => {
  await env.R2_BUCKET.delete(['channels/stable.json', 'channels/beta.json']);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('update endpoint', () => {
  it('returns the Tauri dynamic update JSON', async () => {
    await put('stable', release);
    const response = await check();
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain('application/json');
    expect(await response.json()).toEqual({
      version: '1.2.0',
      notes: 'Faster start.',
      pub_date: '2026-12-20T10:00:00Z',
      url: 'https://downloads.example.com/skydocked.deb',
      signature: signature('deb'),
    });
  });

  it('answers 204 with an empty body when there is no update', async () => {
    await put('stable', release);
    const response = await check('1.2.0');
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
  });

  it('uses only the generic build when bundle_type is omitted', async () => {
    const stray = { 'linux-aarch64-undefined': release.platforms['linux-x86_64-deb'] };
    const path = '/stable/linux/aarch64/1.0.0';
    await put('stable', { ...release, platforms: { ...release.platforms, ...stray } });
    expect(await (await get(path)).json()).toMatchObject(release.platforms['linux-aarch64']);
    await put('stable', { ...release, platforms: stray });
    expect(decision(await get(path))).toEqual(none('no-build'));
  });

  it('answers 204 before the first release', async () => {
    expect(decision(await check())).toEqual(none('unpublished'));
  });

  it('accepts a manifest without notes', async () => {
    const { notes: _, ...withoutNotes } = release;
    await put('stable', withoutNotes);
    expect(await (await check()).json()).toMatchObject({ version: '1.2.0', notes: '' });
  });

  it.each([
    ['linux/x86_64/1.0.0?bundle_type=deb', 'skydocked.deb'],
    ['linux/x86_64/1.0.0?bundle_type=appimage', 'skydocked.AppImage'],
    ['linux/aarch64/1.0.0?bundle_type=appimage', 'skydocked-arm.AppImage'],
    ['linux/aarch64/1.0.0', 'skydocked-arm.AppImage'],
  ])('serves the build for %s', async (path, file) => {
    await put('stable', release);
    expect(await (await get(`/stable/${path}`)).json()).toMatchObject({ url: `https://downloads.example.com/${file}` });
  });

  it.each(['linux/x86_64/1.0.0', 'linux/x86_64/1.0.0?bundle_type=unknown', 'windows/x86_64/1.0.0', 'linux/riscv64/1.0.0'])(
    'offers nothing when the release has no build for %s',
    async (path) => {
      await put('stable', release);
      expect(decision(await get(`/stable/${path}`))).toEqual(none('no-build'));
    },
  );
});

describe('version comparison', () => {
  it.each([
    ['1.2.0', '1.1.9', OFFER],
    ['1.10.0', '1.9.0', OFFER],
    ['1.2.0', '1.2.0', none('current')],
    ['1.2.0', '2.0.0', none('current')],
    ['1.2.0', '1.2.0-beta.3', OFFER],
    ['1.2.0-beta.3', '1.2.0', none('current')],
    ['1.2.0-beta.10', '1.2.0-beta.9', OFFER],
    ['v1.2.0', '1.1.0', OFFER],
    ['1.2.0', '1.1.0%2Bbuild.5', OFFER],
    ['1.2.0', '1.2.0%2Bbuild.5', none('current')],
  ])('compares release %s with installed %s', async (version, installed, expected) => {
    await put('stable', { ...release, version });
    expect(decision(await check(installed))).toEqual(expected);
  });
});

describe('channels', () => {
  it('keeps the channels separate', async () => {
    await put('stable', release);
    await put('beta', { ...release, version: '1.3.0-beta.1' });
    expect(await (await get('/stable/linux/aarch64/1.0.0')).json()).toMatchObject({ version: '1.2.0' });
    expect(await (await get('/beta/linux/aarch64/1.0.0')).json()).toMatchObject({ version: '1.3.0-beta.1' });
  });

  it.each(['stable', 'Stable', 'STABLE'])('accepts the channel name %s', async (channel) => {
    await put('stable', release);
    expect(decision(await get(`/${channel}/linux/aarch64/1.0.0`))).toEqual(OFFER);
  });
});

describe('staged rollout', () => {
  const includedAt = async (rollout: number) => {
    await put('stable', { ...release, rollout });
    const responses = await Promise.all(Array.from({ length: 100 }, (_, bucket) => check('1.0.0', '', { 'X-Orbit-Bucket': String(bucket) })));
    return responses.flatMap((response, bucket) => (response.status === 200 ? [bucket] : []));
  };

  it.each([0, 1, 10, 50, 100])('offers a %i%% rollout to exactly the buckets below it', async (rollout) => {
    expect(await includedAt(rollout)).toEqual(Array.from({ length: rollout }, (_, bucket) => bucket));
  });

  // Expected buckets come from `printf %s <id> | sha256sum`, first 8 hex digits modulo 100.
  it.each([
    ['install-a', 58],
    ['install-b', 2],
    ['3f2b8c1e-7d4a-4f6b-9a51-0c2d4e6f8a10', 47],
  ])('always puts install %s in bucket %i', async (id, bucket) => {
    for (const version of ['1.2.0', '1.3.0']) {
      await put('stable', { ...release, version, rollout: bucket });
      expect(decision(await check('1.0.0', '', { 'X-Orbit-Install-Id': id }))).toEqual(none('held'));
      await put('stable', { ...release, version, rollout: bucket + 1 });
      expect(decision(await check('1.0.0', '', { 'X-Orbit-Install-Id': id }))).toEqual(OFFER);
      expect(decision(await check('1.0.0', `&install_id=${id}`))).toEqual(OFFER);
    }
  });

  it('prefers a bucket to an install id, and a header to a query parameter', async () => {
    await put('stable', { ...release, rollout: 10 });
    expect(decision(await check('1.0.0', '&bucket=5', { 'X-Orbit-Install-Id': 'install-a' }))).toEqual(OFFER);
    expect(decision(await check('1.0.0', '&bucket=5', { 'X-Orbit-Bucket': '50' }))).toEqual(none('held'));
  });

  it('holds back a client without an identity until the rollout reaches 100%', async () => {
    await put('stable', { ...release, rollout: 99 });
    expect(decision(await check())).toEqual(none('held'));
    await put('stable', release);
    expect(decision(await check())).toEqual(OFFER);
  });
});

describe('kill switch', () => {
  it('stops the release on the next request', async () => {
    await put('stable', release);
    expect(decision(await check())).toEqual(OFFER);
    await put('stable', { ...release, killed: true });
    expect(decision(await check())).toEqual(none('killed'));
  });

  it('needs only the killed field', async () => {
    await put('stable', '{"killed": true}');
    expect(decision(await check())).toEqual(none('killed'));
  });

  it('leaves the other channel alone', async () => {
    await put('stable', { killed: true });
    await put('beta', release);
    expect(decision(await get('/beta/linux/aarch64/1.0.0'))).toEqual(OFFER);
  });
});

describe('cache headers', () => {
  it('never lets a cache keep an offer', async () => {
    await put('stable', release);
    expect((await check()).headers.get('Cache-Control')).toBe('no-store');
  });

  it.each([
    [0, 300],
    [0.5, 450],
    [0.999999, 600],
  ])('spreads the lifetime of a 204 over 300 to 600 seconds (random %d)', async (random, maxAge) => {
    vi.spyOn(Math, 'random').mockReturnValue(random);
    await put('stable', release);
    expect((await check('1.2.0')).headers.get('Cache-Control')).toBe(`public, max-age=${maxAge}`);
  });

  it('keeps an answer that depends on the bucket out of shared caches', async () => {
    await put('stable', { ...release, rollout: 1 });
    expect((await check()).headers.get('Cache-Control')).toMatch(/^private, max-age=\d+$/);
  });
});

describe('malformed requests', () => {
  it.each(['/', '/stable', '/stable/linux/x86_64', '/stable/linux/x86_64/', '/stable/linux/x86_64/1.0.0/extra', '/nightly/linux/x86_64/1.0.0', '/healthz'])(
    'answers 404 for %s',
    async (path) => {
      expect((await get(path)).status).toBe(404);
    },
  );

  it.each([
    ['/stable/linux/x86_64/latest', 'invalid_currentVersion'],
    ['/stable/linux/x86_64/1.0', 'invalid_currentVersion'],
    ['/stable/linux/x86_64/%zz', 'invalid_currentVersion'],
    ['/stable/linux/x86_64/%201.0.0', 'invalid_currentVersion'],
    ['/stable/li%20nux/x86_64/1.0.0', 'invalid_target'],
    ['/stable/linux//1.0.0', 'invalid_arch'],
    ['/stable/linux/x86_64/1.0.0?bundle_type=', 'invalid_bundleType'],
    ['/stable/linux/x86_64/1.0.0?bucket=100', 'invalid_bucket'],
    ['/stable/linux/x86_64/1.0.0?bucket=-1', 'invalid_bucket'],
    ['/stable/linux/x86_64/1.0.0?bucket=5.5', 'invalid_bucket'],
    ['/stable/linux/x86_64/1.0.0?install_id=', 'invalid_installId'],
    [`/stable/linux/x86_64/1.0.0?install_id=${'a'.repeat(129)}`, 'invalid_installId'],
  ])('answers 400 for %s', async (path, error) => {
    await put('stable', release);
    const response = await get(path);
    expect(response.status).toBe(400);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ error });
  });

  it('answers 405 for a method other than GET', async () => {
    const response = await get('/stable/linux/x86_64/1.0.0', { method: 'POST' });
    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('GET');
  });
});

describe('broken manifests', () => {
  const { rollout: _, ...withoutRollout } = release;
  const { killed: __, ...withoutKilled } = release;
  const build = (change: object) => ({ ...release, platforms: { 'linux-x86_64-deb': { ...release.platforms['linux-x86_64-deb'], ...change } } });

  it.each<[string, unknown]>([
    ['is not JSON', '{'],
    ['has no rollout', withoutRollout],
    ['has no killed field', withoutKilled],
    ['has killed as a string', { ...release, killed: 'true' }],
    ['has a rollout above 100', { ...release, rollout: 101 }],
    ['has a fractional rollout', { ...release, rollout: 0.5 }],
    ['has a version that is not semantic', { ...release, version: '1.2' }],
    ['has whitespace in the version', { ...release, version: '1.2.0 ' }],
    ['has a date without a time', { ...release, pub_date: '2026-12-20' }],
    ['has a date without seconds', { ...release, pub_date: '2026-12-20T10:00Z' }],
    ['has an impossible date', { ...release, pub_date: '2026-02-30T10:00:00Z' }],
    ['has an unsigned package', build({ signature: '' })],
    ['has a signature that is not a .sig file', build({ signature: btoa('hello') })],
    ['has a signature that is not base64', build({ signature: '%%%' })],
    ['has a package without https', build({ url: 'http://downloads.example.com/skydocked.deb' })],
  ])('offers nothing and answers 503 when the manifest %s', async (_name, manifest) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await put('stable', manifest);
    const response = await check();
    expect(response.status).toBe(503);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ error: 'manifest_unavailable' });
  });

  it('answers 503 when R2 fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const bucket = { get: () => Promise.reject(new Error('R2 is down')) } as unknown as R2Bucket;
    const request = new Request<unknown, IncomingRequestCfProperties>('https://updates.example.com/stable/linux/x86_64/1.0.0');
    expect((await worker.fetch(request, { R2_BUCKET: bucket })).status).toBe(503);
  });
});

describe('health', () => {
  it('reports the state of each channel', async () => {
    await put('stable', release);
    const live = await get('/health');
    expect(live.status).toBe(200);
    expect(live.headers.get('Cache-Control')).toBe('no-store');
    expect(await live.json()).toEqual({ status: 'ok', channels: { stable: 'live', beta: 'unpublished' } });

    await put('stable', { killed: true });
    expect(await (await get('/health')).json()).toEqual({ status: 'ok', channels: { stable: 'killed', beta: 'unpublished' } });
  });

  it('answers 503 when a manifest is broken', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await put('stable', release);
    await put('beta', '{}');
    const response = await get('/health');
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: 'degraded', channels: { stable: 'live', beta: 'broken' } });
  });
});
