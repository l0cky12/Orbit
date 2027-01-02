import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import type { DaemonStatus, DoctorReport } from '../src/cli-health.js';
import { allowOtherReaders, finished, type Home, makeHome, root, runCli, Session, spawnDaemon, startCli } from './helpers.js';
import { installStubs } from './stubs.js';

const SECRET = 'doctor-test-secret-value-1234';

async function doctor(...args: string[]) {
  const home = makeHome({}, { SOME_SERVICE_KEY: SECRET });
  const daemon = await spawnDaemon(home);
  return { home, daemon, token: readFileSync(join(home.path, 'token'), 'utf8').trim(), run: () => runCli(home, 'doctor', ...args) };
}

const outcomes = ({ checks }: DoctorReport) => Object.fromEntries(checks.map(({ name, outcome }) => [name, outcome]));

describe('agentctl doctor', () => {
  it('passes against a running daemon and exits 0', async ({ expect }) => {
    const { run } = await doctor('--json');
    const { code, stdout } = await run();
    const report = JSON.parse(stdout) as DoctorReport;
    expect(code).toBe(0);
    expect(report.ok).toBe(true);
    expect(outcomes(report)).toMatchObject({ node: 'pass', home: 'pass', config: 'pass', daemon: 'pass', token: 'pass', provider: 'pass' });
    if (process.platform === 'win32') expect(outcomes(report).sandbox).toBe('pass');
    else expect(['pass', 'warn']).toContain(outcomes(report).bwrap);
  });

  it('prints one PASS, WARN or FAIL line for each check, and a count', async ({ expect }) => {
    const { run } = await doctor();
    const { code, stdout } = await run();
    expect(code).toBe(0);
    expect(stdout).toMatch(/^PASS {2}daemon {4}agentd answers at http:\/\/127\.0\.0\.1:\d+$/m);
    expect(stdout).toMatch(/^PASS {2}provider {2}fake$/m);
    expect(stdout.trimEnd().split('\n').at(-1)).toMatch(/^\d passed, \d warned, 0 failed$/);
  });

  it('fails with a fix and exits 1 when the daemon is stopped', async ({ expect }) => {
    const { daemon, run } = await doctor();
    await daemon.kill('SIGTERM');
    const { code, stdout } = await run();
    expect(code).toBe(1);
    if (process.platform === 'win32') expect(stdout).toContain('FAIL  daemon    agentd is not running\n                fix: open Skydocked.');
    else expect(stdout).toContain('FAIL  daemon    agentd is not running\n                fix: run agentd, run systemctl --user start agentd, or open Skydocked. If it stops at once, agentctl logs shows why\n');
    expect(stdout).toMatch(/^WARN {2}provider {2}fake is chosen, but only a running agentd can check it$/m);
  });

  it('describes how to fix a home or a token that other users can open', async ({ expect }) => {
    const { home, daemon } = await doctor();
    await daemon.kill('SIGTERM');
    allowOtherReaders(home.path, 0o755);
    allowOtherReaders(join(home.path, 'token'));
    const { code, stdout } = await runCli(home, 'doctor', '--json');
    const checks = (JSON.parse(stdout) as DoctorReport).checks;
    expect(code).toBe(1);
    if (process.platform === 'win32') {
      for (const name of ['home', 'token']) {
        expect(checks.find((check) => check.name === name)).toMatchObject({
          outcome: 'fail', detail: expect.stringContaining('open to other users'), fix: expect.stringContaining('Properties > Security'),
        });
      }
      return;
    }
    expect(checks.find(({ name }) => name === 'home')).toEqual({ name: 'home', outcome: 'fail', detail: `other users can open ${home.path} (mode 755)`, fix: `chmod 700 ${home.path}` });
    expect(checks.find(({ name }) => name === 'token')?.fix).toBe(`chmod 600 ${join(home.path, 'token')}`);
  });

  it('fails when the chosen provider has no API key', async ({ expect }) => {
    const home = makeHome({ provider: { kind: 'openai', model: 'some-model', apiKeyName: 'DOCTOR_TEST_MISSING_KEY' } });
    await spawnDaemon(home);
    const { code, stdout } = await runCli(home, 'doctor');
    expect(code).toBe(1);
    expect(stdout).toContain('FAIL  provider  openai with some-model has no API key DOCTOR_TEST_MISSING_KEY\n');
  });

  it.for([
    ['claude-cli', 'FAIL  provider  claude-cli with some-model needs Claude Code, which is not signed in\n'],
    ['opencode-cli', 'PASS  provider  opencode-cli with some-model\n'],
  ])('%s that is signed out fails only when its models need an account', async ([kind, line], { expect }) => {
    const home = makeHome({ provider: { kind, model: 'some-model' } });
    const { path } = installStubs(home, { claude: { signedIn: false }, opencode: { signedIn: false } });
    await spawnDaemon(home, { env: { PATH: path } });
    expect((await runCli(home, 'doctor')).stdout).toContain(line);
  });

  it('fails on a config.json that agentd refuses, and points at the log', async ({ expect }) => {
    const home = makeHome({ modle: 'x' });
    const { code, stdout } = await runCli(home, 'doctor');
    expect(code).toBe(1);
    expect(stdout).toContain(`FAIL  config    agentd cannot start with ${join(home.path, 'config.json')}: ✖ Unrecognized key: "modle"\n`);
    expect(stdout).toContain('If it stops at once, agentctl logs shows why\n');
  });

  it.for([
    ['repeats a provider', { provider: { kind: 'anthropic' }, providers: [{ kind: 'anthropic' }] }, 'has more than one entry for the provider anthropic'],
    ['puts the workspace around the home', { workspace: '.' }, 'must not contain the daemon home'],
    ['puts the workspace in cli', { workspace: 'cli/work' }, 'which agentd empties when it starts'],
    ['puts the workspace in tailscale', { workspace: 'tailscale/work' }, 'which holds the keys of Tailscale accounts'],
    ['puts the workspace in mcp', { workspace: 'mcp' }, 'where MCP servers start'],
  ] as const)('fails on a config.json that %s, and creates no folder', async ([, config, message], { expect }) => {
    const home = makeHome(config);
    const { code, stdout } = await runCli(home, 'doctor', '--json');
    const check = (JSON.parse(stdout) as DoctorReport).checks.find(({ name }) => name === 'config');
    expect(code).toBe(1);
    expect(check?.outcome).toBe('fail');
    expect(check?.detail).toContain(message);
    for (const folder of ['workspace', 'cli', 'mcp']) expect(existsSync(join(home.path, folder))).toBe(false);
  });

  it('follows a symbolic link when it checks where the workspace is', async ({ expect }) => {
    const home = makeHome({ workspace: 'link/work' });
    mkdirSync(join(home.path, 'mcp'));
    symlinkSync(join(home.path, 'mcp'), join(home.path, 'link'), 'junction');
    const { stdout } = await runCli(home, 'doctor', '--json');
    expect((JSON.parse(stdout) as DoctorReport).checks.find(({ name }) => name === 'config')?.detail).toContain('where MCP servers start');
  });

  it('follows a symbolic link when it checks where the keys of Tailscale accounts are', async ({ expect }) => {
    const home = makeHome();
    mkdirSync(join(home.workspace, 'keys'), { recursive: true });
    symlinkSync(join(home.workspace, 'keys'), join(home.path, 'tailscale'), 'junction');
    const { stdout } = await runCli(home, 'doctor', '--json');
    expect((JSON.parse(stdout) as DoctorReport).checks.find(({ name }) => name === 'config')?.detail).toContain('which holds the keys of Tailscale accounts');
  });

  it('prints neither the token nor a saved secret', async ({ expect }) => {
    const { home, daemon, token, run } = await doctor();
    const running = await run();
    await daemon.kill('SIGTERM');
    const stopped = await runCli(home, 'doctor', '--json');
    for (const output of [running.stdout, running.stderr, stopped.stdout, stopped.stderr]) {
      expect(output).not.toContain(token);
      expect(output).not.toContain(SECRET);
    }
  });
});

const WINDOWS = process.platform === 'win32';

/** The only `bwrap` on the PATH. `working` starts the program without a sandbox, so that these tests do not depend on the kernel. */
function fakeBwrap(home: Home, kind: 'working' | 'blocked' | 'missing', reason = ''): Record<string, string> {
  const folder = join(home.path, `bin-${kind}`);
  mkdirSync(folder);
  const start = { working: 'shift 3; exec "$@"', blocked: `echo "${reason}" >&2; exit 1`, missing: '' }[kind];
  if (kind !== 'missing') writeFileSync(join(folder, 'bwrap'), `#!/bin/sh\n[ "$1" = --version ] && echo 'bubblewrap 1.2.3' && exit\n${start}\n`, { mode: 0o755 });
  return { PATH: folder };
}

const sandboxLines = async (home: Home, env: Record<string, string>) => {
  const { stdout } = await finished(startCli(home, ['doctor'], env));
  return /^\w+ +(?:bwrap|sandbox) .*(?:\n +fix: .*)?/m.exec(stdout)?.[0];
};

describe.skipIf(WINDOWS)('the bubblewrap check of agentctl doctor', () => {
  it('passes when a sandbox starts, and leaves the workspace alone', async ({ expect }) => {
    const home = makeHome();
    const env = fakeBwrap(home, 'working');
    expect(await sandboxLines(home, env)).toBe('PASS  bwrap     bubblewrap 1.2.3');
    expect(existsSync(home.workspace)).toBe(false);
    mkdirSync(home.workspace);
    expect(await sandboxLines(home, env)).toBe('PASS  bwrap     bubblewrap 1.2.3');
    expect(readdirSync(home.workspace)).toEqual([]);
  });

  it('tells a problem report whether a sandbox starts, not only whether the program is there', async ({ expect }) => {
    const home = makeHome();
    const ask = (env: Record<string, string>) =>
      execFileSync(process.execPath, [join(root, 'dist/run.js'), 'sandbox'], { env: { ...env, AGENTD_HOME: home.path, HOME: home.path }, encoding: 'utf8' });
    expect(ask(fakeBwrap(home, 'working'))).toBe('works\n');
    expect(ask(fakeBwrap(home, 'blocked', 'setting up uid map'))).toBe('fails\n');
    expect(ask(fakeBwrap(home, 'missing'))).toBe('fails\n');
  });

  it('says that bubblewrap is not installed', async ({ expect }) => {
    const home = makeHome();
    expect(await sandboxLines(home, fakeBwrap(home, 'missing'))).toBe(
      'WARN  bwrap     bubblewrap (bwrap) is not installed, so agentd turns run_command off\n                fix: install the bubblewrap package, then restart agentd',
    );
  });

  it.for([
    ["bwrap: Can't mount proc on /proc: Operation not permitted", 'docs/hetzner-recovery.md'],
    ['bwrap: setting up uid map: Permission denied', 'docs/troubleshooting.md'],
    ['bwrap: no space left', 'correct this, then restart agentd'],
  ] as const)('gives the reason and a fix when bubblewrap is installed but stops with "%s"', async ([reason, fix], { expect }) => {
    const home = makeHome();
    const lines = await sandboxLines(home, fakeBwrap(home, 'blocked', reason));
    expect(lines).toContain(`WARN  bwrap     bubblewrap cannot start a sandbox, so Bots cannot run commands: ${reason}\n`);
    expect(lines).toContain(fix);
  });

  it('agrees with a running agentd that found no sandbox when it started', async ({ expect }) => {
    const home = makeHome();
    await spawnDaemon(home, { env: fakeBwrap(home, 'blocked', 'bwrap: no') });
    expect(await sandboxLines(home, fakeBwrap(home, 'working'))).toBe(
      'WARN  bwrap     bubblewrap works now, but it did not when agentd started, so run_command is off\n                fix: restart agentd. If that does not help, agentctl logs shows why',
    );
  });
});

describe.runIf(WINDOWS)('the sandbox check of agentctl doctor on Windows', () => {
  it('leaves the workspace alone when agentd is stopped', async ({ expect }) => {
    const home = makeHome();
    expect(await sandboxLines(home, {})).toBe('PASS  sandbox   Windows AppContainer');
    expect(existsSync(home.workspace)).toBe(false);
  });

  it('warns when a running agentd turned run_command off', async ({ expect }) => {
    const home = makeHome();
    await spawnDaemon(home, { env: { PATH: '/nonexistent' } });
    expect(await sandboxLines(home, {})).toContain('WARN  sandbox   the Windows sandbox did not start, so agentd turned run_command off\n');
  });
});

describe('agentctl status', () => {
  it('reports the address and the counts of a running daemon, and exits 0', async ({ expect }) => {
    const home = makeHome();
    const { api } = await spawnDaemon(home);
    await Session.create(api);
    const { url } = JSON.parse(readFileSync(join(home.path, 'endpoint.json'), 'utf8')) as { url: string };
    const json = await runCli(home, 'status', '--json');
    expect(json.code).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual({ state: 'running', url, version: expect.any(String), counts: { sessions: 1, approvals: 0, routines: 0 } } satisfies DaemonStatus);
    const text = await runCli(home, 'status');
    expect(text.stdout).toMatch(new RegExp(`^daemon {5}running\naddress {4}${url}\nversion {4}\\S+\nsessions {3}1\napprovals {2}0\nroutines {3}0\n$`));
  });

  it('reports a stopped daemon without counts, and exits 1', async ({ expect }) => {
    const home = makeHome();
    const daemon = await spawnDaemon(home);
    await daemon.kill('SIGTERM');
    const { code, stdout } = await runCli(home, 'status', '--json');
    expect(code).toBe(1);
    expect(JSON.parse(stdout)).toEqual({ state: 'stopped', url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/), version: expect.any(String) });
  });
});
