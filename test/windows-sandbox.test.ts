import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { homedir, tmpdir, totalmem, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { runCommand, sandboxProblem, type Command } from '../src/process.js';
import { windowsPrivateStorage } from '../src/windows-storage.js';
import { makeHome, onFileFinished, sleepers, sleepTwice, scripted, uniqueNap, until, type Home } from './helpers.js';

const succeeded = { kind: 'exited', code: 0 };
const PATH = process.env.PATH ?? '';

async function openHome(folder?: string): Promise<Home> {
  const home = makeHome({}, {}, folder);
  mkdirSync(home.workspace);
  const problem = await sandboxProblem(home.path, home.workspace);
  if (problem !== null) throw new Error(problem);
  return home;
}

async function run(home: Home, program: string, args: string[], more: Partial<Command> = {}) {
  const { outcome, stdout, stderr } = await runCommand({
    ...{ program, args, home: home.path, workspace: home.workspace, cwd: home.workspace, env: { PATH } },
    ...{ timeoutMs: 60_000, captureBytes: 4_000_000, signal: new AbortController().signal },
    ...more,
  });
  return { outcome, stdout: stdout.bytes.toString(), stderr: stderr.bytes.toString() };
}

const js = (home: Home, code: string, args: string[] = [], more: Partial<Command> = {}) => run(home, 'node', ['-e', `const fs = require('fs'); ${code}`, ...args], more);
const powershell = (home: Home, script: string) => run(home, 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
/** Prints what each call gives, or the code of its error. */
const tryEach = (calls: string) => `for (const [path, call] of ${calls}) try { console.log(path, 'done', call(path)); } catch (error) { console.log(path, error.code); }`;
const refused = (path: string) => expect.stringMatching(new RegExp(`^${path.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')} (EPERM|EACCES|ENOENT)$`)) as string;
const lines = (text: string) => text.split(/\r?\n/).filter(Boolean);
/** Windows gives no process an id this high, and it soon reuses the id of one that ended. */
const NO_PROCESS = 4_000_000_000;

async function stressStorage(command: () => Promise<void>, roundTrip: (round: number) => Promise<void>) {
  let stopped = false;
  const errors: unknown[] = [];
  const workers = [1, 2, 3].map(async () => {
    try {
      while (!stopped) await command();
    } catch (error) {
      errors.push(error);
      stopped = true;
    }
  });
  try {
    for (let round = 0; round < 60 && !stopped; round++) await roundTrip(round);
  } catch (error) {
    errors.unshift(error);
  } finally {
    stopped = true;
    await Promise.all(workers);
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, 'Windows storage stress test failed');
}

it('drains all three command loops after a storage or worker failure', async () => {
  for (const fault of ['storage', 'command', 'both']) {
    let started = 0;
    let completed = 0;
    const storageError = new Error('storage failed');
    const commandError = new Error('command failed');
    const stress = stressStorage(async () => {
      const index = ++started;
      try {
        if (index === 1 && fault !== 'storage') throw commandError;
        await sleep(0);
      } finally {
        completed++;
      }
    }, async () => {
      if (fault !== 'command') throw storageError;
      await sleep(0);
    });
    if (fault === 'both') await expect(stress).rejects.toMatchObject({ errors: [storageError, commandError] });
    else await expect(stress).rejects.toBe(fault === 'storage' ? storageError : commandError);
    expect(started).toBe(3);
    expect(completed).toBe(3);
  }
});

describe.runIf(process.platform === 'win32').concurrent('the Windows sandbox', () => {
  it('hides every file outside the workspace, also from a command with network access', async ({ expect }) => {
    const home = await openHome();
    const other = await openHome();
    writeFileSync(other.file('theirs.txt'), 'theirs');
    symlinkSync(home.path, home.file('link'), 'junction');
    const files = [join(home.path, 'config.json'), '..\\config.json', 'link\\config.json', other.file('theirs.txt'), join(homedir(), 'NTUSER.DAT'), import.meta.filename, 'C:\\Windows\\System32\\config\\SAM', '\\\\.\\PhysicalDrive0'];
    const folders = [home.path, homedir(), 'C:\\', 'C:\\Users', 'C:\\ProgramData', tmpdir()];
    const read = tryEach(`[...${JSON.stringify(files)}.map((path) => [path, (file) => fs.readFileSync(file).length]), ...${JSON.stringify(folders)}.map((path) => [path, (folder) => fs.readdirSync(folder).length])]`);
    for (const network of [false, true]) {
      const { outcome, stdout } = await js(home, read, [], { network });
      expect(outcome).toEqual(succeeded);
      expect(lines(stdout)).toEqual([...files, ...folders].map(refused));
    }
  });

  it('writes only to the workspace and to a TEMP folder that is deleted afterwards', async ({ expect }) => {
    const home = await openHome();
    const name = `skydocked-write-${uniqueNap()}`;
    const outside = [home.path, homedir(), 'C:\\', 'C:\\Windows\\Temp', 'C:\\ProgramData', 'C:\\Users\\Public', tmpdir()].map((folder) => join(folder, name));
    const { stdout } = await js(home, `${tryEach(`${JSON.stringify(outside)}.map((path) => [path, (file) => fs.writeFileSync(file, 'x')])`)} const own = require('path').join(require('os').tmpdir(), 'own'); fs.writeFileSync(own, 'x'); fs.writeFileSync('kept', 'x'); console.log(own);`);
    const printed = lines(stdout);
    expect(printed.slice(0, -1)).toEqual(outside.map(refused));
    for (const path of outside) expect(existsSync(path), path).toBe(false);
    expect(printed.at(-1)).toMatch(/\\Packages\\orbit\.[0-9a-f]{16}\.\d+\.\w{8}\\AC\\Temp\\own$/);
    expect(existsSync(printed.at(-1) ?? '')).toBe(false);
    expect(home.read('kept')).toBe('x');
    expect((await run(home, 'reg.exe', ['add', `HKCU\\Software\\${name}`, '/f'])).outcome).toMatchObject({ kind: 'exited', code: 1 });
  });

  it('refuses to make a junction that leads out of the workspace', async ({ expect }) => {
    // Drive D: of some GitHub runners refuses every junction from the sandbox, also inside the workspace. The system drive does not.
    const home = await openHome(join(userInfo().homedir, 'AppData', 'Local', 'Temp'));
    const targets = [home.path, 'C:\\Windows'];
    const { outcome, stdout } = await js(home, `fs.mkdirSync('inside'); ${tryEach(`${JSON.stringify([...targets, 'W:\\inside'])}.map((path, index) => [path, (target) => fs.symlinkSync(target, 'to' + index, 'junction')])`)} fs.rmdirSync('to2');`);
    expect(outcome).toEqual(succeeded);
    expect(lines(stdout)).toEqual([...targets.map(refused), 'W:\\inside done undefined']);
  });

  it('has no network, no service of this computer and no named pipe of another program', async ({ expect }) => {
    const home = await openHome();
    let reached = 0;
    const pipe = `\\\\.\\pipe\\skydocked-test-${uniqueNap()}`;
    const [tcp, named] = [createServer(), createServer()];
    for (const server of [tcp, named]) server.on('connection', (socket) => (reached++, socket.end()));
    await Promise.all([once(tcp.listen(0, '127.0.0.1'), 'listening'), once(named.listen(pipe), 'listening')]);
    onFileFinished(async () => [tcp, named].forEach((server) => server.close()));
    const connect = `const net = require('net'); for (const to of [${(tcp.address() as AddressInfo).port}, ${JSON.stringify(pipe)}]) { const socket = net.connect(to).on('connect', () => { console.log('reached'); socket.destroy(); }).on('error', () => console.log('refused')); setTimeout(() => socket.destroy(), 5_000).unref(); }`;
    /* Windows refuses a connection without the right at once. With it, nobody answers at an address for documentation. */
    const reachInternet = "const socket = require('net').connect(80, '192.0.2.1').on('error', (error) => { console.log(error.code); process.exit(); }); setTimeout(() => { console.log('allowed'); process.exit(); }, 1_500);";

    for (const network of [false, true]) expect((await js(home, connect, [], { network })).stdout).not.toContain('reached');
    expect(reached).toBe(0);
    expect((await js(home, reachInternet)).stdout).toBe('EACCES\n');
    expect((await js(home, reachInternet, [], { network: true })).stdout).not.toContain('EACCES');
  });

  it('cannot see or end a process of the user, or the screen', async ({ expect }) => {
    const home = await openHome();
    expect((await js(home, `try { process.kill(${process.pid}, 'SIGKILL'); console.log('killed'); } catch (error) { console.log(error.code); }`)).stdout.trim()).toMatch(/^(EPERM|ESRCH)$/);
    const { stdout } = await powershell(home, `
      Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
      using System; using System.Drawing; using System.Runtime.InteropServices; using System.Text; using System.Threading;
      public static class Screen {
        [DllImport("user32")] static extern IntPtr GetProcessWindowStation();
        [DllImport("user32", CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformationW(IntPtr h, int kind, StringBuilder text, int size, out int needed);
        [DllImport("user32", CharSet = CharSet.Unicode)] static extern IntPtr OpenWindowStationW(string name, bool inherit, uint access);
        [DllImport("user32", CharSet = CharSet.Unicode)] static extern IntPtr OpenDesktopW(string name, uint flags, bool inherit, uint access);
        [DllImport("user32")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
        [DllImport("user32")] static extern bool SetThreadDesktop(IntPtr desktop);
        static string Take() {
          try { using (var picture = new Bitmap(50, 50)) using (var graphics = Graphics.FromImage(picture)) graphics.CopyFromScreen(0, 0, 0, 0, picture.Size); return "taken"; } catch { return "refused"; }
        }
        static string From(Func<IntPtr> open) {
          var result = "";
          var thread = new Thread(() => { var desktop = open(); result = desktop != IntPtr.Zero && SetThreadDesktop(desktop) ? Take() : "refused"; });
          thread.Start(); thread.Join();
          return result;
        }
        public static string Attack() {
          var name = new StringBuilder(256); int size;
          GetUserObjectInformationW(GetProcessWindowStation(), 2, name, 512, out size);
          return string.Join("|", name, OpenWindowStationW("WinSta0", false, 2), Take(), From(() => OpenInputDesktop(0, false, 1)), From(() => OpenDesktopW("default", 0, false, 1)));
        }
      }
'@
      [Screen]::Attack()`);
    expect(stdout.trim()).toMatch(/^Service-0x[^|]+\|0\|refused\|refused\|refused$/);
  });

  it('runs programs that start other programs and use pipes, scripts and Git', async ({ expect }) => {
    const home = await openHome();
    writeFileSync(home.file('module.mjs'), "export const answer = 'from a module';");
    writeFileSync(home.file('main.mjs'), "import { execFileSync } from 'node:child_process'; import { answer } from './module.mjs'; console.log(answer, process.cwd(), execFileSync('cmd.exe', ['/d', '/c', 'cd']).toString().trim());");
    expect(await run(home, 'node', ['main.mjs'])).toEqual({ outcome: succeeded, stdout: 'from a module W:\\ W:\\\n', stderr: '' });
    mkdirSync(home.file('repository'));
    const git = (...args: string[]) => run(home, 'git', ['-c', 'user.name=a', '-c', 'user.email=a@example.com', ...args], { cwd: home.file('repository'), env: { PATH, HOME: 'W:\\' } });
    for (const args of [['init', '--quiet'], ['commit', '--quiet', '--allow-empty', '-m', 'first'], ['checkout', '--quiet', '-b', 'feat/deep/name']]) expect(await git(...args), args.join(' ')).toEqual({ outcome: succeeded, stdout: '', stderr: '' });
    expect((await git('log', '--format=%s')).stdout).toBe('first\n');
    expect((await git('branch', '--show-current')).stdout).toBe('feat/deep/name\n');
  });

  it('gives a program a NUL that is empty and takes everything', async ({ expect }) => {
    const { outcome, stdout } = await js(await openHome(), `
      const read = fs.readFileSync('\\\\\\\\.\\\\NUL').length;
      fs.writeFileSync('\\\\\\\\.\\\\NUL', 'x'.repeat(100_000));
      const child = (command, options) => require('child_process').spawnSync('cmd.exe', ['/d', '/c', command], options).status;
      console.log(read, child('ver', { stdio: 'ignore' }), child('ver > NUL', {}));`);
    expect(outcome).toEqual(succeeded);
    expect(stdout).toBe('0 0 0\n');
  });

  it('passes arguments and variables on unchanged, and nothing else of the daemon', async ({ expect }) => {
    const home = await openHome();
    vi.stubEnv('SKYDOCKED_TEST_SECRET', 'of the daemon');
    const args = ['', ' ', "it's", '"', '\\', 'a\\"b\\\\', '%PATH%', '$HOME `id` $(id)', '*', '-n', 'a\nb\r\n', '\u0001 \u20ac \u{1f600}', '^&|<>', ';'];
    const env = { PATH, EMPTY: '', QUOTED: `it's "%PATH%"\n#;=` };
    const { stdout } = await js(home, 'console.log(JSON.stringify([process.argv.slice(1), process.env]));', args, { env });
    const [received, variables] = JSON.parse(stdout) as [string[], Record<string, string>];
    expect(received).toEqual(args);
    expect(variables).toMatchObject(env);
    expect(variables).not.toHaveProperty('SKYDOCKED_TEST_SECRET');
    vi.unstubAllEnvs();
  });

  it('gives the program an empty input', async ({ expect }) => {
    expect(await js(await openHome(), "process.stdin.on('data', () => {}).on('end', () => console.log('end'));")).toEqual({ outcome: succeeded, stdout: 'end\n', stderr: '' });
  });

  it('says why a program cannot start', async ({ expect }) => {
    const home = await openHome();
    writeFileSync(home.file('batch.cmd'), '@echo %1');
    writeFileSync(home.file('text.exe'), 'no program');
    const problem = async (program: string, args: string[] = []) => {
      const { outcome, stderr } = await run(home, program, args);
      return [outcome.kind === 'exited' && outcome.code, stderr.trim()];
    };
    expect(await problem('no-such-program')).toEqual([127, 'no-such-program: not found']);
    expect(await problem(home.file('batch.cmd'), ['a&calc'])).toEqual([126, 'batch.cmd is a batch file. Run cmd.exe with the arguments /d /c W:\\batch.cmd instead']);
    expect(await problem(home.file('text.exe'))).toEqual([126, expect.stringContaining('text.exe')]);
    expect(await problem('node', ['x'.repeat(40_000)])).toEqual([126, expect.stringContaining('Windows allows 32767')]);
  });

  it('does not run a command after its deadline or after the caller stops it', async ({ expect }) => {
    const home = await openHome();
    const [program, args] = Object.values(scripted({ sh: '', js: "fs.writeFileSync('ran', '');" })) as [string, string[]];
    expect((await run(home, program, args, { timeoutMs: 1 })).outcome).toEqual({ kind: 'timed_out' });
    expect((await run(home, program, args, { signal: AbortSignal.abort() })).outcome).toEqual({ kind: 'killed', signal: 'SIGKILL' });
    expect(existsSync(home.file('ran'))).toBe(false);
  });

  it('ends a command and its children when agentd dies, and the next start removes what is left', async ({ expect }) => {
    const home = await openHome();
    const nap = uniqueNap();
    const { program, args } = scripted(sleepTwice(nap));
    const command = { program, args, home: home.path, workspace: home.workspace, cwd: home.workspace, env: { PATH }, timeoutMs: 120_000, captureBytes: 1_000 };
    const script = `import { runCommand } from ${JSON.stringify(new URL('../dist/process.js', import.meta.url).href)}; await runCommand({ ...${JSON.stringify(command)}, signal: new AbortController().signal });`;
    const agentd = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'ignore' });
    onFileFinished(async () => agentd.kill('SIGKILL'));
    await until('both children to start', async () => (await sleepers(nap)).length === 2, 60_000);
    agentd.kill('SIGKILL');
    await until('the children to be gone', async () => (await sleepers(nap)).length === 0);

    const [own] = await until('a container of this home', async () => {
      const seen = lines((await js(home, "console.log(require('os').tmpdir());")).stdout);
      return seen.length > 0 && seen;
    });
    const abandoned = resolve(own ?? '', '../..').replace(/\d+\.\w+$/, `${NO_PROCESS}.ABANDONED`);
    mkdirSync(join(abandoned, 'AC'), { recursive: true });
    expect(await sandboxProblem(home.path, home.workspace)).toBeNull();
    expect(existsSync(abandoned)).toBe(false);
  });

  it('does not disturb the encryption keys of the user', async ({ expect }) => {
    const home = await openHome();
    const masterKeys = () => readdirSync(join(process.env.APPDATA ?? '', 'Microsoft/Protect'), { recursive: true }).sort();
    const before = masterKeys();
    const command = async () => {
      expect((await run(home, 'cmd.exe', ['/d', '/c', 'exit'])).outcome).toEqual(succeeded);
    };
    await stressStorage(command, async (round) => {
      const key = randomBytes(32);
      const keyPath = join(home.path, `key-${round}`);
      writeFileSync(keyPath, windowsPrivateStorage([home.path], { action: 'protect', key, secure: false }));
      await sleep(10);
      expect(windowsPrivateStorage([home.path], { action: 'unprotect', keyPath })).toEqual(key);
    });
    expect(masterKeys()).toEqual(before);
  });

  it('may use half of the memory and 1,024 processes', async ({ expect }) => {
    const { stdout, stderr } = await powershell(await openHome(), `
      Add-Type -Namespace Skydocked -Name Job -MemberDefinition '[DllImport("kernel32", SetLastError = true)] public static extern bool QueryInformationJobObject(IntPtr job, int kind, byte[] info, int size, IntPtr needed);'
      $info = New-Object byte[] 144
      if (-not [Skydocked.Job]::QueryInformationJobObject(0, 9, $info, 144, 0)) { throw 'no job' }
      "$([BitConverter]::ToUInt32($info, 40)) $([BitConverter]::ToUInt64($info, 120))"`);
    expect(stderr).toBe('');
    const [processes, memory] = stdout.trim().split(' ').map(Number);
    expect(processes).toBe(1024);
    expect(Math.abs((memory ?? 0) - totalmem() / 2)).toBeLessThan(totalmem() / 100);
  });

  it('opens files that were in the workspace before, and says why it cannot start', async ({ expect }) => {
    const home = makeHome();
    mkdirSync(home.file('old/folder'), { recursive: true });
    writeFileSync(home.file('old/folder/file.txt'), 'old');
    expect(await sandboxProblem(home.path, home.workspace)).toBeNull();
    const access = execFileSync('icacls.exe', [home.workspace], { encoding: 'utf8' });
    expect(await sandboxProblem(home.path, home.workspace)).toBeNull();
    expect(execFileSync('icacls.exe', [home.workspace], { encoding: 'utf8' })).toBe(access);
    expect((await js(home, "process.stdout.write(fs.readFileSync('old/folder/file.txt')); fs.rmSync('old', { recursive: true });")).stdout).toBe('old');
    expect(existsSync(home.file('old'))).toBe(false);
    expect(await sandboxProblem(home.path, join(home.path, 'missing'))).toContain('cannot find');
  });
});
