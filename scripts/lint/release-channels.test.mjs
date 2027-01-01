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
  const nightlies = ['0.2.1-rolling.nightly.72.1', ...[78, 92, 108, 30].map(run => `0.3.1-nightly.20261231.${run}`)]
    .flatMap(version => [`Skydocked-${version}-x86_64.AppImage`, `Skydocked-${version}-x64-setup.exe`])
    .filter(name => !/rolling.*exe$/.test(name));
  const signed = nightlies.filter(name => !name.includes('.30-'));
  const others = ['Skydocked-0.3.0-x86_64.AppImage', 'Skydocked-0.3.0-x86_64.AppImage.sig', 'notes.txt'];
  write('old.json', JSON.stringify([...nightlies, ...signed.map(name => `${name}.sig`), ...others].map((name, id) => ({ id: id + 1, name }))));
  write('mock.mjs', `
    import { appendFileSync, existsSync, readFileSync } from 'node:fs';
    const old = JSON.parse(readFileSync('old.json'));
    let closed = existsSync('calls');
    globalThis.fetch = async (url, { method } = {}) => {
      if (closed || (url.endsWith('/tags/preview') && !globalThis.dropped)) {
        closed = false;
        globalThis.dropped = true;
        throw new TypeError('fetch failed');
      }
      if (method === 'DELETE') {
        appendFileSync('deleted', old.find(({ id }) => id === Number(url.split('/').at(-1))).name + '\\n');
        return new Response(null, { status: 204 });
      }
      if (url.endsWith('/tags/preview')) return Response.json({ prerelease: true });
      if (url.endsWith('/tags/nightly')) {
        const assets = ['latest.json', 'windows.json'].filter(existsSync).map(name => ({ name, url: name })).concat(old);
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
  publish('0.3.1-nightly.20261231.30');
  assert.equal(read('latest.json'), read('windows.json'));
  assert.throws(() => publish('0.3.1-nightly.29.1', { GITHUB_RUN_NUMBER: '29' }), /newer run/);
  publish('0.3.0', { STABLE: 'true' });
  const calls = read('calls').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(calls.slice(0, 4).map(call => call.slice(0, 3)), [
    ['upload', 'nightly', 'updater/Skydocked-0.3.1-nightly.20261231.30-x86_64.AppImage'],
    ['upload', 'nightly', 'updater/latest.json'],
    ['upload', 'nightly', 'updater/windows.json'],
    ['upload', 'preview', 'updater/latest.json'],
  ]);
  assert.ok(!calls.some(([, tag, ...args]) => tag === 'nightly' && args.some(arg => arg.endsWith('.sig'))));
  // The newest three builds stay, every Nightly signature goes, and other files are left alone.
  assert.deepEqual(read('deleted').trim().split('\n').sort(), [
    ...nightlies.filter(name => /\.(72\.1|78)-/.test(name)),
    ...signed.map(name => `${name}.sig`),
  ].sort());
  const notes = calls.filter(([action]) => action === 'edit').at(-1)[3];
  assert.match(notes, /AppImage/);
  assert.match(notes, /Windows 11/);
  assert.deepEqual(calls.at(-1).slice(0, 2), ['create', 'v0.3.0']);
  assert.ok(calls.at(-1).includes('--draft'));
  assert.equal(calls.at(-1).filter(arg => arg.endsWith('.sig')).length, 2);
  assert.deepEqual(Object.keys(JSON.parse(read('updater/latest.json')).platforms), ['linux-x86_64-appimage', 'windows-x86_64']);
});

test('release planning waits for both checks, skips repeats and promotes the tested revision even after main moves', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'skydocked-plan-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const previous = 'a'.repeat(40);
  const head = 'b'.repeat(40);
  const output = join(dir, 'output');
  writeFileSync(join(dir, 'git'), `#!${process.execPath}
    if (process.argv[2] === 'rev-list') console.log('${head}\\n${previous}');
    else if (process.argv[2] === 'show') console.log('version = "0.2.0"');
    else process.exit(1);
  `, { mode: 0o700 });
  writeFileSync(join(dir, 'mock.mjs'), `
    globalThis.fetch = async (url) => {
      if (url.endsWith('/tags/nightly')) return Response.json({ prerelease: true, assets: [{ name: 'latest.json', url: 'manifest' }] });
      if (url === 'manifest') return Response.json({
        revision: process.env.PREVIOUS, version: '0.2.2-nightly.20261231.101',
        platforms: { 'linux-x86_64-appimage': { signature: 'linux' }, 'windows-x86_64': { signature: 'windows' } },
      });
      if (url.includes('/runs?')) return Response.json({ workflow_runs: [{
        head_sha: '${head}', event: 'push', html_url: 'https://example.com/run', conclusion: url.includes('desktop.yml') ? process.env.DESKTOP || null : 'success',
      }] });
      return new Response(null, { status: 404 });
    };
    Date.prototype.toISOString = () => '2026-12-31T12:00:00Z';
  `);
  const plan = (extra = {}) => {
    writeFileSync(output, '');
    execFileSync(process.execPath, ['--import', './mock.mjs', fileURLToPath(new URL('../preview.mjs', import.meta.url)), 'plan'], {
      cwd: dir, stdio: 'pipe', env: {
        PATH: dir, GITHUB_REPOSITORY: 'l0cky12/Skydocked', GITHUB_REF: 'refs/heads/main', GITHUB_RUN_NUMBER: '102',
        GITHUB_OUTPUT: output, PREVIOUS: previous, DESKTOP: 'success', ...extra,
      },
    });
    return readFileSync(output, 'utf8');
  };
  assert.equal(plan({ DESKTOP: 'failure' }), '');
  assert.throws(() => plan({ DESKTOP: 'failure', GITHUB_EVENT_NAME: 'schedule' }), /stuck at 0\.2\.2-nightly\.20261231\.101, because main does not pass: https:\/\/example\.com\/run/);
  assert.equal(plan({ DESKTOP: '', GITHUB_EVENT_NAME: 'schedule' }), '', 'checks that still run are no failure');
  assert.equal(plan({ PREVIOUS: head }), '');
  assert.equal(plan(), `stamp=20261231.102\nsha=${head}\nversion=0.2.2-nightly.20261231.102\nprevious=${previous}\n`);
  assert.equal(plan({ STABLE: 'true' }), `stamp=\nsha=${previous}\nversion=0.2.2\nprevious=${previous}\n`);
  assert.throws(() => plan({ STABLE: 'true', NIGHTLY: 'true' }), /Choose just one/);
});

test('Nightly uses the Cargo version when Actions supplies an empty version and honors a planned release', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'skydocked-tauri-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of ['app/scripts', 'src-tauri', 'node_modules/@tauri-apps/cli']) mkdirSync(join(dir, path), { recursive: true });
  writeFileSync(join(dir, 'app/scripts/tauri.mjs'), readFileSync(new URL('../../app/scripts/tauri.mjs', import.meta.url)));
  writeFileSync(join(dir, 'src-tauri/Cargo.toml'), 'version = "0.2.0"\n');
  writeFileSync(join(dir, 'node_modules/@tauri-apps/cli/tauri.js'), `
    const config = process.argv.find(arg => arg.startsWith('{"version":'));
    process.stdout.write(JSON.parse(config).version);
  `);
  const build = (version) => execFileSync(process.execPath, ['app/scripts/tauri.mjs', 'build'], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, SKYDOCKED_VERSION: version, SKYDOCKED_NIGHTLY: '20261229.30' },
  });
  assert.equal(build(''), '0.2.0-nightly.20261229.30');
  assert.equal(build('0.2.2-nightly.20261229.30'), '0.2.2-nightly.20261229.30');
});
