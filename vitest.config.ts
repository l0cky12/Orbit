import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['test/build.ts'],
    include: ['test/**/*.test.ts', 'app/test/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    maxConcurrency: 8,
    env: {
      HOME: '/nonexistent/home',
      // No test may read or write the keyring of the person who runs it.
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent/orbit-tests',
    },
    ...(availableParallelism() > 8 && { maxWorkers: 4 }),
  },
});
