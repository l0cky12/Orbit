import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { download, type Release } from './download.js';
import { plainEnv, runProcess } from './process.js';

/** Many computers have no Node, and the CLIs come from npm. This npm runs on the Node that comes with Skydocked. */
const VERSION = '11.21.3';
const RELEASE: Release = {
  url: `https://registry.npmjs.org/npm/-/npm-${VERSION}.tgz`,
  sha512: '5Cf+jE+XctbhH/zjOOqXC+ity7eec/Tkk4Ql38tf6w+1htp2wYPHmE4c1R1Es3DY227Ac14+SLrlYJwkBicbTg==',
};
const UNPACK_MS = 60_000;

/** `tar` is part of Windows 10 and later. There, Git can put another tar first on the PATH, which reads C: as the name of a server. */
export const tarProgram = () => (process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar');

export async function unpack(archive: string, folder: string, signal: AbortSignal, timeoutMs = UNPACK_MS): Promise<void> {
  const { outcome, stderr } = await runProcess({
    file: tarProgram(), args: ['-xf', archive, '-C', folder], cwd: folder, env: plainEnv(), inputFd: 0,
    feed: (input) => void input.end(), captureBytes: 65_536, timeoutMs, signal,
  });
  signal.throwIfAborted();
  if (outcome.kind !== 'exited' || outcome.code !== 0) throw new Error(`could not unpack the download: ${stderr.bytes.toString().trim().slice(-300) || outcome.kind}`);
}

/** The script to run with Node. It is downloaded once and kept in the home folder of agentd. */
export async function ownNpm(home: string, signal: AbortSignal, release = RELEASE): Promise<string> {
  const folder = join(home, 'npm', VERSION);
  const script = join(folder, 'package', 'bin', 'npm-cli.js');
  if (existsSync(script)) return script;
  mkdirSync(join(home, 'npm'), { recursive: true, mode: 0o700 });
  const draft = mkdtempSync(join(home, 'npm', 'new-'));
  try {
    const archive = join(draft, 'npm.tgz');
    await download(release, archive, signal);
    await unpack(archive, draft, signal);
    rmSync(archive);
    // A folder with this name lacks the script, so an earlier try was cut short.
    rmSync(folder, { recursive: true, force: true });
    renameSync(draft, folder);
    return script;
  } finally {
    rmSync(draft, { recursive: true, force: true });
  }
}
