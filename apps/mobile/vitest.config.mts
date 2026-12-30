import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['test/*.test.{ts,tsx}'] } },
      { test: { name: 'live', include: ['test/live/*.test.ts'], testTimeout: 30_000, hookTimeout: 30_000 } },
    ],
  },
});
