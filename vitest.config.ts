import { statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

// Starting a program takes several times longer on Windows, and most tests start a few.
const WINDOWS = process.platform === 'win32';
const home = resolve('/nonexistent/home');

// Vitest gives each shard the same number of files, which left one shard with 1.7 times the work.
// Larger files take longer, so deal the largest first, each to the shard with the least so far.
class BalancedShards extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard!;
    const shards = Array.from({ length: count }, () => ({ bytes: 0, files: [] as TestSpecification[] }));
    const sized = files.map((file) => ({ file, bytes: statSync(file.moduleId).size }));
    sized.sort((a, b) => b.bytes - a.bytes || (a.file.moduleId < b.file.moduleId ? -1 : 1));
    for (const { file, bytes } of sized) {
      const least = shards.reduce((a, b) => (b.bytes < a.bytes ? b : a));
      least.bytes += bytes;
      least.files.push(file);
    }
    return shards[index - 1]!.files;
  }
}

export default defineConfig({
  test: {
    sequence: { sequencer: BalancedShards },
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
