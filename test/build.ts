import { execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

export default function build(project: TestProject) {
  execSync('npm run --silent build', { stdio: 'inherit' });
  if (process.platform !== 'win32') return;

  // Chrome needs a real Windows profile, but skill discovery must not read the user's .agents folder.
  const profile = mkdtempSync(join(tmpdir(), 'skydocked-test-profile-'));
  for (const folder of ['Local', 'Roaming']) mkdirSync(join(profile, 'AppData', folder), { recursive: true });
  project.config.env.USERPROFILE = profile;
  return () => rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
