import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';
import { FakeProvider } from '../src/fake.js';
import { isToolUse, type ModelReply, type ModelRequest } from '../src/provider.js';
import { Workspace } from '../src/workspace.js';
import { call, canLinkFiles, makeHome, onFileFinished, processesNaming, Session, shell, sleepers, sleepTwice, startInProcess, uniqueNap, until, withLookup, type Home } from './helpers.js';

const WINDOWS = process.platform === 'win32';

/* A write creates `dir` again whenever it finds neither the folder nor the link, so the swapper has to clear that folder and go on.
   Windows also refuses to move a folder for as long as a file in it is open. */
const SWAP_FOREVER = `
  const { renameSync, rmSync, symlinkSync, unlinkSync } = require('node:fs');
  const [dir, outside] = process.argv.slice(1);
  const busy = process.platform === 'win32' ? ['EPERM', 'EACCES', 'EBUSY'] : [];
  const insist = (step, clear) => {
    for (;;) {
      try {
        return step();
      } catch (error) {
        if (![...busy, ...(clear ? ['EEXIST', 'ENOTEMPTY'] : [])].includes(error.code)) throw error;
        if (clear) try { rmSync(dir, { recursive: true, force: true }); } catch {}
      }
    }
  };
  for (;;) {
    insist(() => renameSync(dir, dir + '-kept'));
    insist(() => symlinkSync(outside, dir, 'junction'), true);
    insist(() => unlinkSync(dir));
    insist(() => renameSync(dir + '-kept', dir), true);
  }
`;

describe.concurrent('workspace confinement', () => {
  it('refuses paths that leave the workspace, before anyone is asked to approve them', async ({ expect }) => {
    const home = makeHome();
    mkdirSync(home.workspace);
    const outside = mkdtempSync(join(home.path, 'outside-'));
    writeFileSync(join(outside, 'private.txt'), 'private');
    symlinkSync(outside, home.file('linked-dir'), 'junction');
    symlinkSync(join(outside, 'missing'), home.file('dangling'), 'junction');
    if (canLinkFiles) symlinkSync(join(outside, 'private.txt'), home.file('linked-file'));
    mkdirSync(`${home.workspace}-sibling`);
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    const escapes = [
      call('read_file', { path: '../config.json' }),
      call('read_file', { path: join(home.path, 'token') }),
      call('read_file', { path: 'linked-dir/private.txt' }),
      call('list_files', { path: 'linked-dir' }),
      call('list_files', { path: '../workspace-sibling' }),
      ...(canLinkFiles ? [call('read_file', { path: 'linked-file' }), call('write_file', { path: 'linked-file', content: 'x' })] : []),
      call('write_file', { path: 'linked-dir/new.txt', content: 'x' }),
      call('write_file', { path: 'dangling', content: 'x' }),
      call('run_command', { program: 'ls', cwd: '..' }),
      call('run_command', { program: 'ls', cwd: 'linked-dir' }),
      call('run_command', { program: '../evil.sh' }),
      ...(WINDOWS ? ['..\\\\evil.exe', 'C:\\\\Windows\\\\System32\\\\cmd.exe'].map((program) => call('run_command', { program })) : []),
    ];
    const view = await session.send(escapes.join('\n'));
    expect(view).toMatchObject({ status: 'idle', approvals: [] });
    const results = await session.results();
    expect(results).toHaveLength(escapes.length);
    for (const [index, result] of results.entries()) expect(result.output, escapes[index]).toMatch(/^Not run: .*(outside the workspace|broken symbolic link)$/);
    expect(readFileSync(join(outside, 'private.txt'), 'utf8')).toBe('private');
  });

  it('checks the path again when an approved call runs', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    const outside = mkdtempSync(join(home.path, 'outside-'));
    const session = await Session.create(api);
    await session.send(call('write_file', { path: 'later/file.txt', content: 'x' }));
    symlinkSync(outside, home.file('later'), 'junction');
    await session.decideNext('approve');
    expect(await session.results()).toEqual([{ status: 'error', output: expect.stringMatching(/changed since this edit|outside the workspace/) }]);
    expect(existsSync(join(outside, 'file.txt'))).toBe(false);
  });

  it('never writes or reads outside while a directory on the path is swapped for a link', async ({ expect, onTestFinished }) => {
    const home = makeHome();
    const outside = mkdtempSync(join(home.path, 'outside-'));
    writeFileSync(join(outside, 'secret.txt'), 'outside');
    mkdirSync(home.file('dir'), { recursive: true });
    writeFileSync(home.file('dir/secret.txt'), 'inside');
    const swapper = spawn(process.execPath, ['-e', SWAP_FOREVER, home.file('dir'), outside], { stdio: 'ignore' });
    const closed = once(swapper, 'close');
    onTestFinished(async () => {
      swapper.kill('SIGKILL');
      await closed;
    });
    const workspace = new Workspace(home.workspace);
    const outcomes = { written: 0, read: 0, refused: 0 };
    const count = (success: 'written' | 'read', work: Promise<unknown>) =>
      work.then(
        () => outcomes[success]++,
        (error: Error) => /outside the workspace|ENOTDIR/.test(error.message) && outcomes.refused++,
      );
    const start = Date.now();
    const racing = () => Date.now() < start + 2_000 || (Object.values(outcomes).includes(0) && Date.now() < start + 40_000);
    for (let index = 0; racing(); index++) {
      await count('written', workspace.write(`dir/${index}.txt`, 'x'));
      await count('read', workspace.read('dir/secret.txt', 100).then(({ bytes }) => expect.soft(bytes.toString()).toBe('inside')));
    }
    expect([swapper.exitCode, swapper.signalCode], 'the swapper is still running').toEqual([null, null]);
    expect(outcomes.written).toBeGreaterThan(0);
    expect(outcomes.read).toBeGreaterThan(0);
    expect(outcomes.refused).toBeGreaterThan(0);
    expect(readdirSync(outside)).toEqual(['secret.txt']);
  });

  it('refuses to treat the workspace itself as a file', async ({ expect }) => {
    const workspace = new Workspace(makeHome().path);
    await expect(workspace.write('.', 'x')).rejects.toThrow('. is not a regular file');
    await expect(workspace.read('', 10)).rejects.toThrow('is not a regular file');
  });

  it('names the real path, not the open handle, when a file tool fails', async ({ expect }) => {
    const home = makeHome();
    await expect(new Workspace(home.path).read('missing.txt', 10)).rejects.toThrow(`open '${join(home.path, 'missing.txt')}'`);
  });

  it('allows ordinary paths, links inside the workspace and URLs', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    writeFileSync(home.file('real.txt'), 'real');
    if (canLinkFiles) symlinkSync('real.txt', home.file('alias.txt'));
    else symlinkSync(home.workspace, home.file('alias'), 'junction');
    const session = await Session.create(api);
    const args = ['https://example.com/a/b', './real.txt', '-n', home.file('real.txt'), 'long '.repeat(1_000)];
    const echo = WINDOWS ? { program: 'node', args: ['-e', 'console.log(...process.argv)', ...args] } : { program: 'echo', args };
    await session.post([call('read_file', { path: canLinkFiles ? 'alias.txt' : 'alias/real.txt' }), call('run_command', echo)].join('\n'));
    await session.approveAll();
    expect((await session.results()).map((result) => result.status)).toEqual(['ok', 'ok']);
  });

  it.runIf(WINDOWS)('does not hang on the name of a device', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const session = await Session.create(api);
    const devices = ['NUL', 'CON', 'COM1', '\\\\.\\pipe\\skydocked', '\\\\?\\C:\\Windows\\win.ini'];
    await session.send(devices.map((path) => call('read_file', { path })).join('\n'));
    expect((await session.results()).map(({ status }) => status)).toEqual(devices.map(() => 'error'));
  });

  it.runIf(!WINDOWS)('does not hang on a named pipe', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    await session.post([call('run_command', { program: 'mkfifo', args: ['pipe'] }), call('read_file', { path: 'pipe' })].join('\n'));
    await session.approveAll();
    expect((await session.results())[1]).toEqual({ status: 'error', output: 'pipe is not a regular file' });
  });
});

/* windows-sandbox.test.ts checks these promises for the sandbox of Windows. */
describe.runIf(!WINDOWS).concurrent('the sandbox around a command', () => {
  const command = (sh: string) => call('run_command', { program: 'sh', args: ['-c', sh] });

  async function approved(home: Home, ...calls: string[]) {
    const { daemon, api } = await startInProcess(home);
    const session = await Session.create(api);
    await session.post(calls.join('\n'));
    await session.approveAll();
    return { daemon, results: await session.results() };
  }

  it('hides every file outside the workspace, however the command names it', async ({ expect }) => {
    const home = makeHome({}, { DEMO: 'a-secret-value' });
    mkdirSync(home.workspace);
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'agentd-outside-')));
    onFileFinished(() => rm(outside, { recursive: true, force: true }));
    writeFileSync(join(outside, 'private.txt'), 'private');
    symlinkSync(outside, home.file('link'));
    const paths = ['../token', '../secrets.json', '../agentd.sqlite', join(home.path, 'config.json'), join(outside, 'private.txt'), 'link/private.txt', '/etc/shadow', fileURLToPath(import.meta.url)];
    const cat = (path: string) => call('run_command', { program: 'cat', args: [path] });
    const { results } = await approved(home, ...paths.map(cat), command('ls -A ..'));
    for (const [index, path] of paths.entries()) {
      expect(existsSync(resolve(home.workspace, path)), path).toBe(true);
      expect(results[index], path).toEqual({ status: 'error', output: expect.stringMatching(/^exit code 1\nstdout:\n\nstderr:\ncat: .*No such file or directory\n$/) });
    }
    expect(results.at(-1)?.output).toBe('exit code 0\nstdout:\nworkspace\n\nstderr:\n');
  });

  it('writes only to the workspace and a private /tmp', async ({ expect }) => {
    const home = makeHome();
    const name = `agentd-write-${uniqueNap()}`;
    const targets = [`../${name}`, `/${name}`, `/usr/${name}`, `/etc/${name}`, `/var/tmp/${name}`];
    const { results } = await approved(home, ...targets.map((path) => command(`echo x > ${path}`)), command(`echo x > /tmp/${name} && echo x > ${name}`));
    expect(results.map(({ status }) => status)).toEqual([...targets.map(() => 'error'), 'ok']);
    for (const path of [...targets, `/tmp/${name}`]) expect(existsSync(resolve(home.workspace, path)), path).toBe(false);
    expect(home.read(name)).toBe('x\n');
  });

  it('keeps run_command offline and reviews network commands', async ({ expect }) => {
    let connections = 0;
    const server = createServer((socket) => {
      connections++;
      socket.on('error', () => {}).end('reached the host');
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    onFileFinished(async () => server.close());
    const reach = { program: 'bash', args: ['-c', `exec 3<>/dev/tcp/127.0.0.1/${(server.address() as AddressInfo).port} && cat <&3`] };
    const { api } = await startInProcess(makeHome());
    const session = await Session.create(api);

    await session.send([call('run_command', reach), call('run_command', { ...reach, network: true })].join('\n'));
    await session.approveAll();
    expect(connections).toBe(0);
    expect(await session.send(call('run_command_with_network', reach))).toMatchObject({ status: 'waiting_approval' });
    await session.decideNext('approve');
    expect(connections).toBe(1);

    await session.send([call('run_command_with_network', reach), call('run_command_with_network', reach)].join('\n'));
    await session.decideNext('deny');
    expect(connections).toBe(1);
    await session.decideNext('approve');
    expect(connections).toBe(2);
    expect(await session.results()).toEqual([
      { status: 'error', output: expect.stringContaining('Connection refused') },
      { status: 'error', output: expect.stringMatching(/^Not run: .*network/s) },
      { status: 'ok', output: 'exit code 0\nstdout:\nreached the host\nstderr:\n' },
      { status: 'denied', output: 'The user denied this call.' },
      { status: 'ok', output: 'exit code 0\nstdout:\nreached the host\nstderr:\n' },
    ]);
  });

  it('keeps files outside the workspace hidden from a command with network access', async ({ expect }) => {
    const { results } = await approved(makeHome(), call('run_command_with_network', { program: 'ls', args: ['-A', '..'] }));
    expect(results).toEqual([{ status: 'ok', output: 'exit code 0\nstdout:\nworkspace\n\nstderr:\n' }]);
  });

  it('shows a command no process but its own', async ({ expect }) => {
    const { results } = await approved(makeHome(), command(`kill -0 ${process.pid}`), command('cat /proc/[0-9]*/cmdline | tr "\\0" " "'));
    expect(results[0]).toMatchObject({ status: 'error', output: expect.stringContaining('No such process') });
    expect(results[1]?.output).not.toMatch(/node|vitest/);
  });

  it('gives the environment of a call only to the program inside', async ({ expect }) => {
    const home = makeHome();
    const env = { LD_PRELOAD: home.file('evil.so'), LD_DEBUG: 'files', LD_DEBUG_OUTPUT: home.file('loader') };
    const smuggled = { NAME: `x\0--bind\0/\0/mnt` };
    const { results } = await approved(home, call('run_command', { program: 'env', env }), call('run_command', { program: 'ls', args: ['/mnt'], env: smuggled }));
    expect(results[0]?.output).toContain(`LD_PRELOAD=${env.LD_PRELOAD}`);
    const traces = readdirSync(home.workspace).filter((file) => file.startsWith('loader.'));
    expect(traces).toHaveLength(1);
    expect(home.read(traces[0] ?? '')).not.toContain('bwrap');
    expect(results[1]).toEqual({ status: 'error', output: 'a path or an environment variable contains a null character' });
  });

  it('passes a path in an argument through unchanged', async ({ expect }) => {
    const { results } = await approved(makeHome(), call('run_command', { program: 'echo', args: ['~/x', '/etc/hostname', '../up', '--file=/a b'] }));
    expect(results).toEqual([{ status: 'ok', output: 'exit code 0\nstdout:\n~/x /etc/hostname ../up --file=/a b\n\nstderr:\n' }]);
  });
});

describe.concurrent('commands', () => {
  it('kills everything a command started when it times out, including children in their own session', async ({ expect }) => {
    const limit = WINDOWS ? 12_000 : 3_000;
    const home = makeHome({ commandTimeoutMs: limit });
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    const nap = uniqueNap();
    await session.post(shell({ ...sleepTwice(nap), sh: `sleep ${nap} & env -i setsid sleep ${nap} & wait` }));
    await session.settled();
    // The first PowerShell on a machine can take 20 s. Start one now, so the lookup below ends while the command still runs.
    await sleepers(nap);
    const finished = session.approveAll();
    await until('both children to start', async () => (await sleepers(nap)).length === 2);
    await finished;
    expect((await session.results())[0]).toMatchObject({ status: 'error', output: expect.stringMatching(new RegExp(`^killed after ${limit} ms`)) });
    await until('the children to be gone', async () => (await processesNaming(nap)).length === 0, withLookup(3_000));
  });

  it('kills background children when a command exits', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    const nap = uniqueNap();
    await session.post(shell({
      sh: `sleep ${nap} & env -i setsid sleep ${nap} & until [ -e go ]; do sleep 0.05; done`,
      js: `${sleepTwice(nap).js} setInterval(() => fs.existsSync('go') && process.exit(), 50);`,
    }));
    await session.settled();
    const finished = session.approveAll();
    await until('both children to start', async () => (await sleepers(nap)).length === 2);
    writeFileSync(home.file('go'), '');
    await finished;
    expect((await session.results())[0]).toMatchObject({ status: 'ok' });
    await until('the children to be gone', async () => (await processesNaming(nap)).length === 0, withLookup(3_000));
  });

  it('caps stdout and stderr separately and keeps the exit code', async ({ expect }) => {
    const home = makeHome({ outputLimitBytes: 1_000 });
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    await session.post(shell({ sh: 'yes a | head -c 5000000; echo short >&2; exit 3', js: "process.stdout.write('a\\n'.repeat(2_500_000)); console.error('short'); process.exitCode = 3;" }));
    await session.approveAll();
    const [result] = await session.results();
    expect(result?.status).toBe('error');
    expect(result?.output).toMatch(/^exit code 3\nstdout:\n[a\n]{987}\n\[output cut\]\nstderr:\nshort\n$/);
  });

  it('keeps commands of two sessions apart when the model repeats a call ID', async ({ expect }) => {
    class SameId extends FakeProvider {
      override async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
        const reply = await super.complete(request, signal);
        return { ...reply, content: reply.content.map((block) => (isToolUse(block) ? { ...block, id: 'toolu_same' } : block)) };
      }
    }
    const home = makeHome();
    const { api } = await startInProcess(home, new SameId());
    const [slow, fast] = [await Session.create(api), await Session.create(api)];
    await slow.send(shell({ sh: 'touch started; sleep 1; echo survived', js: "fs.writeFileSync('started', ''); setTimeout(() => console.log('survived'), 1_000);" }));
    await fast.send(shell({ sh: 'true', js: '' }));
    const running = slow.decideNext('approve');
    await until('the slow command to start', () => home.read('started') !== null);
    await fast.decideNext('approve');
    await running;
    expect(await slow.results()).toMatchObject([{ status: 'ok', output: expect.stringContaining('survived') }]);
  });

  it('cuts output between characters, at a limit counted in bytes', async ({ expect }) => {
    const home = makeHome({ outputLimitBytes: 100 });
    const { api } = await startInProcess(home);
    writeFileSync(home.file('wide.txt'), `x${'\u20ac'.repeat(100)}`);
    const session = await Session.create(api);
    await session.send(call('read_file', { path: 'wide.txt' }));
    expect(await session.results()).toEqual([{ status: 'ok', output: `x${'\u20ac'.repeat(28)}\n[output cut]` }]);
  });

  it('counts the cut mark in the limit, for results and for errors', async ({ expect }) => {
    const home = makeHome({ outputLimitBytes: 16 });
    const { api } = await startInProcess(home);
    writeFileSync(home.file('long.txt'), 'x'.repeat(100));
    const session = await Session.create(api);
    await session.send([call('read_file', { path: 'long.txt' }), call('read_file', { path: 'missing.txt' })].join('\n'));
    const results = await session.results();
    expect(results.map(({ status }) => status)).toEqual(['ok', 'error']);
    for (const { output } of results) {
      expect(output).toMatch(/^.{3}\n\[output cut\]$/);
      expect(Buffer.byteLength(output)).toBe(16);
    }
  });

  it('reports a program that does not exist', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    await session.post(call('run_command', { program: 'no-such-program' }));
    expect(await session.approveAll()).toMatchObject({ status: 'idle' });
    expect((await session.results())[0]).toMatchObject({ status: 'error', output: expect.stringContaining('no-such-program: not found') });
  });
});
