import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const root = join(import.meta.dirname, '..');
const { engines, scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

test('every script run by the box build reaches the image before npm runs it', () => {
  const dockerfile = join(root, 'docker/orbit-box-debian13/Dockerfile');
  const [before, build] = readFileSync(dockerfile, 'utf8').split('RUN npm run build');
  assert.ok(build);
  const copied = [...before.matchAll(/^COPY (.+) \.\/scripts\/$/gm)].flatMap(([, files]) => files.split(/\s+/));
  const allowed = readFileSync(dockerfile + '.dockerignore', 'utf8').split(/\r?\n/);
  const commands = [scripts.prebuild, scripts.build, scripts.postbuild].join(' ');
  const required = commands.match(/scripts\/[\w-]+\.mjs/g);
  assert.ok(required?.length);
  for (const file of required) {
    assert.ok(existsSync(join(root, file)), `${file} missing from the repository`);
    assert.ok(allowed.includes('!' + file), `${file} missing from the build context`);
    assert.ok(copied.includes(file), `${file} missing from the build stage`);
  }
});

test('npm rejects incompatible engines before running install scripts', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'node-engine-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  copyFileSync(join(root, '.npmrc'), join(cwd, '.npmrc'));
  const major = Number(readFileSync(join(root, '.nvmrc'), 'utf8'));
  assert.equal(engines.node, `>=${major} <${major + 1}`);
  writeFileSync(join(cwd, 'install.cjs'), "require('node:fs').writeFileSync('ran', '')");
  const marker = join(cwd, 'ran');
  for (const node of [engines.node, String(major - 1), String(major + 1)]) {
    rmSync(marker, { force: true });
    const pkg = { name: 'engine-test', version: '1.0.0', engines: { node }, scripts: { install: 'node install.cjs' } };
    writeFileSync(join(cwd, 'package.json'), JSON.stringify(pkg));
    const run = spawnSync('npm install --offline --package-lock=false', { cwd, shell: true, encoding: 'utf8', timeout: 20_000 });
    if (node === engines.node) assert.equal(run.status, 0, run.stderr);
    else {
      assert.notEqual(run.status, 0);
      assert.match(run.stderr, /EBADENGINE/);
    }
    assert.equal(existsSync(marker), node === engines.node, node);
  }
});

test('every way to package agentd fails without a Google client', () => {
  for (const [file, build] of [
    ['packaging/arch/PKGBUILD', /^ +SKYDOCKED_REQUIRE_GOOGLE_CLIENT=1 npm run build$/m],
    ['app/scripts/build-windows.mjs', /execSync\("npm run build", .*SKYDOCKED_REQUIRE_GOOGLE_CLIENT: "1"/],
    ['.github/workflows/release.yml', /^env:\n(?: .*\n)* +SKYDOCKED_REQUIRE_GOOGLE_CLIENT: 1$/m],
  ]) assert.match(readFileSync(join(root, file), 'utf8').replaceAll('\r\n', '\n'), build, file);
});
