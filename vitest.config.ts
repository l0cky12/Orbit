import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['test/build.ts'],
    include: ['test/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Starting a program takes several times longer on Windows, and most tests start a few.
    maxConcurrency: process.platform === 'win32' ? 3 : 8,
    env: {
      HOME: '/nonexistent/home',
      // No test may read or write the keyring of the person who runs it.
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent/orbit-tests',
    },
    ...(availableParallelism() > 8 && { maxWorkers: 4 }),
  },
});
