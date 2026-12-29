import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// Starting a program takes several times longer on Windows, and most tests start a few.
const WINDOWS = process.platform === 'win32';
const home = resolve('/nonexistent/home');

export default defineConfig({
  test: {
    globalSetup: ['test/build.ts'],
    include: ['test/**/*.test.ts', 'app/test/**/*.test.ts'],
    testTimeout: WINDOWS ? 120_000 : 60_000,
    hookTimeout: WINDOWS ? 120_000 : 60_000,
    maxConcurrency: WINDOWS ? 3 : 8,
    env: {
      // Skill discovery uses USERPROFILE on Windows and honors provider-specific overrides.
      HOME: home,
      ...(WINDOWS && { USERPROFILE: home }),
      CLAUDE_CONFIG_DIR: join(home, '.claude'),
      CODEX_HOME: join(home, '.codex'),
      GROK_HOME: join(home, '.grok'),
      OPENCODE_CONFIG_DIR: join(home, '.config', 'opencode'),
      XDG_CONFIG_HOME: join(home, '.config'),
      // No test may read or write the keyring of the person who runs it.
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent/orbit-tests',
    },
    ...(availableParallelism() > 8 && { maxWorkers: 4 }),
  },
});
