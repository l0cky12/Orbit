import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { open, rename, rm, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { untilAborted } from '../abort.js';
import { isProgram } from '../cli-runner.js';
import { browserFolder } from '../config.js';
import { errorMessage, type Logger } from '../logger.js';
import { describeError } from '../log-fields.js';
import { findChromium, launchChromium } from './chromium.js';

/** What a person sees when a Bot has no browser yet. `unsupported` means that only they can install one. */
export type BrowserSetup =
  | { state: 'ready' | 'missing' | 'unsupported' }
  | { state: 'installing'; received: number; total: number }
  | { state: 'failed'; error: string };
type Release = { version: string; file: string; bytes: number; installedBytes: number; sha256: string };
type Options = { home: string; configured: string | undefined; canInstall: boolean; logger: Logger; args: string[] | undefined; source: string | undefined; trialMs?: number };

/** Google's package archive for Chrome on Debian. It has the ordinary Chrome, which Google sign-in accepts. */
const SOURCE = 'https://dl.google.com/linux/chrome/deb/';
const INDEX = 'dists/stable/main/binary-amd64/Packages';
const VERSION = /^\d+(?:\.\d+){3}$/;
const INDEX_MS = 30_000;
const STALLED_MS = 60_000;
const UNPACK_MS = 5 * 60_000;
const TRIAL_MS = 60_000;
const FIRST_CHECK_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;
const SPARE_BYTES = 200_000_000;
const UNPACKERS: Record<string, string> = { 'data.tar.xz': '--xz', 'data.tar.zst': '--zstd', 'data.tar.gz': '--gzip' };

const newestFirst = (a: string, b: string) => b.localeCompare(a, 'en', { numeric: true });

/**
 * The one place that knows which browser Bots use: the path in config.json, then the Chrome that Skydocked
 * downloaded, then one on PATH. A folder named after a version is complete, because it gets that name last.
 */
export class ManagedChrome {
  readonly #options: Options;
  readonly #folder: string;
  readonly #stopping = new AbortController();
  readonly #listeners = new Set<() => void>();
  #setup: Extract<BrowserSetup, { state: 'installing' | 'failed' }> | null = null;
  #work: Promise<void> | null = null;
  #timer: NodeJS.Timeout | undefined;

  constructor(options: Options) {
    this.#options = options;
    this.#folder = browserFolder(options.home);
    // No browser of this daemon runs yet, so only the newest version is needed.
    if (existsSync(this.#folder)) this.#prune(1);
  }

  get canInstall(): boolean {
    return this.#options.canInstall && this.#options.configured === undefined;
  }

  find(preferDesktop = false): string | null {
    const { configured } = this.#options;
    const [version] = configured === undefined ? this.#versions() : [];
    return version ? this.#program(version) : findChromium(configured, preferDesktop);
  }

  view(): BrowserSetup {
    if (this.#setup?.state === 'installing') return this.#setup;
    if (this.find() !== null) return { state: 'ready' };
    return this.#setup ?? { state: this.canInstall ? 'missing' : 'unsupported' };
  }

  onInstalled(run: () => void): void {
    this.#listeners.add(run);
  }

  /** Asking again while it installs changes nothing. */
  install(): BrowserSetup {
    if (this.canInstall && !this.#work && this.find() === null && !this.#stopping.signal.aborted) {
      this.#setup = { state: 'installing', received: 0, total: 0 };
      this.#start((error) => (this.#setup = error === null ? null : { state: 'failed', error }));
    }
    return this.view();
  }

  /** A page or a call that is open keeps its version. The next one starts in the new version. */
  keepUpdated(firstMs = FIRST_CHECK_MS): void {
    this.#timer = setTimeout(() => {
      if (this.canInstall && !this.#work && this.#versions().length > 0) this.#start(() => {});
      this.keepUpdated(DAY_MS);
    }, firstMs).unref();
  }

  async close(): Promise<void> {
    clearTimeout(this.#timer);
    this.#stopping.abort(new Error('Skydocked is closing.'));
    await this.#work;
  }

  #start(done: (error: string | null) => void): void {
    this.#work = this.#fetchNewest()
      .then(
        () => done(null),
        (error: unknown) => {
          this.#options.logger.error('Chrome for Bots could not be installed or updated', describeError(error));
          done(reasonFor(error));
        },
      )
      .finally(() => (this.#work = null));
  }

  async #fetchNewest(): Promise<void> {
    const { logger } = this.#options;
    const release = await this.#newest();
    if (this.#versions().some((version) => newestFirst(version, release.version) <= 0)) return;
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    const { bavail, bsize } = await statfs(this.#folder);
    const needed = release.bytes + release.installedBytes + SPARE_BYTES;
    if (bavail * bsize < needed) throw new Error(`Chrome needs ${Math.ceil(needed / 1_000_000)} MB of free disk space.`);
    const archive = join(this.#folder, 'download.deb');
    const staging = join(this.#folder, 'unpacking');
    try {
      await this.#download(release, archive);
      rmSync(staging, { recursive: true, force: true });
      mkdirSync(staging, { mode: 0o700 });
      await unpack(archive, staging, this.#stopping.signal);
      await rm(archive);
      await this.#tryOut(join(staging, 'chrome'));
      this.#stopping.signal.throwIfAborted();
      const place = join(this.#folder, release.version);
      await rm(place, { recursive: true, force: true });
      await rename(staging, place);
    } finally {
      for (const left of [archive, staging]) await rm(left, { recursive: true, force: true });
    }
    logger.info('Chrome for Bots is installed', { version: release.version });
    for (const run of this.#listeners) run();
    // Updates are a day apart, and a call ends after eight hours, so no call still uses the version before the last one.
    this.#prune(2);
  }

  async #newest(): Promise<Release> {
    const answer = await fetch(this.#address(INDEX), { redirect: 'error', signal: AbortSignal.any([this.#stopping.signal, AbortSignal.timeout(INDEX_MS)]) });
    if (!answer.ok) throw new Error(`Google's download site answered with HTTP ${answer.status}.`);
    return releaseIn(await answer.text());
  }

  async #download({ file, bytes, sha256 }: Release, archive: string): Promise<void> {
    const stalled = new AbortController();
    const watchdog = setTimeout(() => stalled.abort(new Error('The download stopped. Check your internet connection.')), STALLED_MS);
    const signal = AbortSignal.any([this.#stopping.signal, stalled.signal]);
    const show = (received: number) => {
      if (this.#setup?.state === 'installing') this.#setup = { state: 'installing', received, total: bytes };
    };
    try {
      const answer = await fetch(this.#address(file), { redirect: 'error', signal });
      if (!answer.ok || !answer.body) throw new Error(`Google's download site answered with HTTP ${answer.status}.`);
      const sum = createHash('sha256');
      let received = 0;
      const counted = async function* (chunks: AsyncIterable<Uint8Array>) {
        for await (const chunk of chunks) {
          watchdog.refresh();
          received += chunk.length;
          if (received > bytes) break;
          sum.update(chunk);
          show(received);
          yield chunk;
        }
      };
      await pipeline(answer.body, counted, createWriteStream(archive, { mode: 0o600 }), { signal });
      if (received !== bytes || sum.digest('hex') !== sha256) throw new Error('The download was damaged. Try again.');
    } finally {
      clearTimeout(watchdog);
    }
  }

  /** Opens a page with the sandbox on, so a version that cannot run here never replaces one that can. */
  async #tryOut(program: string): Promise<void> {
    const { home, logger, args = [] } = this.#options;
    const profile = join(this.#folder, 'trial-profile');
    const chromium = await launchChromium({ program, args, home, logger, isAllowed: () => false }, { profile, keep: false });
    const openPage = async () => {
      const { targetId } = await chromium.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await chromium.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
      await chromium.send('Runtime.evaluate', { expression: '1' }, sessionId);
    };
    const tooLong = AbortSignal.timeout(this.#options.trialMs ?? TRIAL_MS);
    try {
      await untilAborted(AbortSignal.any([this.#stopping.signal, tooLong]), openPage());
    } catch (error) {
      if (!tooLong.aborted) throw error;
      throw new Error('The browser started but did not open a page in time. Try again.', { cause: error });
    } finally {
      await chromium.close();
    }
  }

  #address = (path: string) => new URL(path, this.#options.source ?? SOURCE);

  #program = (version: string) => join(this.#folder, version, 'chrome');

  #versions(): string[] {
    if (!existsSync(this.#folder)) return [];
    return readdirSync(this.#folder).filter((name) => VERSION.test(name) && isProgram(this.#program(name))).sort(newestFirst);
  }

  #prune(kept: number): void {
    const keep = this.#versions().slice(0, kept);
    for (const name of readdirSync(this.#folder)) {
      if (keep.includes(name)) continue;
      try {
        rmSync(join(this.#folder, name), { recursive: true, force: true });
      } catch (error) {
        this.#options.logger.error('an old browser file could not be removed', describeError(error));
      }
    }
  }
}

/** Reads the newest Chrome from the index of a Debian archive. */
export function releaseIn(index: string): Release {
  const entry = index.split(/\n\n+/).find((text) => /^Package: google-chrome-stable$/m.test(text)) ?? '';
  const field = (name: string) => new RegExp(`^${name}: (.+)$`, 'm').exec(entry)?.[1] ?? '';
  const release = {
    version: field('Version').replace(/-\d+$/, ''), file: field('Filename'), sha256: field('SHA256'),
    bytes: Number(field('Size')), installedBytes: Number(field('Installed-Size')) * 1024,
  };
  const isUsable = VERSION.test(release.version) && /^pool\/(?:[\w+~-][\w.+~-]*\/)*[\w.+~-]+\.deb$/.test(release.file)
    && /^[0-9a-f]{64}$/.test(release.sha256) && release.bytes > 0 && release.installedBytes > 0;
  if (!isUsable) throw new Error("Google's download site no longer lists Chrome in a form that Skydocked can read. Update Skydocked.");
  return release;
}

const AR_MAGIC = '!<arch>\n';
const AR_HEADER = 60;

/** A .deb is an `ar` archive, and the files of the program are in its member data.tar. */
async function programFiles(archive: string): Promise<{ stream: Readable; format: string }> {
  const file = await open(archive);
  try {
    const { buffer: magic } = await file.read(Buffer.alloc(AR_MAGIC.length), 0, AR_MAGIC.length, 0);
    if (magic.toString('latin1') !== AR_MAGIC) throw new Error('The download is not a Debian package.');
    for (let at = AR_MAGIC.length; ;) {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(AR_HEADER), 0, AR_HEADER, at);
      const header = buffer.toString('latin1');
      const size = Number(header.slice(48, 58));
      if (bytesRead < AR_HEADER || !Number.isSafeInteger(size)) throw new Error('The download has no program in it.');
      const format = UNPACKERS[header.slice(0, 16).trim().replace(/\/$/, '')];
      const start = at + AR_HEADER;
      if (format) return { stream: createReadStream(archive, { start, end: start + size - 1 }), format };
      at = start + size + (size % 2);
    }
  } finally {
    await file.close();
  }
}

async function unpack(archive: string, folder: string, stopping: AbortSignal): Promise<void> {
  const { stream, format } = await programFiles(archive);
  const signal = AbortSignal.any([stopping, AbortSignal.timeout(UNPACK_MS)]);
  const tar = spawn('tar', ['--extract', format, '--no-same-owner', '--directory', folder, '--strip-components=4', './opt/google/chrome'], {
    stdio: ['pipe', 'ignore', 'pipe'],
    // An AppImage points LD_LIBRARY_PATH at its own libraries, which are not for the programs of the system.
    env: { PATH: process.env.PATH, LC_ALL: 'C' },
    signal,
  });
  let complaints = '';
  tar.stderr.setEncoding('utf8').on('data', (text: string) => (complaints = (complaints + text).slice(-2_000)));
  const ended = new Promise<number | null>((resolve, reject) => tar.once('error', reject).once('close', resolve));
  const [fed, code] = await Promise.allSettled([pipeline(stream, tar.stdin), ended]);
  stopping.throwIfAborted();
  if (code.status === 'rejected') throw code.reason;
  if (code.value !== 0) throw new Error(`Chrome could not be unpacked: ${complaints.trim()}`);
  if (fed.status === 'rejected') throw fed.reason;
}

/** Chrome and tar say what is wrong in their own words, which do not say what to do. */
function reasonFor(error: unknown): string {
  const message = errorMessage(error);
  if (/\bsandbox/i.test(message)) {
    return 'This system does not let the browser start its sandbox. On Ubuntu, follow "The browser cannot start its sandbox on Ubuntu" in the troubleshooting guide, then try again.';
  }
  const library = /loading shared libraries: ([\w.+-]+)/.exec(message)?.[1];
  if (library) return `This system does not have ${library}, which the browser needs. Install the packages for NSS and ALSA, then try again.`;
  if (/xz.*(?:Cannot exec|No such file|not found)/i.test(message)) return 'Install the xz package (xz-utils on Debian and Ubuntu), then try again.';
  if (message === 'terminated') return 'The download was interrupted. Check your internet connection, then try again.';
  if (message === 'fetch failed') return "Could not reach Google's download site. Check your internet connection, then try again.";
  return message;
}
