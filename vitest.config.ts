import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

// Starting a program takes several times longer on Windows, and most tests start a few.
const WINDOWS = process.platform === 'win32';

export default defineConfig({
  test: {
    globalSetup: ['test/build.ts'],
    include: ['test/**/*.test.ts', 'app/test/**/*.test.ts'],
    testTimeout: WINDOWS ? 120_000 : 60_000,
    hookTimeout: WINDOWS ? 120_000 : 60_000,
    maxConcurrency: WINDOWS ? 3 : 8,
    env: {
      HOME: '/nonexistent/home',
      // No test may read or write the keyring of the person who runs it.
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent/orbit-tests',
    },
    ...(availableParallelism() > 8 && { maxWorkers: 4 }),
  },
});
