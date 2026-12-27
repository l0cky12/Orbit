// Run with the path to a clean https://github.com/obsidianmd/obsidian-skills checkout.
// Read committed blobs so local edits and untracked files cannot enter the bundle.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const git = (...args) => execFileSync('git', args, { cwd: process.argv[2], encoding: 'utf8' });
const revision = git('rev-parse', 'HEAD').trim();
const read = (path) => git('show', revision + ':' + path);
const root = 'plugins/obsidian/skills/';
const skills = {};
for (const path of git('ls-tree', '-r', '--name-only', revision, root).trim().split('\n')) {
  const [slug, ...parts] = path.slice(root.length).split('/');
  if (!/^[a-z0-9-]+$/.test(slug) || !path.endsWith('.md')) throw new Error('Review ' + path);
  (skills[slug] ??= {})[parts.join('/')] = read(path);
}
const bundle = { revision, license: read('LICENSE'), skills };
writeFileSync(new URL('../src/skills/obsidian.json', import.meta.url), JSON.stringify(bundle, null, 2) + '\n');
