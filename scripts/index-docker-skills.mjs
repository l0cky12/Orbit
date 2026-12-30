// npm run build && node scripts/index-docker-skills.mjs /path/to/docker/skills
// v0.3.1 is the last tagged collection with docker-sandboxes-env. Read Git blobs, not the working tree.
import { execFileSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { parseSkill } from '../dist/skills/skill-file.js';

const repository = 'docker/skills';
const revision = '8afc2c6ef4e0ec2ea8e4ba024d0b884ea930b926';
const iconRevision = 'caeee2024f7527d890a29dd1732b62a112f56d0e';
const git = (...args) => execFileSync('git', args, { cwd: process.argv[2] });
const read = (file) => git('show', revision + ':' + file);
const write = (file, data) => writeFileSync(new URL('../' + file, import.meta.url), data);
const skills = [];
const files = {};
for (const path of git('ls-tree', '-r', '--name-only', revision, 'skills/').toString().trim().split('\n')) {
  const [, slug, ...parts] = path.split('/');
  if (!/^docker-[a-z0-9-]+$/.test(slug) || parts.some((part) => !/^[\w-][\w.-]*$/.test(part))) throw new Error('Review ' + path);
  const bytes = read(path);
  if (bytes.length > 32_768 || bytes.includes(0)) throw new Error('Review ' + path);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const sha256 = hash('sha256', bytes);
  const file = parts.join('/');
  if (file === 'SKILL.md') {
    const { name, description } = parseSkill(text);
    if (name !== slug) throw new Error('Review ' + path);
    skills.push({ id: slug.slice('docker-'.length), name, description, sha256 });
  } else (files[slug] ??= {})[file] = sha256;
}
const pack = {
  id: 'docker', name: 'Docker', author: 'Docker', category: 'Developer tools',
  description: 'Skills across Dockerfiles, Compose, Docker Agent, Docker Sandboxes, and safe Docker workflows.',
  source: 'https://github.com/' + repository + '/tree/' + revision, skills,
};
const version = hash('sha256', JSON.stringify({ pack, files }));
const catalog = { repository, packs: [{ ...pack, version }], templates: [] };
write('src/skills/docker.json', JSON.stringify({ revision, catalog, files }, null, 2) + '\n');
write('app/src/core/skills/sample-docker.json', JSON.stringify(catalog, null, 2) + '\n');
write('app/src/assets/marketplace/docker.svg', git('show', iconRevision + ':.claude-plugin/docker.svg'));
write('app/src/assets/marketplace/docker-LICENSE.txt', read('LICENSE'));
// A single complete skill exercises offline CI without checking in the whole archive.
const compose = 'skills/docker-compose-patterns/';
const paths = git('ls-tree', '-r', '--name-only', revision, compose).toString().trim().split('\n');
write('test/docker-compose.fixture.json', JSON.stringify(Object.fromEntries(paths.map((path) => [path.slice(compose.length), read(path).toString()])), null, 2) + '\n');
