import { afterEach, describe, expect, it, vi } from 'vitest';
import { call, fakeGitHub, freshId, report, send, useOwnHour, withId } from './harness';

useOwnHour();
afterEach(() => {
  vi.restoreAllMocks();
});

const diagnostics = { version: '0.2.2-nightly.20261231.115', package: 'deb', platform: 'linux', system: 'Debian GNU/Linux 13 (trixie)', desktop: 'ubuntu:GNOME', session: 'x11', home: true, provider: 'claude-cli', daemon: 'running', config: 'readable', sandbox: 'works' };

describe('valid reports', () => {
  it.each<[string, object]>([
    ['a description only', {}],
    ['empty diagnostics', { diagnostics: {} }],
    ['full diagnostics', { diagnostics }],
    ['a description with surrounding space', { description: '  \n spaced \t\r\n' }],
    ['a description of 4000 characters', { description: 'a'.repeat(4000) }],
    ['a description with emoji and a joiner', { description: 'crash 👩‍💻 日本語 ñ' }],
    ['the longest log', { log: '"'.repeat(256 * 1024), steps: 'a'.repeat(4000), email: 'a@example.com' }],
    ['each platform', { diagnostics: { platform: 'darwin', daemon: 'stopped', config: 'missing', sandbox: 'fails', provider: 'built-in' } }],
  ])('files %s', async (_name, change) => {
    const github = fakeGitHub();
    const response = await send({ ...withId(freshId()), ...change });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ number: 100 });
    expect(github.issues).toHaveLength(1);
  });

  it('files an upper case id using its lower case form', async () => {
    const github = fakeGitHub();
    const id = freshId();
    const upper = id.toUpperCase();
    expect(upper).not.toBe(id);
    const response = await send(withId(upper));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ number: 100 });
    expect(github.issues).toHaveLength(1);
    expect(github.issues[0]?.body).toContain(id);
  });

  it('accepts a content type with a charset', async () => {
    fakeGitHub();
    expect((await send(withId(freshId()), { 'content-type': 'Application/JSON; charset=utf-8' })).status).toBe(201);
  });
});

describe('rejected reports', () => {
  const without = (field: string) => Object.fromEntries(Object.entries(report).filter(([name]) => name !== field));
  const check = (diagnostics: object) => ({ ...report, diagnostics });

  it.each<[string, unknown, string]>([
    ['no id', without('id'), 'invalid_id'],
    ['an id that is not a UUID', { ...report, id: 'alice@example.com' }, 'invalid_id'],
    ['a version 1 UUID', { ...report, id: '3f2b8c1e-7d4a-1f6b-9a51-0c2d4e6f8a10' }, 'invalid_id'],
    ['no description', without('description'), 'invalid_description'],
    ['a description that is not text', { ...report, description: 42 }, 'invalid_description'],
    ['an empty description', { ...report, description: '' }, 'invalid_description'],
    ['a description of space', { ...report, description: ' \n\t ' }, 'invalid_description'],
    ['a description of 4001 characters', { ...report, description: 'a'.repeat(4001) }, 'invalid_description'],
    ['a control character', { ...report, description: 'a\u0000b' }, 'invalid_description'],
    ['an escape sequence', { ...report, description: 'a\u001b[31mred' }, 'invalid_description'],
    ['a bidirectional override', { ...report, description: 'a\u202Eb' }, 'invalid_description'],
    ['an unknown field', { ...report, phone: '555' }, 'unknown_field'],
    ['a __proto__ field', JSON.stringify(report).replace('{', '{"__proto__":{"a":1},'), 'unknown_field'],
    ['diagnostics that is not an object', { ...report, diagnostics: [] }, 'invalid_diagnostics'],
    ['an unknown diagnostics field', check({ hostname: 'alice-laptop' }), 'unknown_field'],
    ['a version with a v', check({ version: 'v1.2.3' }), 'invalid_diagnostics'],
    ['a version with a label', check({ version: '1.2.3-alice' }), 'invalid_diagnostics'],
    ['a version with two parts', check({ version: '24.22' }), 'invalid_diagnostics'],
    ['an unknown package', check({ package: 'snap' }), 'invalid_diagnostics'],
    ['an unknown platform', check({ platform: 'alice-laptop' }), 'invalid_diagnostics'],
    ['a system name with markup', check({ system: '[x](https://evil.example)' }), 'invalid_diagnostics'],
    ['a desktop name with a line break', check({ desktop: 'GNOME\n/close' }), 'invalid_diagnostics'],
    ['a provider that is not a kind', check({ provider: 'https://my-server' }), 'invalid_diagnostics'],
    ['an unknown daemon state', check({ daemon: 'crashed' }), 'invalid_diagnostics'],
    ['an unknown config state', check({ config: 'secret' }), 'invalid_diagnostics'],
    ['a sandbox state that is a flag', check({ sandbox: true }), 'invalid_diagnostics'],
    ['an email without a domain', { ...report, email: 'alice' }, 'invalid_email'],
    ['an email with a line break', { ...report, email: 'a@b.co\nx' }, 'invalid_email'],
    ['empty steps', { ...report, steps: ' ' }, 'invalid_steps'],
    ['a log that is too long', { ...report, log: 'a'.repeat(256 * 1024 + 1) }, 'invalid_log'],
    ['an array', [report], 'invalid_report'],
    ['null', null, 'invalid_report'],
  ])('answers 400 for %s', async (_name, body, error) => {
    const github = fakeGitHub();
    const response = await send(body);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error });
    expect(github.sent).toEqual([]);
  });

  it.each<[string, () => Promise<Response>, string]>([
    ['text that is not JSON', () => send('{"id":'), 'invalid_json'],
    ['a body over 600 KiB', () => send(JSON.stringify({ ...withId(freshId()), description: 'a'.repeat(620_000) })), 'report_too_large'],
    ['a body over 600 KiB without a length', () => call('/v1/reports', { method: 'POST', headers: { 'content-type': 'application/json' }, body: new Blob(['a'.repeat(620_000)]).stream(), duplex: 'half' } as never), 'report_too_large'],
    ['another content type', () => send(JSON.stringify(report), { 'content-type': 'text/plain' }), 'unsupported_media_type'],
    ['no content type', () => call('/v1/reports', { method: 'POST', body: JSON.stringify(report) }), 'unsupported_media_type'],
  ])('answers 400 for %s', async (_name, run, error) => {
    const github = fakeGitHub();
    const response = await run();
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error });
    expect(github.sent).toEqual([]);
  });

  it('never quotes the report in an error', async () => {
    const response = await send({ ...report, description: 'a'.repeat(4001), extra: 'alice@example.com' });
    expect(await response.text()).not.toMatch(/alice|aaaa/);
  });
});

describe('suspected secrets', () => {
  const secrets: Record<string, string> = {
    'a GitHub token': 'it fails with ghp_0123456789abcdefghijklmnopqrstuvwxyz',
    'a fine-grained GitHub token': 'github_pat_11ABCDEFG0abcdefghijkl_abcdefghijklmnopqrstuvwxyz0123456789',
    'an AWS key': 'key AKIAIOSFODNN7EXAMPLE leaked',
    'an API key': 'OPENAI is sk-proj-abcdefghijklmnopqrstuvwx',
    'a Slack token': 'xoxb-123456789012-abcdefghijkl',
    'a Google key': 'AIzaSyA-abcdefghijklmnopqrstuvwxyz012345',
    'a web token': 'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk',
    'a private key': '-----BEGIN OPENSSH PRIVATE KEY-----\nabc',
    'a bearer header': 'Authorization: Bearer abcdefghijklmnop1234',
    'a basic header': 'sent Basic dXNlcjpwYXNzd29yZDEyMzQ=',
    'a URL with a password': 'cloning https://alice:hunter2hunter2@example.com/repo.git',
    'a password setting': 'password = correct-horse-battery',
    'a quoted JSON secret': '{"api_key": "abcd1234efgh"}',
    'an environment line': 'export GITHUB_TOKEN=abcdefgh12345678',
    'a random key': 'the key is Zm9vYmFyQmF6MTIzNDU2Nzg5MGFiY2RlZg here',
    'a key in quotes': 'value "aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dE3fG5" end',
  };

  it.each(Object.entries(secrets))('answers 422 for %s', async (_name, description) => {
    const github = fakeGitHub();
    const response = await send({ ...withId(freshId()), description });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: 'suspected_secret' });
    expect((await send({ ...withId(freshId()), steps: description })).status).toBe(422);
    expect(github.sent).toEqual([]);
  });

  it.each([
    'The token count is shown as token: none',
    'My password manager crashes on start',
    'commit 4f3c2b1a0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b broke it',
    'see /usr/lib/x86_64-linux-gnu/libstdc++.so.6 and /home/alice/Projects/Skydocked/src/Daemon3/Config.ts',
    'src/components/SettingsPanel/ProviderList2/index.tsx fails',
    'request 3f2b8c1e-7d4a-4f6b-9a51-0c2d4e6f8a10 timed out',
    'SkydockedDaemonConnectionRetryHandlerFactory is not a constructor',
    'max_tokens: 4096 and token_count=12',
  ])('accepts ordinary text: %s', async (description) => {
    fakeGitHub();
    expect((await send({ ...withId(freshId()), description })).status).toBe(201);
  });
});
