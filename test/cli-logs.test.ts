import { execFile } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { formatEntry } from '../src/cli-logs.js';
import { collectDiagnostics } from '../src/diagnostics.js';
import { finished, makeHome, onFileFinished, root, runCli, startCli, until, type Home } from './helpers.js';

const SAVED = 'saved-but-secret-value-12345';
const KEY = 'sk-ant-api03-PLACEHOLDER0PLACEHOLDER0';
const entry = (message: string, fields: Record<string, unknown> = {}) => `${JSON.stringify({ time: '2026-01-02T03:04:05.000Z', level: 'info', message, ...fields })}\n`;
const logHome = () => makeHome({}, { SOME_SERVICE_KEY: SAVED });
const logPath = (home: Home) => join(home.path, 'agentd.log');

function dataFolder(): string {
  const path = mkdtempSync(join(tmpdir(), 'agentctl-data-'));
  onFileFinished(() => rm(path, { recursive: true, force: true }));
  return path;
}

describe('agentctl logs', () => {
  it('prints the newest lines with the fields and the redaction of agentd diagnostics', async ({ expect }) => {
    const home = logHome();
    writeFileSync(
      logPath(home),
      [
        entry('older line'),
        entry('daemon started', { url: 'http://127.0.0.1:7717' }),
        entry('request failed', { level: 'error', error: `the key ${SAVED} was refused`, text: 'private conversation' }),
        'a line that is not a log entry\n',
        entry(`retrying with ${KEY}`, { count: 2 }),
      ].join(''),
    );
    const { code, stdout } = await runCli(home, 'logs', '--lines', '3');
    expect(code).toBe(0);
    expect(stdout).toBe(
      [
        '2026-01-02T03:04:05.000Z info daemon started url=http://127.0.0.1:7717',
        '2026-01-02T03:04:05.000Z error request failed error="the key [redacted:SOME_SERVICE_KEY] was refused"',
        '2026-01-02T03:04:05.000Z info retrying with [redacted] count=2',
        '',
      ].join('\n'),
    );
  });

  it('prints the entries that agentd diagnostics reports for the same log', async ({ expect }) => {
    const home = logHome();
    writeFileSync(join(home.path, 'token'), 'f'.repeat(64), { mode: 0o600 });
    writeFileSync(
      logPath(home),
      [
        entry('request', { method: 'GET', url: 'https://user:pass@example.com/path?token=abc123456789', path: home.path }),
        entry('provider failed', { level: 'error', error: `Authorization: Bearer ${'f'.repeat(64)}`, reason: `apiKey="${SAVED}"` }),
        'TypeError: cannot read the property of undefined\n',
        entry('tool ended', { tool: 'run_command', sessionId: 'session-1', count: 3, output: 'private output' }),
      ].join(''),
    );
    const { log } = await collectDiagnostics({ home: home.path });
    const { stdout } = await runCli(home, 'logs');
    expect(log?.entries).toHaveLength(4);
    expect(stdout).toBe(`${log?.entries.map(formatEntry).join('\n')}\n`);
    expect(stdout).not.toContain(SAVED);
    expect(stdout).not.toContain('f'.repeat(64));
  });

  it('reads the log of the Skydocked app when the daemon home has none', async ({ expect }) => {
    const home = logHome();
    const data = dataFolder();
    mkdirSync(join(data, 'io.github.l0cky12.Orbit'));
    writeFileSync(join(data, 'io.github.l0cky12.Orbit', 'agentd.log'), entry('from the app'));
    const { code, stdout } = await finished(startCli(home, ['logs'], { XDG_DATA_HOME: data }));
    expect(code).toBe(0);
    expect(stdout).toBe('2026-01-02T03:04:05.000Z info from the app\n');
  });

  it('reads the newest log when the daemon home and the Skydocked app both have one', async ({ expect }) => {
    const home = logHome();
    const data = dataFolder();
    writeFileSync(logPath(home), entry('left behind'));
    utimesSync(logPath(home), new Date('2026-01-01'), new Date('2026-01-01'));
    mkdirSync(join(data, 'io.github.l0cky12.Orbit'));
    writeFileSync(join(data, 'io.github.l0cky12.Orbit', 'agentd.log'), entry('written now'));
    const { stdout } = await finished(startCli(home, ['logs'], { XDG_DATA_HOME: data }));
    expect(stdout).toBe('2026-01-02T03:04:05.000Z info written now\n');
  });

  it('exits 0 and prints no error when a reader closes the pipe early', async ({ expect }) => {
    const home = logHome();
    writeFileSync(logPath(home), Array.from({ length: 5000 }, (_, index) => entry(`line ${index}`)).join(''));
    const { stdout, stderr } = await promisify(execFile)('bash', ['-c', 'set -o pipefail; node dist/cli.js logs --lines 5000 | head -1'], {
      cwd: root,
      env: { ...process.env, AGENTD_HOME: home.path },
    });
    expect(stdout).toBe('2026-01-02T03:04:05.000Z info line 0\n');
    expect(stderr).toBe('');
  });

  it('reads the file that --file names', async ({ expect }) => {
    const home = logHome();
    writeFileSync(join(home.path, 'other.log'), entry('elsewhere'));
    expect((await runCli(home, 'logs', '--file', join(home.path, 'other.log'))).stdout).toBe('2026-01-02T03:04:05.000Z info elsewhere\n');
  });

  it('names the places it looked and exits 1 when there is no log', async ({ expect }) => {
    const home = logHome();
    const data = dataFolder();
    const { code, stderr } = await finished(startCli(home, ['logs'], { XDG_DATA_HOME: data }));
    expect(code).toBe(1);
    expect(stderr).toBe(
      `agentctl: found no log at ${logPath(home)} or ${join(data, 'io.github.l0cky12.Orbit', 'agentd.log')}. If systemd starts agentd, run: journalctl --user -u agentd\n`,
    );
  });

  it.for(['0', '-3', 'ten'])('refuses --lines %s', async (lines, { expect }) => {
    const home = logHome();
    writeFileSync(logPath(home), entry('a line'));
    const { code, stderr } = await runCli(home, 'logs', `--lines=${lines}`);
    expect(code).toBe(1);
    expect(stderr).toContain('--lines must be a whole number above 0');
  });

  it('follows new lines, hides their secrets, and starts over when agentd empties the log', async ({ expect }) => {
    const home = logHome();
    writeFileSync(logPath(home), entry('first') + entry('second'));
    const child = startCli(home, ['logs', '--follow', '--lines', '1']);
    let stdout = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    const lines = () => stdout.split('\n').filter(Boolean);
    try {
      await until('the newest line', () => lines().length === 1);
      appendFileSync(logPath(home), entry(`saved ${SAVED}`) + entry('half'.repeat(2)).slice(0, 20));
      await until('the appended line', () => lines().length === 2);
      appendFileSync(logPath(home), entry('half'.repeat(2)).slice(20));
      await until('the line that came in two parts', () => lines().length === 3);
      writeFileSync(logPath(home), entry('after a restart'));
      await until('the line after the restart', () => lines().length === 4);
      writeFileSync(logPath(home), entry('after a second restart'.slice(0, 15)));
      await until('the line after a restart that wrote as many bytes', () => lines().length === 5);
      writeFileSync(logPath(home), entry('a restart that wrote more') + entry('than the log held'));
      await until('the lines after a restart that wrote more', () => lines().length === 7);
    } finally {
      child.kill('SIGINT');
    }
    expect(lines()).toEqual([
      '2026-01-02T03:04:05.000Z info second',
      '2026-01-02T03:04:05.000Z info saved [redacted:SOME_SERVICE_KEY]',
      '2026-01-02T03:04:05.000Z info halfhalf',
      '2026-01-02T03:04:05.000Z info after a restart',
      '2026-01-02T03:04:05.000Z info after a second ',
      '2026-01-02T03:04:05.000Z info a restart that wrote more',
      '2026-01-02T03:04:05.000Z info than the log held',
    ]);
  });
});
