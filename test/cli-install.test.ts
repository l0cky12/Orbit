import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'vitest';
import { CliInstalls, type InstallView } from '../src/cli-install.js';
import type { CliStatus } from '../src/cli-provider.js';
import { CliRunner } from '../src/cli-runner.js';
import type { ApiClient } from '../src/client.js';
import { openCodeCli } from '../src/opencode-cli.js';
import { makeHome, root, spawnDaemon, until } from './helpers.js';
import { installNodeStub, installStubs, type Script } from './stubs.js';

type InstallableCli = CliStatus & { install: { command: string; run: InstallView | null } };

const PATH = '/v1/providers/opencode-cli/install';

/** Runs agentd on a computer without OpenCode, where the home of the user is a temporary folder. */
async function start(install: NonNullable<Script['install']>) {
  const home = makeHome();
  const stubs = installStubs(home, { npm: { install } }, 'opencode');
  const inherited = join(home.path, 'inherited');
  const sentinel = join(inherited, 'invoked');
  installNodeStub(inherited, 'opencode', `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(sentinel)}, 'invoked');`);
  const profile = process.platform === 'win32' ? join(home.path, 'profile') : home.path;
  const destination = join(profile, process.platform === 'win32' ? '.local' : '.local/bin');
  const entry = join(home.path, 'cli-install-daemon.mjs');
  writeFileSync(entry, `
    import { startDaemon } from ${JSON.stringify(pathToFileURL(join(root, 'dist/daemon.js')).href)};
    const daemon = await startDaemon(process.env.AGENTD_HOME, { cliFolders: ${JSON.stringify([stubs.directory, destination])} });
    const stop = () => daemon.stop().then(() => process.exit(0));
    process.once('SIGTERM', stop);
    if (process.platform === 'win32') process.stdin.once('end', stop).resume();
  `);
  const daemon = await spawnDaemon(home, { entry, env: { PATH: [inherited, stubs.path].join(delimiter), HOME: home.path } });
  return { profile, stubs, daemon, api: daemon.api, sentinel };
}

const openCode = async (api: ApiClient) => (await api.call<{ cli: InstallableCli[] }>('GET', '/v1/providers')).cli.find(({ provider }) => provider === 'opencode-cli');
const installShows = (api: ApiClient, output: string) => until('the output of the installation', async () => (await api.call<InstallView>('GET', PATH)).output.includes(output));
const installEnds = (api: ApiClient) =>
  until('the installation to end', async () => {
    const install = await api.call<InstallView>('GET', PATH);
    return install.state !== 'pending' && install;
  });

describe.concurrent('installing a CLI', () => {
  it('installs a CLI with the command that it shows, and then finds the program', async ({ expect }) => {
    const { profile, stubs, api, sentinel } = await start({ stdout: 'added 2 packages in 3s' });
    expect(await api.call('GET', PATH)).toBeNull();
    const command = 'npm install --global --prefix ~/.local @opencode/cli@2';
    expect(await openCode(api)).toMatchObject({ path: null, version: null, install: { command, run: null } });

    expect(await api.call('POST', PATH)).toMatchObject({ state: 'pending', error: null });
    const ended = await installEnds(api);
    expect(ended).toMatchObject({ state: 'completed', output: 'added 2 packages in 3s\n', error: null });
    expect(stubs.recorded('npm').map(({ args }) => ['npm', ...args].join(' '))).toEqual([command.replace('~/.local', join(profile, '.local'))]);
    expect(await openCode(api)).toMatchObject({ path: join(profile, process.platform === 'win32' ? '.local/node_modules/@opencode/cli/cli.mjs' : '.local/bin/opencode'), version: '2.6.7', install: { command, run: ended } });
    expect(existsSync(sentinel)).toBe(false);
  });

  it('shows the output of an installation that fails, and starts it again', async ({ expect }) => {
    const { stubs, api } = await start({ stderr: '\u001b[31mnpm error\u001b[39m code EACCES\n', code: 243 });
    await api.call('POST', PATH);
    expect(await installEnds(api)).toMatchObject({ state: 'failed', output: 'npm error code EACCES\n', error: 'the installation stopped with exit code 243' });
    stubs.set('npm', {});
    await api.call('POST', PATH);
    expect(await installEnds(api)).toMatchObject({ state: 'completed', output: '', error: null });
  });

  it('runs one installation of a CLI at a time, and cancels it', async ({ expect }) => {
    const { stubs, api } = await start({ stdout: 'fetching', hang: true });
    await expect(api.call('POST', `${PATH}/cancel`)).rejects.toThrow('409');
    await api.call('POST', PATH);
    await expect(api.call('POST', PATH)).rejects.toThrow('an installation of this provider is already running');
    await installShows(api, 'fetching');
    expect(await api.call('POST', `${PATH}/cancel`)).toMatchObject({ state: 'cancelled', output: 'fetching\n', error: null });
    expect(stubs.running()).toEqual([]);
    await expect(api.call('POST', `${PATH}/cancel`)).rejects.toThrow('no installation of this provider is running');
  });

  it('refuses to install a provider that is not a CLI', async ({ expect }) => {
    const { api } = await start({});
    await expect(api.call('GET', '/v1/providers/openai/install')).rejects.toThrow('404');
    await expect(api.call('POST', '/v1/providers/openai/install')).rejects.toThrow('404');
    await expect(api.call('POST', '/v1/providers/openai/install/cancel')).rejects.toThrow('404');
  });

  it('stops a running installation when agentd stops', async ({ expect }) => {
    const { stubs, daemon, api } = await start({ stdout: 'fetching', hang: true });
    await api.call('POST', PATH);
    await installShows(api, 'fetching');
    await daemon.kill('SIGTERM');
    expect(stubs.running()).toEqual([]);
  });

  it('runs its own npm on a computer without one', async ({ expect }) => {
    const home = makeHome();
    const stubs = installStubs(home, {}, 'npm');
    // A finished download is used again, so this test needs no network.
    const script = join(home.path, 'npm', '11.21.3', 'package', 'bin', 'npm-cli.js');
    mkdirSync(dirname(script), { recursive: true });
    writeFileSync(script, 'console.log(`own npm ${process.argv.slice(2).join(" ")}`);');
    const installs = new CliInstalls(new CliRunner(home.path, [stubs.directory]), home.path);
    installs.start(openCodeCli);
    const ended = await until('the installation to end', () => installs.view(openCodeCli)?.state !== 'pending' && installs.view(openCodeCli));
    expect(ended).toMatchObject({ state: 'completed', error: null, output: expect.stringMatching(/^own npm install --global --prefix .*\.local @opencode\/cli@2\n$/) });
  });

  it('ends an installation that takes too long, and keeps only the end of a long output', async ({ expect }) => {
    const home = makeHome();
    const stubs = installStubs(home, { npm: { install: { stdout: `${'x'.repeat(50_000)}the end`, hang: true } } });
    const installs = new CliInstalls(new CliRunner(home.path, [stubs.directory]), home.path, 3_000);
    installs.start(openCodeCli);
    const ended = await until('the installation to time out', () => installs.view(openCodeCli)?.state !== 'pending' && installs.view(openCodeCli));
    expect(ended).toMatchObject({ state: 'timed_out', error: 'the installation did not finish in time', output: expect.stringMatching(/^x+the end\n$/) });
    expect(ended.output.length).toBeLessThanOrEqual(8_192);
    expect(stubs.running()).toEqual([]);
  });
});
