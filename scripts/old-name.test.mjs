import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const RULES = [
  { group: 'C', why: 'Shared links.', names: ['\\borbit://'] },
  { group: 'D', why: 'History.', files: ['CHANGELOG.md'], names: ['.+'] },
];
const ALLOWED = { 'src/link.ts': "open('orbit://run');\n", 'CHANGELOG.md': 'Orbit is out.\n' };

function check(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'old-name-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, body] of Object.entries({ ...files, 'scripts/old-name.json': JSON.stringify([...RULES, { group: 'C', why: 'The check.', files: ['scripts/**'], names: ['.+'] }]) })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  cpSync(fileURLToPath(new URL('./old-name.mjs', import.meta.url)), join(root, 'scripts/old-name.mjs'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  const { status, stderr } = spawnSync(process.execPath, ['--no-warnings', 'scripts/old-name.mjs'], { cwd: root, encoding: 'utf8' });
  return { status, stderr };
}

test('allowed uses pass', t => {
  assert.deepEqual(check(t, ALLOWED), { status: 0, stderr: '' });
});

for (const [name, path, body, shown] of [
  ['a sentence', 'src/a.ts', "\nsay('Welcome to Orbit');\n", "src/a.ts:2: say('Welcome to Orbit');"],
  ['a new setting', 'src/a.ts', 'env.ORBIT_NEW\n', 'src/a.ts:1: env.ORBIT_NEW'],
  ['a second use on an allowed line', 'src/a.ts', "open('orbit://run', 'Orbit')\n", "src/a.ts:1: open('orbit://run', 'Orbit')"],
  ['an allowed file’s words in another file', 'README.md', 'Orbit is out.\n', 'README.md:1: Orbit is out.'],
  ['a file name', 'docs/orbit-guide.md', 'Hello.\n', 'docs/orbit-guide.md (file name): docs/orbit-guide.md'],
]) {
  test(`${name} fails`, t => {
    const { status, stderr } = check(t, { ...ALLOWED, [path]: body });
    assert.equal(status, 1);
    assert.deepEqual(stderr.split('\n').slice(0, 1), [shown]);
  });
}

test('a rule that matches nothing fails', t => {
  const { status, stderr } = check(t, { 'CHANGELOG.md': ALLOWED['CHANGELOG.md'] });
  assert.equal(status, 1);
  assert.match(stderr, /no match is left for "Shared links\."/);
});
