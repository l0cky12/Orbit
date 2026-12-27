import { rmSync, writeFileSync } from 'node:fs';

const file = new URL('../dist/mcp/github-app.json', import.meta.url);
rmSync(file, { force: true });
if (process.env.ORBIT_GITHUB_BROKER?.trim() || process.env.ORBIT_GITHUB_APP_SLUG?.trim()) {
  const { githubApp } = await import('../dist/mcp/github-app.js');
  const app = githubApp();
  if (!app) throw new Error('Set ORBIT_GITHUB_BROKER to an HTTPS origin and ORBIT_GITHUB_APP_SLUG to the GitHub App slug.');
  writeFileSync(file, JSON.stringify(app), { flag: 'wx' });
}
