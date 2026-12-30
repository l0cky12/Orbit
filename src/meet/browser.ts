import { spawn } from 'node:child_process';
import { hash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { untilAborted } from '../abort.js';
import { browserFlags, desktopEnvironment, launchChromium, type ChromiumOptions } from '../browser/chromium.js';
import { startPublicProxy } from '../browser/proxy.js';
import { isProgram } from '../cli-runner.js';
import { meetFolder } from '../config.js';
import { kill, ownerEnv } from '../process.js';
import { avatarBrowser, bubblewrap, type AvatarCamera, type AvatarSource } from './avatar-video.js';
import { guestWindow, type GuestOptions } from './guest-window.js';
import { openTab, type Join, type MeetTab } from './tab.js';

export type MeetBrowser = {
  readonly guestWindow?: boolean;
  readonly guestElectron?: boolean;
  readonly supportsAvatarVideo?: boolean;
  readonly available: boolean;
  readonly canSignIn: boolean;
  hasProfile(bot: string): boolean;
  signIn(bot: string, signal: AbortSignal): Promise<void>;
  disconnect(bot: string): void;
  open(bot: string, join: Join, signal: AbortSignal): Promise<MeetTab>;
};

const isFull = (program: string) => !basename(program).includes('headless');
const hasDesktop = () => !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);

export async function launchForMeet(options: ChromiumOptions, profile: string, keep: boolean, avatarFrame?: AvatarSource) {
  if (keep && avatarFrame) throw new Error('Avatar video requires a disposable guest profile');
  const isOrdinary = process.platform === 'linux' && isFull(options.program);
  const flags = ['--disable-background-mode', '--lang=en-US', '--deny-permission-prompts', '--autoplay-policy=no-user-gesture-required'];
  // A disposable guest has no Google login. Do not ask the desktop to create a
  // keyring for it. Headless Chrome cannot open a new tab in guest mode.
  if (!keep && isOrdinary) flags.push('--guest', '--password-store=basic');
  let camera: AvatarCamera | undefined;
  const browser = await launchChromium(options, {
    profile, keep, isOrdinary, flags,
    ...(avatarFrame && { isolate: async () => {
      const launch = await avatarBrowser(profile, options.program, options.args, avatarFrame, options.logger);
      camera = launch.camera;
      return launch;
    } }),
  }).catch(error => {
    camera?.close();
    throw error;
  });
  if (camera) void browser.exited.then(() => camera?.close());
  return { ...browser, avatarVideo: !!avatarFrame, camera };
}

/** `program` is asked each time, because a browser can be installed or updated between two calls. */
export function meetBrowser({ program: find, guestProgram, guestElectron, ...options }: Omit<GuestOptions, 'program'> & {
  program(): string | null; guestProgram?: string | undefined;
}): MeetBrowser {
  const { home, args, isAllowed } = options;
  const folder = meetFolder(home);
  const profileOf = (bot: string) => join(folder, 'profiles', hash('sha256', bot));
  const guests = join(folder, 'guests');
  rmSync(guests, { recursive: true, force: true });
  return {
    guestWindow: !!guestProgram, guestElectron: !!guestElectron,
    get supportsAvatarVideo() { return process.platform === 'linux' && isProgram(bubblewrap); },
    get available() { return !!guestProgram || find() !== null; },
    get canSignIn() {
      const program = find();
      return program !== null && isFull(program) && hasDesktop();
    },
    hasProfile: (bot) => existsSync(join(profileOf(bot), 'Local State')),
    disconnect: (bot) => rmSync(profileOf(bot), { recursive: true, force: true, maxRetries: 3 }),
    async signIn(bot, signal) {
      const program = find();
      if (!program) throw new Error('Chrome is not installed.');
      // The user signs in directly in a normal Chrome window. No DevTools pipe or page reader during login.
      const profile = profileOf(bot);
      mkdirSync(profile, { recursive: true, mode: 0o700 });
      const proxy = await startPublicProxy(isAllowed);
      try {
        signal.throwIfAborted();
        const child = spawn(program, [
          ...args, ...browserFlags(profile, proxy.url), '--disable-background-mode', '--lang=en-US',
          'https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fmeet.google.com%2F',
        ], {
          stdio: 'ignore', cwd: profile, detached: true,
          env: { PATH: process.env.PATH, ...desktopEnvironment(), HOME: profile, LANG: 'C.UTF-8', ...ownerEnv(home, 'meet') },
        });
        const stop = () => { if (child.pid) kill(-child.pid); };
        signal.addEventListener('abort', stop, { once: true });
        try {
          await new Promise<void>((resolve, reject) => {
            child.once('error', reject);
            child.once('close', (code) => code === 0 ? resolve() : reject(new Error('The Google sign-in window closed unexpectedly.')));
          });
        } finally {
          signal.removeEventListener('abort', stop);
        }
      } finally {
        proxy.close();
      }
    },
    async open(bot, joinAs, signal) {
      if (!joinAs.signedIn && guestProgram) {
        if (!hasDesktop()) throw new Error('The guest window needs a desktop.');
        return guestWindow({ ...options, program: guestProgram, guestElectron }, guests, joinAs, signal);
      }
      const program = find();
      if (!program) throw new Error('Chrome is not installed.');
      const profile = joinAs.signedIn ? profileOf(bot) : join(guests, hash('sha256', bot));
      const browser = await launchForMeet({ ...options, program }, profile, joinAs.signedIn, joinAs.avatarFrame);
      try {
        signal.throwIfAborted();
        return await untilAborted(signal, openTab(browser, joinAs, signal));
      } catch (error) {
        await browser.close();
        throw error;
      }
    },
  };
}
