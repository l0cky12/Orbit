import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('publish keeps both Nightly downloads, bridges Preview and leaves Stable in a draft', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'skydocked-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (file, text) => writeFileSync(join(dir, file), text);
  const read = (file) => readFileSync(join(dir, file), 'utf8');
  mkdirSync(join(dir, 'updater'));
  write('updater/notes.txt', 'Changes');
  writeFileSync(join(dir, 'gh'), `#!${process.execPath}
    import { appendFileSync, copyFileSync } from 'node:fs';
    const [cmd, action, tag, ...args] = process.argv.slice(2);
    if (cmd !== 'release') process.exit(2);
    appendFileSync('calls', JSON.stringify([action, tag, ...args]) + '\\n');
    if (action === 'upload' && tag === 'nightly' && args[0].endsWith('.json')) copyFileSync(args[0], args[0].slice(8));
  `, { mode: 0o700 });
  write('mock.mjs', `
    import { existsSync, readFileSync } from 'node:fs';
    globalThis.fetch = async (url) => {
      if (url.endsWith('/tags/preview')) return Response.json({ prerelease: true });
      if (url.endsWith('/tags/nightly')) {
        const assets = ['latest.json', 'windows.json'].filter(existsSync).map(name => ({ name, url: name }));
        return Response.json({ prerelease: true, assets });
      }
      if (url.endsWith('.json')) return new Response(readFileSync(url));
      return new Response(null, { status: 404 });
    };
  `);
  const publish = (version, extra = {}) => {
    for (const suffix of ['x86_64.AppImage', 'x64-setup.exe']) write(`updater/Skydocked-${version}-${suffix}.sig`, 'signature');
    execFileSync(process.execPath, ['--import', './mock.mjs', fileURLToPath(new URL('../preview.mjs', import.meta.url)), 'publish'], {
      cwd: dir, stdio: 'pipe', env: {
        PATH: dir, GITHUB_REPOSITORY: 'l0cky12/Skydocked', GITHUB_REF: 'refs/heads/main', GITHUB_RUN_NUMBER: '30',
        VERSION: version, REVISION: 'a'.repeat(40), PREVIOUS: '', ...extra,
      },
    });
  };
  publish('0.3.1-nightly.30.1');
  publish('0.3.0-nightly.20261231.30', { NIGHTLY_NUMBER: '20261231.30' });
  assert.throws(() => publish('0.3.1-nightly.29.1', { GITHUB_RUN_NUMBER: '29' }), /newer run/);
  publish('0.3.0', { STABLE: 'true' });
  const calls = read('calls').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(calls.slice(0, 3).map(call => call.slice(0, 3)), [
    ['upload', 'nightly', 'updater/Skydocked-0.3.1-nightly.30.1-x86_64.AppImage'],
    ['upload', 'nightly', 'updater/latest.json'],
    ['upload', 'preview', 'updater/latest.json'],
  ]);
  const notes = calls.filter(([action]) => action === 'edit').at(-1)[3];
  assert.match(notes, /AppImage/);
  assert.match(notes, /Windows 11/);
  assert.deepEqual(calls.at(-1).slice(0, 2), ['create', 'v0.3.0']);
  assert.ok(calls.at(-1).includes('--draft'));
  assert.deepEqual(Object.keys(JSON.parse(read('updater/latest.json')).platforms), ['linux-x86_64-appimage', 'windows-x86_64']);
});
