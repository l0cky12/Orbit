import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { call, isAlive, makeHome, Session, shell, startInProcess, until } from './helpers.js';

describe.concurrent('workspace confinement', () => {
  it('refuses paths that leave the workspace, before anyone is asked to approve them', async ({ expect }) => {
    const home = makeHome();
    mkdirSync(home.workspace);
    const outside = mkdtempSync(join(home.path, 'outside-'));
    writeFileSync(join(outside, 'private.txt'), 'private');
    symlinkSync(outside, home.file('linked-dir'));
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
      shell('cat < ../token'),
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

  it('allows ordinary paths, links inside the workspace and URLs', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    writeFileSync(home.file('real.txt'), 'real');
    symlinkSync('real.txt', home.file('alias.txt'));
    const session = await Session.create(api);
    await session.post([call('read_file', { path: 'alias.txt' }), call('run_command', { program: 'echo', args: ['https://example.com/a/b', './real.txt', '-n', home.file('real.txt')] })].join('\n'));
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
    expect(result?.output).toMatch(/^exit code 3\nstdout:\n[a\n]{1000}\n\[output cut\]\nstderr:\nshort\n$/);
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
