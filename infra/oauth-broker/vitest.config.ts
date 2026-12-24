import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.toml' } })],
  // Not test/*.test.ts, because knip in the repo root claims those names and then reports this package's dependencies.
  test: { include: ['tests/*.spec.ts'] },
});
