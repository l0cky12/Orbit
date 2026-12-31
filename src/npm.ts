import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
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

const MOVE_TRIES = 10;
/** On Windows, a virus scanner can hold new files for a moment. */
export async function moveInto(from: string, to: string): Promise<void> {
  // The folder is not complete, or nobody would download it again.
  rmSync(to, { recursive: true, force: true, maxRetries: MOVE_TRIES });
  for (let i = 1; ; i++) {
    try {
      return renameSync(from, to);
    } catch (error) {
      if (process.platform !== 'win32' || i === MOVE_TRIES) throw error;
      await sleep(200 * i);
    }
  }
}

/** Deletes earlier versions, and what a stop in the middle of a download left. */
export function clearOthers(folder: string, version: string): void {
  for (const name of readdirSync(folder)) if (name !== version) rmSync(join(folder, name), { recursive: true, force: true, maxRetries: 3 });
}

const underWay = new Map<string, Promise<string>>();

/** The script to run with Node. It is downloaded once and kept in the home folder of agentd. Two installs share one download, and a cancelled one does not take it from the other. */
export async function ownNpm(home: string, signal: AbortSignal, release = RELEASE): Promise<string> {
  const known = underWay.get(home) ?? fetchNpm(home, new AbortController().signal, release).finally(() => underWay.delete(home));
  underWay.set(home, known);
  known.catch(() => {});
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason as Error);
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    known.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

async function fetchNpm(home: string, signal: AbortSignal, release: Release): Promise<string> {
  const folder = join(home, 'npm', VERSION);
  const script = join(folder, 'package', 'bin', 'npm-cli.js');
  if (existsSync(script)) return script;
  mkdirSync(join(home, 'npm'), { recursive: true, mode: 0o700 });
  clearOthers(join(home, 'npm'), VERSION);
  const draft = mkdtempSync(join(home, 'npm', 'new-'));
  try {
    const archive = join(draft, 'npm.tgz');
    await download(release, archive, signal);
    await unpack(archive, draft, signal);
    rmSync(archive);
    await moveInto(draft, folder);
    return script;
  } finally {
    rmSync(draft, { recursive: true, force: true });
  }
}
