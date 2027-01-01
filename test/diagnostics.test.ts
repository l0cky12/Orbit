import { execFile } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, it } from 'vitest';
import { readLogLines } from '../src/cli-logs.js';
import { collectDiagnostics, redactSecrets } from '../src/diagnostics.js';
import { makeHome, root, startInProcess, type Home } from './helpers.js';

const FILLER = 'PLACEHOLDER0PLACEHOLDER0';
const USER_HOME = '/home/example-user';
const clean = (text: string) => redactSecrets(text, { env: {}, userHome: USER_HOME });

const logLine = (fields: Record<string, unknown>) => `${JSON.stringify({ time: '2026-01-02T03:04:05.000Z', level: 'error', ...fields })}\n`;
const writeLog = (home: Home, ...lines: string[]) => writeFileSync(join(home.path, 'agentd.log'), lines.join(''));

/* Skydocked brings the sandbox of Windows itself, so nothing on PATH changes it. */
const WINDOWS_SANDBOX = process.platform === 'win32' && { available: true, version: null };

function fakeBwrap(home: Home, works: boolean): string {
  const folder = join(home.path, 'bin');
  mkdirSync(folder);
  writeFileSync(join(folder, 'bwrap'), `#!/bin/sh\n${works ? 'echo bubblewrap 1.2.3' : 'exit 1'}\n`, { mode: 0o755 });
  return folder;
}

const snapshot = (folder: string) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .map((entry) => join(entry.parentPath, entry.name) + (entry.isFile() ? readFileSync(join(entry.parentPath, entry.name), 'latin1') : ''))
    .sort();

describe('redactSecrets', () => {
  it.for([
    ['an Anthropic key', `sk-ant-api03-${FILLER}`],
    ['an OpenAI key', `sk-proj-${FILLER}`],
    ['a classic GitHub token', `ghp_${FILLER}`],
    ['a fine-grained GitHub token', `github_pat_${FILLER}`],
    ['a Slack token', `xoxb-${FILLER}`],
    ['a Google key', `AIza${FILLER}`],
    ['a JWT', `eyJ${FILLER}.eyJ${FILLER}.${FILLER}`],
    ['an xAI key', `xai-${FILLER}`],
    ['a daemon token of unknown value', '0123456789abcdef'.repeat(4)],
    ['a private key', `-----BEGIN PRIVATE KEY-----\n${FILLER}\n-----END PRIVATE KEY-----`],
    ['a private key that was cut', `-----BEGIN PRIVATE KEY-----\n${FILLER}`],
  ])('hides %s wherever it stands', ([, secret], { expect }) => {
    expect(clean(`before ${secret}`)).toBe('before [redacted]');
    expect(clean(JSON.stringify({ note: `line\n${secret}` }))).not.toContain(FILLER);
    expect(clean(`https://example.com/%3D${secret}`)).not.toContain(secret);
  });

  it.for([
    ['Authorization: Bearer hunter2 hunter2', 'Authorization: [redacted]'],
    ['Authorization: Basic hunter2', 'Authorization: [redacted]'],
    ['Authorization: "Basic hunter2"', 'Authorization: "[redacted]"'],
    ['password: "hunter2" # note', 'password: "[redacted]" # note'],
    [`curl -H 'Authorization: Bearer hunter2' http://localhost`, `curl -H 'Authorization: [redacted]' http://localhost`],
    ['sent Bearer hunter2, got 401', 'sent Bearer [redacted], got 401'],
    ['Cookie: a=hunter2; b=hunter2', 'Cookie: [redacted]'],
    ['{"apiKey":"hunter2","port":7717}', '{"apiKey":"[redacted]","port":7717}'],
    ['{"password":"a\\"hunter2","port":7717}', '{"password":"[redacted]","port":7717}'],
    ['{\\"clientSecret\\":\\"a hunter2\\",\\"port\\":7717}', '{\\"clientSecret\\":\\"[redacted]\\",\\"port\\":7717}'],
    ['{"port":7717,"credentials":{"user":["hunter2"]}}', '{"port":7717,"credentials":[redacted]'],
    ['EXAMPLE_API_KEY=hunter2 npm test', 'EXAMPLE_API_KEY=[redacted]'],
    ['export DB_PASSWORD=correct horse hunter2', 'export DB_PASSWORD=[redacted]'],
    ['run with AUTH_TOKEN=hunter2 now', 'run with AUTH_TOKEN=[redacted] now'],
    ['run tool --api-key hunter2 --verbose', 'run tool --api-key [redacted] --verbose'],
    ['postgres://admin:hunter2@db.example/app', 'postgres://[redacted]@db.example/app'],
    ['GET /v1/events?after=5&access_token=hunter2&limit=3', 'GET /v1/events?after=5&access_token=[redacted]&limit=3'],
    ['GET /callback?code=hunter2&page=2', 'GET /callback?code=[redacted]&page=2'],
  ])('hides the credential in %s', ([text, expected], { expect }) => {
    const once = clean(text!);
    expect(once).toBe(expected);
    expect(once).not.toContain('hunter2');
    expect(clean(once)).toBe(once);
  });

  it.for([
    'daemon started on http://127.0.0.1:7717/v1/health',
    'cannot read /srv/agentd/secrets.json: it is not valid JSON',
    'agentd: ✖ Unrecognized key: "modle"',
    '{"outputTokens":512,"model":"claude-opus-5-6"}',
    'bwrap: setting up uid map: Permission denied',
    'the task-manager-service and disk-encryption-tool failed for user@example.com',
    'session 123e4567-e89b-42d3-a456-426614174000 stopped',
  ])('keeps %s', (text, { expect }) => {
    expect(clean(text)).toBe(text);
  });

  it('hides the value of a secret environment variable in any encoding, and names the variable', ({ expect }) => {
    const value = 'plain words/123';
    const options = { env: { EXAMPLE_TOKEN: value, EDITOR: 'some-editor', SHORT_KEY: 'abc' }, userHome: USER_HOME };
    expect(redactSecrets(`got ${value} from some-editor abc`, options)).toBe('got [redacted:EXAMPLE_TOKEN] from some-editor abc');
    for (const encoded of [encodeURIComponent(value), Buffer.from(value).toString('base64'), Buffer.from(value).toString('hex')]) {
      expect(redactSecrets(`got ${encoded}`, options)).not.toContain(encoded.slice(0, 10));
    }
  });

  it('shortens the home folder of the user and leaves its neighbours', ({ expect }) => {
    expect(clean(`${USER_HOME}/.agentd and ${USER_HOME}. Not ${USER_HOME}2`)).toBe(`~/.agentd and ~. Not ${USER_HOME}2`);
    expect(redactSecrets('/usr/bin', { env: {}, userHome: '/' })).toBe('/usr/bin');
  });

  it('shortens a home folder that is a link, by both of its paths', ({ expect }) => {
    const home = makeHome();
    const link = join(home.path, 'link');
    mkdirSync(join(home.path, 'real'));
    symlinkSync(join(home.path, 'real'), link, 'junction');
    expect(redactSecrets(`${link}/a ${join(home.path, 'real')}/b`, { env: {}, userHome: link })).toBe('~/a ~/b');
  });

  it('stays fast on long hostile text', ({ expect }) => {
    const started = process.cpuUsage();
    for (const piece of ['a', 'token', 'token=', '"key":"', '://', '\\', 'eyJaaaaa.', '-----BEGIN PRIVATE KEY-----', '?code', ' ', '/token']) clean(piece.repeat(Math.ceil(50_000 / piece.length)));
    expect(process.cpuUsage(started).user / 1_000).toBeLessThan(5_000);
  });
});

describe('collectDiagnostics', () => {
  it('reports a stable shape', async ({ expect }) => {
    const home = makeHome();
    writeLog(home, logLine({ message: 'daemon started', url: 'http://127.0.0.1:7717' }));
    writeFileSync(join(home.path, 'endpoint.json'), JSON.stringify({ url: 'http://127.0.0.1:7717' }));
    const report = await collectDiagnostics({ home: home.path, userHome: home.path, env: { PATH: fakeBwrap(home, true) } });
    const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
    expect(report).toEqual({
      collectedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      skydockedVersion: version,
      nodeVersion: process.version,
      os: { platform: process.platform, name: expect.toBeOneOf([expect.any(String), null]), kernel: expect.any(String), arch: process.arch },
      bwrap: WINDOWS_SANDBOX || { available: true, version: '1.2.3' },
      daemon: { home: '~', state: 'stopped', url: 'http://127.0.0.1:7717', workspace: join('~', 'workspace'), config: 'readable', provider: 'fake' },
      log: { path: join('~', 'agentd.log'), entries: [{ time: '2026-01-02T03:04:05.000Z', level: 'error', message: 'daemon started', url: 'http://127.0.0.1:7717' }], omittedLines: 0 },
    });
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
  });

  it('copes with a home that does not exist, and creates nothing', async ({ expect }) => {
    const home = makeHome();
    const missing = join(home.path, 'missing');
    const before = snapshot(home.path);
    const report = await collectDiagnostics({ home: missing, userHome: home.path, env: { PATH: missing } });
    expect(report).toMatchObject({
      bwrap: WINDOWS_SANDBOX || { available: false, version: null },
      daemon: { home: join('~', 'missing'), state: 'stopped', url: null, workspace: join('~', 'missing/workspace'), config: 'missing', provider: null },
      log: null,
    });
    expect(snapshot(home.path)).toEqual(before);
  });

  it('copes with broken files and a broken bwrap', async ({ expect }) => {
    const home = makeHome();
    for (const name of ['config.json', 'endpoint.json', 'secrets.json']) writeFileSync(join(home.path, name), '{"broken');
    mkdirSync(join(home.path, 'agentd.log'));
    const report = await collectDiagnostics({ home: home.path, env: { PATH: fakeBwrap(home, false) } });
    expect(report).toMatchObject({ bwrap: WINDOWS_SANDBOX || { available: false }, daemon: { url: null, workspace: null, config: 'invalid', provider: null }, log: null });
  });

  it('names the workspace that config.json chooses, relative to the home', async ({ expect }) => {
    const home = makeHome({ workspace: 'projects/../files' });
    mkdirSync(join(home.path, 'files'));
    expect((await collectDiagnostics({ home: home.path, userHome: home.path })).daemon.workspace).toBe(join('~', 'files'));
    writeFileSync(join(home.path, 'config.json'), JSON.stringify({ workspace: '/srv/skydocked' }));
    expect((await collectDiagnostics({ home: home.path, userHome: home.path })).daemon.workspace).toBe(resolve(home.path, '/srv/skydocked'));
  });

  it('tells a running daemon from a stopped one', async ({ expect }) => {
    const home = makeHome();
    const { daemon } = await startInProcess(home);
    expect((await collectDiagnostics({ home: home.path })).daemon).toMatchObject({ state: 'running', url: daemon.url });
    await daemon.stop();
    expect((await collectDiagnostics({ home: home.path })).daemon.state).toBe('stopped');
  });

  it('keeps the last lines of the log that it is given', async ({ expect }) => {
    const home = makeHome();
    const logFile = join(home.path, 'other.log');
    writeFileSync(logFile, Array.from({ length: 5_000 }, (_, index) => logLine({ message: `line ${index}` })).join(''));
    const { log } = await collectDiagnostics({ home: home.path, logFile, maxLogLines: 2 });
    expect(log?.entries.map(({ message }) => message)).toEqual(['line 4998', 'line 4999']);
    expect((await collectDiagnostics({ home: home.path, logFile, maxLogLines: 0 })).log?.entries).toEqual([]);
  });

  it('leaves conversation text out of the log lines and keeps the reason of a crash', async ({ expect }) => {
    const home = makeHome();
    writeLog(
      home,
      logLine({ message: 'session stopped', prompt: 'private chat', content: [{ text: 'private chat' }], error: `Unexpected token 'p', "private chat" is not valid JSON` }),
      logLine({ message: 'MCP server wrote to stderr', server: 'example', text: 'private chat' }),
      'private chat on its own line\n',
      '{"message":"private chat\n',
      'agentd: ✖ Unrecognized key: "modle"\n',
      "SyntaxError: Unexpected token 'p', ...\"private chat\"... is not valid JSON\n",
      '    at main (file:///srv/agentd/dist/main.js:1:2)\n',
    );
    const { log } = await collectDiagnostics({ home: home.path });
    expect(JSON.stringify(log)).not.toContain('private');
    expect(log?.omittedLines).toBe(2);
    expect(log?.entries.map(({ message }) => message)).toEqual([
      'session stopped',
      'MCP server wrote to stderr',
      'agentd: ✖ Unrecognized key: "modle"',
      'SyntaxError: Unexpected token [input], [input] is not valid JSON',
      '    at main (file:///srv/agentd/dist/main.js:1:2)',
    ]);
  });

  it('shows no saved API key from an old log line, because the report cannot know the keys that are encrypted', async ({ expect }) => {
    const home = makeHome();
    const key = 'q7Zk2mXw9RtBv4Ls8Yd3';
    writeFileSync(join(home.path, 'provider-keys.enc'), '{}');
    writeLog(
      home,
      logLine({ time: '2026-12-01T10:00:00.000Z', level: 'error', message: 'request failed', error: `connection refused for ${key}`, reason: key, path: `/v1/${key}`, url: `https://models.example/${key}`, server: key, method: 'POST' }),
      `agentd: Error: connection refused for ${key}\n`,
      '    at main (file:///srv/agentd/dist/main.js:1:2)\n',
    );
    const { log } = await collectDiagnostics({ home: home.path });
    expect(log?.entries).toEqual([
      { time: '2026-12-01T10:00:00.000Z', level: 'error', message: 'request failed', error: 'connection refused for …', reason: '…', server: '…', method: 'POST' },
      { message: 'agentd Error connection refused for …' },
      { message: '    at main (file:///srv/agentd/dist/main.js:1:2)' },
    ]);
    const shown: string[] = [];
    for await (const line of readLogLines(join(home.path, 'agentd.log'), { home: home.path, lines: 10, follow: false })) shown.push(line);
    expect(shown).toHaveLength(3);
    expect(shown.join()).not.toContain('q7Zk');
  });

  it('contains none of the secrets planted in a daemon home', async ({ expect }) => {
    const planted = {
      daemonToken: 'fedcba9876543210'.repeat(4),
      saved: 'saved"placeholder/value',
      savedInBrokenFile: 'broken-file-placeholder',
      configured: 'configured placeholder value',
      connectorEnvironment: 'connector-environment-placeholder',
      connectorToken: 'connector-token-placeholder',
      refreshToken: 'refresh-token-placeholder',
      environment: 'environment placeholder',
      anthropic: `sk-ant-${FILLER}`,
      github: `ghp_${FILLER}`,
      password: 'hunter2',
    };
    const lines = Object.values(planted).map((secret) => logLine({ message: 'request failed', error: `it said ${secret === 'hunter2' ? 'password=hunter2' : secret}`, path: `/v1/x?token=${encodeURIComponent(secret)}` }));
    const wrapped = logLine({ message: 'request failed', error: Buffer.from(planted.saved).toString('base64') });
    const mcpServers = { example: { command: 'x', env: { EXAMPLE_TOKEN: planted.configured } } };
    const home = makeHome({ mcpServers }, { DEMO: planted.saved });
    writeFileSync(join(home.path, 'token'), planted.daemonToken, { mode: 0o600 });
    const env = { PATH: process.env.PATH, EXAMPLE_API_KEY: planted.environment };
    const connector = (server: unknown) => ({ enabled: true, safeTools: [], server });
    const connectors = {
      local: connector({ type: 'stdio', command: 'x', args: [], env: {}, secretEnv: { PLAIN_NAME: planted.connectorEnvironment } }),
      hosted: connector({ type: 'http', url: 'https://mcp.example/mcp', auth: { type: 'token', header: 'Authorization', token: planted.connectorToken } }),
      signedIn: connector({ type: 'http', url: 'https://mcp.example/mcp', auth: { type: 'oauth', ownClient: false, tokens: { access_token: 'x', token_type: 'x', refresh_token: planted.refreshToken } } }),
    };
    const valid = JSON.stringify({ DEMO: planted.saved, OTHER: planted.savedInBrokenFile, 'mcp-connectors': connectors });
    for (const secretsFile of [valid, valid.slice(0, -1)]) {
      writeFileSync(join(home.path, 'secrets.json'), secretsFile);
      writeLog(home, ...lines, wrapped, `agentd: Error: ${planted.saved}\n`);
      const report = await collectDiagnostics({ home: home.path, userHome: home.path, env });
      const text = JSON.stringify(report);
      expect(report.log?.entries).toHaveLength(lines.length + 2);
      expect(text).toContain('[redacted:DAEMON_TOKEN]');
      for (const secret of Object.values(planted)) {
        for (const form of [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret), Buffer.from(secret).toString('base64').replace(/=+$/, '')]) expect(text).not.toContain(form);
      }
      expect(text).not.toContain(home.path);
    }
    writeFileSync(join(home.path, 'secrets.json'), valid);
    writeLog(home, logLine({ message: 'no Authorization header for https://mcp.example/mcp', server: 'hosted' }));
    expect((await collectDiagnostics({ home: home.path, env })).log?.entries).toMatchObject([{ message: 'no Authorization header for https://mcp.example/mcp', server: 'hosted' }]);
  });
});

describe('agentd diagnostics', () => {
  it('prints only the redacted report, starts no daemon and changes no file', async ({ expect }) => {
    const home = makeHome({}, { DEMO: 'saved-placeholder' });
    const logFile = join(home.path, 'desktop.log');
    writeFileSync(logFile, logLine({ message: 'request failed', error: `it said saved-placeholder and environment-placeholder and sk-ant-${FILLER}`, prompt: 'private chat' }));
    const before = snapshot(home.path);
    const env = { PATH: process.env.PATH, HOME: home.path, USERPROFILE: home.path, AGENTD_HOME: home.path, EXAMPLE_TOKEN: 'environment-placeholder' };
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [join(root, 'dist/main.js'), 'diagnostics', logFile], { env, timeout: 20_000 });
    expect(JSON.parse(stdout)).toMatchObject({
      daemon: { home: '~', state: 'stopped' },
      log: { path: join('~', 'desktop.log'), entries: [{ message: 'request failed', error: 'it said [redacted:DEMO] and [redacted:EXAMPLE_TOKEN] and [redacted]' }] },
    });
    for (const secret of ['saved-placeholder', 'environment-placeholder', FILLER, 'private chat', home.path]) expect(stdout).not.toContain(secret);
    expect(stderr).toBe('');
    expect(snapshot(home.path)).toEqual(before);
  });
});
