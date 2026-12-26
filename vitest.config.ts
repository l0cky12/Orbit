import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['test/build.ts'],
    include: ['test/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    maxConcurrency: 8,
    env: { HOME: '/nonexistent/home' },
    ...(availableParallelism() > 8 && { maxWorkers: 4 }),
  },
});
