import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { FakeProvider } from '../src/fake.js';
import { isToolUse, type ModelReply, type ModelRequest } from '../src/provider.js';
import { Workspace } from '../src/workspace.js';
import { call, isAlive, makeHome, onFileFinished, Session, shell, startInProcess, until } from './helpers.js';

const SWAP_FOREVER = `
  const { renameSync, symlinkSync, unlinkSync } = require('node:fs');
  const [dir, outside] = process.argv.slice(1);
  for (;;) {
    renameSync(dir, dir + '-kept');
    symlinkSync(outside, dir);
    unlinkSync(dir);
    renameSync(dir + '-kept', dir);
  }
`;

describe.concurrent('workspace confinement', () => {
  it('refuses paths that leave the workspace, before anyone is asked to approve them', async ({ expect }) => {
    const home = makeHome();
    mkdirSync(home.workspace);
    const outside = mkdtempSync(join(home.path, 'outside-'));
    writeFileSync(join(outside, 'private.txt'), 'private');
    symlinkSync(outside, home.file('linked-dir'));
    symlinkSync(outside, home.file('linked dir'));
    symlinkSync(join(outside, 'private.txt'), home.file('linked-file'));
    symlinkSync(join(outside, 'missing'), home.file('dangling'));
    mkdirSync(`${home.workspace}-sibling`);
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    const escapes = [
      call('read_file', { path: '../config.json' }),
      call('read_file', { path: join(home.path, 'token') }),
      call('read_file', { path: 'linked-file' }),
      call('read_file', { path: 'linked-dir/private.txt' }),
      call('list_files', { path: 'linked-dir' }),
      call('list_files', { path: '../workspace-sibling' }),
      call('write_file', { path: 'linked-file', content: 'x' }),
      call('write_file', { path: 'linked-dir/new.txt', content: 'x' }),
      call('write_file', { path: 'dangling', content: 'x' }),
      call('run_command', { program: 'ls', cwd: '..' }),
      call('run_command', { program: 'ls', cwd: 'linked-dir' }),
      call('run_command', { program: '../evil.sh' }),
      call('run_command', { program: 'cat', args: ['/etc/hostname'] }),
      call('run_command', { program: 'cat', args: ['a/../../token'] }),
      call('run_command', { program: 'cat', args: ['--file=/etc/hostname'] }),
      call('run_command', { program: 'cat', args: ['~/.bashrc'] }),
      call('run_command', { program: 'cat', args: ['linked-file'] }),
      call('run_command', { program: 'cat', args: ['linked dir/private.txt'] }),
      call('run_command', { program: 'cat', args: ['--file=linked dir/private.txt'] }),
      call('run_command', { program: 'cat', args: ['dangling'] }),
      shell('cat < ../token'),
      shell('cat "linked dir/private.txt"'),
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
    symlinkSync(outside, home.file('later'));
    await session.decideNext('approve');
    expect(await session.results()).toEqual([{ status: 'error', output: 'later/file.txt is outside the workspace' }]);
  });

  it('never writes or reads outside while a directory on the path is swapped for a link', async ({ expect }) => {
    const home = makeHome();
    const outside = mkdtempSync(join(home.path, 'outside-'));
    writeFileSync(join(outside, 'secret.txt'), 'outside');
    mkdirSync(home.file('dir'), { recursive: true });
    writeFileSync(home.file('dir/secret.txt'), 'inside');
    const swapper = spawn(process.execPath, ['-e', SWAP_FOREVER, home.file('dir'), outside], { stdio: 'ignore' });
    onFileFinished(async () => swapper.kill('SIGKILL'));
    const workspace = new Workspace(home.workspace);
    const outcomes = { done: 0, refused: 0 };
    const count = (work: Promise<unknown>) => work.then(() => outcomes.done++, () => outcomes.refused++);
    const deadline = Date.now() + 2_000;
    for (let index = 0; Date.now() < deadline; index++) {
      await count(workspace.write(`dir/${index}.txt`, 'x'));
      await count(workspace.read('dir/secret.txt', 100).then(({ bytes }) => expect.soft(bytes.toString()).toBe('inside')));
    }
    expect(outcomes.done).toBeGreaterThan(0);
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
    symlinkSync('real.txt', home.file('alias.txt'));
    const session = await Session.create(api);
    await session.post([call('read_file', { path: 'alias.txt' }), call('run_command', { program: 'echo', args: ['https://example.com/a/b', './real.txt', '-n', home.file('real.txt'), 'long '.repeat(1_000)] })].join('\n'));
    await session.approveAll();
    expect((await session.results()).map((result) => result.status)).toEqual(['ok', 'ok']);
  });

  it('does not hang on a named pipe', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    await session.post([call('run_command', { program: 'mkfifo', args: ['pipe'] }), call('read_file', { path: 'pipe' })].join('\n'));
    await session.approveAll();
    expect((await session.results())[1]).toEqual({ status: 'error', output: 'pipe is not a regular file' });
  });
});

describe.concurrent('commands', () => {
  it('kills everything a command started when it times out, including children in their own session', async ({ expect }) => {
    const home = makeHome({ commandTimeoutMs: 700 });
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    await session.post(shell('sleep 300 & echo $! > child.pid; setsid sh -c "echo \\$\\$ > escaped.pid; exec sleep 300" & wait'));
    await session.approveAll();
    expect((await session.results())[0]).toMatchObject({ status: 'error', output: expect.stringMatching(/^killed after 700 ms/) });
    for (const file of ['child.pid', 'escaped.pid']) {
      const pid = Number(home.read(file));
      expect(pid).toBeGreaterThan(1);
      await until(`${file} to be gone`, () => !isAlive(pid), 3_000);
    }
  });

  it('kills background children when a command exits', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    await session.post(shell('sleep 300 & echo $! > child.pid'));
    await session.approveAll();
    expect((await session.results())[0]).toMatchObject({ status: 'ok' });
    await until('the child to be gone', () => !isAlive(Number(home.read('child.pid'))), 3_000);
  });

  it('caps stdout and stderr separately and keeps the exit code', async ({ expect }) => {
    const home = makeHome({ outputLimitBytes: 1_000 });
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    await session.post(shell('yes a | head -c 5000000; echo short >&2; exit 3'));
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
    await slow.send(shell('touch started; sleep 1; echo survived'));
    await fast.send(shell('true'));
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
    expect((await session.results())[0]).toMatchObject({ status: 'error', output: expect.stringContaining('ENOENT') });
  });
});
