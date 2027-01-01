import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { call, crash, freshIp, health, INSTALL_ID, OTHER_INSTALL_ID, send } from './harness';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T12:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('valid reports', () => {
  it('stores a health report', async () => {
    const { response, points } = await send(health);
    expect(response.status).toBe(202);
    expect(await response.text()).toBe('');
    expect(points).toEqual([{ indexes: ['76'], blobs: ['health', '1.2.0', 'linux', 'x86_64', '', ''], doubles: [3600] }]);
  });

  it('stores a crash report with its stack signature', async () => {
    const { response, points } = await send(crash);
    expect(response.status).toBe(202);
    const stack = 'readConfig (config.ts:42)\nskydocked::agent::{{closure}} (agent.rs:7)\nmain';
    expect(points).toEqual([{ indexes: ['76'], blobs: ['crash', '1.2.0', 'linux', 'x86_64', 'TypeError', stack], doubles: [3600] }]);
  });

  it.each([
    { app_version: '1.2.0-beta.3' },
    { os: 'macos', arch: 'aarch64' },
    { os: 'windows' },
    { uptime_seconds: 0 },
  ])('accepts %j', async (change) => {
    expect((await send({ ...health, ...change })).response.status).toBe(202);
  });

  it('accepts a crash without a stack, and a content type with a charset', async () => {
    expect((await send({ ...crash, stack: [] }, { 'content-type': 'Application/JSON; charset=utf-8' })).response.status).toBe(202);
  });
});

describe('rejected reports', () => {
  const without = (report: object, field: string) => Object.fromEntries(Object.entries(report).filter(([name]) => name !== field));
  const frame = (change: object) => ({ ...crash, stack: [{ ...crash.stack[0], ...change }] });

  it.each<[string, unknown, string]>([
    ['no consent', without(health, 'opted_in'), 'invalid_opted_in'],
    ['consent set to false', { ...health, opted_in: false }, 'invalid_opted_in'],
    ['consent as a string', { ...health, opted_in: 'true' }, 'invalid_opted_in'],
    ['an unknown event', { ...health, event: 'click' }, 'invalid_event'],
    ['no event', without(health, 'event'), 'invalid_event'],
    ['an unknown field', { ...health, hostname: 'alice-laptop' }, 'unknown_field'],
    ['a __proto__ field', JSON.stringify(health).replace('{', '{"__proto__":{"a":1},'), 'unknown_field'],
    ['a crash field in a health report', { ...health, error_class: 'TypeError' }, 'unknown_field'],
    ['no install id', without(health, 'install_id'), 'invalid_install_id'],
    ['an install id that is not random', { ...health, install_id: 'alice@example.com' }, 'invalid_install_id'],
    ['a version with free text', { ...health, app_version: '1.2.0-alices.laptop' }, 'invalid_app_version'],
    ['a version with build text', { ...health, app_version: '1.2.0+alice' }, 'invalid_app_version'],
    ['an unknown system', { ...health, os: 'Linux 6.12 alice-laptop' }, 'invalid_os'],
    ['an unknown architecture', { ...health, arch: 'mips' }, 'invalid_arch'],
    ['uptime as a string', { ...health, uptime_seconds: '3600' }, 'invalid_uptime_seconds'],
    ['a negative uptime', { ...health, uptime_seconds: -1 }, 'invalid_uptime_seconds'],
    ['a fractional uptime', { ...health, uptime_seconds: 1.5 }, 'invalid_uptime_seconds'],
    ['a crash without an error class', without(crash, 'error_class'), 'invalid_error_class'],
    ['a stack that is one string', { ...crash, stack: 'at main' }, 'invalid_stack'],
    ['too many frames', { ...crash, stack: Array(17).fill({ function: 'main' }) }, 'invalid_stack'],
    ['a line of zero', frame({ line: 0 }), 'invalid_stack'],
    ['a long function name', frame({ function: 'a'.repeat(257) }), 'invalid_stack'],
    ['an unknown field in a frame', frame({ locals: { password: 'hunter2' } }), 'unknown_field'],
    ['an array', [health], 'invalid_report'],
    ['null', 'null', 'invalid_report'],
    ['broken JSON', '{', 'invalid_json'],
    ['an empty body', '', 'invalid_json'],
  ])('refuses %s', async (_, body, error) => {
    const { response, points } = await send(body);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error });
    expect(points).toEqual([]);
  });

  it.each(['text/plain', 'application/x-www-form-urlencoded', 'application/jsonp', ''])('refuses the content type "%s"', async (type) => {
    const { response, points } = await send(health, { 'content-type': type });
    expect(response.status).toBe(415);
    expect(points).toEqual([]);
  });

  it('refuses a body over 16 KiB and accepts one of exactly 16 KiB', async () => {
    const padded = (size: number) => JSON.stringify(health).padEnd(size);
    expect((await send(padded(16_384))).response.status).toBe(202);
    const { response, points } = await send(padded(16_385));
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: 'report_too_large' });
    expect(points).toEqual([]);
  });
});

describe('personal data', () => {
  const R = '[redacted]';
  const stored = async (change: object) => (await send({ ...crash, ...change })).points[0]?.blobs?.slice(4);

  it.each([
    ['an email', 'alice@example.com'],
    ['a message', 'Cannot open /home/alice/notes.txt'],
    ['one word and a message', 'Error: alice'],
    ['an IPv4 address', '192.168.1.20'],
    ['an IPv4 address with underscores', 'ip_192_168_1_20'],
    ['an IPv6 address', '2001:db8::1'],
    ['an IPv6 address that looks like a Rust path', 'fe80::cafe'],
    ['a hostname', 'alice-laptop.local'],
    ['a hostname that looks like a method', 'db.corp.example.com'],
    ['a URL', 'https://example.com/a'],
    ['a Unix path', '/home/alice/skydocked'],
    ['a Windows path', 'C:\\Users\\Alice\\skydocked'],
    ['a GitHub token', `ghp_${'aB3dE6gH9j'.repeat(4)}`],
    ['a token without digits', `sk_live_${'abcdefgh'.repeat(3)}`],
    ['an API key', `sk-ant-${'aB3dE6gH9j'.repeat(4)}`],
    ['a JSON Web Token', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhbGljZSJ9.c2lnbmF0dXJl'],
    ['part of a JSON Web Token', 'eyJhbGciOiJIUzI'],
    ['a hexadecimal key', 'a3f09b7c41d2e85f'],
    ['a token inside a Rust path', `skydocked::ghp_${'aB3dE6gH9j'.repeat(4)}`],
    ['a phone number', '_15551234567'],
    ['a line break', 'main\nalice@example.com'],
    ['a name in another script', 'Алиса'],
  ])('redacts %s', async (_, value) => {
    expect(await stored({ error_class: value, stack: [{ function: value, file: value, line: 3 }] })).toEqual([R, `${R} (${R}:3)`]);
  });

  it.each(['TypeError', 'ERR_INVALID_ARG_TYPE', 'std::io::Error', '$effect', '_start', 'sha256', 'cpuid_x86_64'])('keeps the name %s', async (name) => {
    expect(await stored({ error_class: name, stack: [{ function: name }] })).toEqual([name, name]);
  });

  it.each([
    ['/home/alice/skydocked/src/config.ts', 'config.ts'],
    ['C:\\Users\\Alice\\skydocked\\agent.rs', 'agent.rs'],
    ['tauri://localhost/assets/index-Bx3Kf9.js', 'index-Bx3Kf9.js'],
    ['file:///Users/alice/skydocked/start-over.tsx', 'start-over.tsx'],
    ['/home/alice', R],
    ['/home/alice/notes.txt', R],
    ['/srv/john.smith.js', R],
    ['https://example.com/app.js?token=placeholder', R],
    ['app.js#alice@example.com', R],
    ['a3f09b7c41d2e85f.js', R],
  ])('stores the file %s as %s', async (file, name) => {
    expect(await stored({ stack: [{ function: 'main', file, line: 3 }] })).toEqual(['TypeError', `main (${name}:3)`]);
  });

  it('stores nothing about the request itself', async () => {
    const { points } = await send(health, {
      'cf-connecting-ip': '203.0.113.7',
      'user-agent': 'Skydocked on alice-laptop',
      'cf-ipcountry': 'CA',
      referer: 'https://alice.example.com/',
    });
    expect(points).toEqual([{ indexes: ['76'], blobs: ['health', '1.2.0', 'linux', 'x86_64', '', ''], doubles: [3600] }]);
  });

  it('logs nothing for an accepted or a refused report', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
    await send(crash);
    await send({ ...crash, email: 'alice@example.com' });
    await send('{"broken');
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });

  it('logs only the error name when storage fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const REPORTS = {
      writeDataPoint: (point: unknown) => {
        throw new TypeError(`cannot store ${JSON.stringify(point)} for ${INSTALL_ID}`);
      },
    };
    const { response } = await send(crash, {}, { REPORTS });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'internal_error' });
    expect(log.mock.calls).toEqual([[{ event: 'unexpected_error', name: 'TypeError' }]]);
  });
});

describe('install buckets', () => {
  const bucket = async (install_id: string, overrides = {}) => (await send({ ...health, install_id }, {}, overrides)).points[0]?.indexes;

  // Expected buckets come from `printf %s <month>:<id> | openssl dgst -sha256 -hmac <salt>`, first 8 hex digits modulo 1024.
  it.each([
    ['2026-12-01T00:00:00Z', INSTALL_ID, '76'],
    ['2026-12-31T23:59:59Z', INSTALL_ID, '76'],
    ['2027-01-01T00:00:00Z', INSTALL_ID, '503'],
    ['2026-12-23T12:00:00Z', OTHER_INSTALL_ID, '960'],
    ['2027-01-01T00:00:00Z', OTHER_INSTALL_ID, '42'],
  ])('at %s puts install %s in bucket %s', async (now, id, expected) => {
    vi.setSystemTime(new Date(now));
    expect(await bucket(id)).toEqual([expected]);
    expect(await bucket(id.toUpperCase())).toEqual([expected]);
  });

  it('gives another bucket with another salt', async () => {
    expect(await bucket(INSTALL_ID, { INSTALL_ID_SALT: 'another-placeholder-salt-0123456789' })).not.toEqual(['76']);
  });

  it('never stores the install id', async () => {
    expect(JSON.stringify((await send(crash)).points)).not.toContain(INSTALL_ID.slice(0, 8));
  });

  it.each(['', 'short'])('stores nothing with the salt "%s"', async (INSTALL_ID_SALT) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { response, points } = await send(health, {}, { INSTALL_ID_SALT });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'worker_misconfigured' });
    expect(points).toEqual([]);
    expect(log).toHaveBeenCalledOnce();
  });
});

describe('rate limit', () => {
  const statuses = async (count: number, ip: (index: number) => string) => {
    const seen: number[] = [];
    for (let index = 0; index < count; index++) seen.push((await send(health, { 'cf-connecting-ip': ip(index) })).response.status);
    return seen;
  };

  it('stops one address after 30 reports and leaves the others alone', async () => {
    const ip = freshIp();
    expect(await statuses(31, () => ip)).toEqual([...Array<number>(30).fill(202), 429]);
    expect(await statuses(1, freshIp)).toEqual([202]);

    const { response, points } = await send(health, { 'cf-connecting-ip': ip });
    expect(response.headers.get('retry-after')).toBe('60');
    expect(await response.json()).toEqual({ error: 'rate_limited' });
    expect(points).toEqual([]);
    expect((await call('/health', { headers: { 'cf-connecting-ip': ip } })).response.status).toBe(200);
  });

  it('counts refused reports too', async () => {
    const ip = freshIp();
    for (let index = 0; index < 30; index++) await send('{', { 'cf-connecting-ip': ip });
    expect(await statuses(1, () => ip)).toEqual([429]);
  });

  it('counts one IPv6 /64 as one client', async () => {
    const seen = await statuses(31, (index) => (index % 2 ? `2001:db8::${index + 1}` : `2001:db8:0:0:${index + 1}::1`));
    expect(seen.at(-1)).toBe(429);
    expect(await statuses(1, () => '2001:db8:0:1::1')).toEqual([202]);
  });
});
