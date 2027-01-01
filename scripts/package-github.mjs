import { rmSync, writeFileSync } from 'node:fs';

const file = new URL('../dist/mcp/github-app.json', import.meta.url);
rmSync(file, { force: true });
/** `ORBIT_` is the prefix from before the rename. */
const setting = (name) => process.env[`SKYDOCKED_${name}`] ?? process.env[`ORBIT_${name}`];
if (setting('GITHUB_BROKER')?.trim() || setting('GITHUB_APP_SLUG')?.trim()) {
  const { githubApp } = await import('../dist/mcp/github-app.js');
  const app = githubApp();
  if (!app) throw new Error('Set SKYDOCKED_GITHUB_BROKER to an HTTPS origin and SKYDOCKED_GITHUB_APP_SLUG to the GitHub App slug.');
  writeFileSync(file, JSON.stringify(app), { flag: 'wx' });
}
