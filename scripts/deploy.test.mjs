import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

function write(path, content, mode = 0o644) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, { mode });
  chmodSync(path, mode);
}

/** A repository with one commit, an installed old app that is open, and stand-ins for the server, the package build and the desktop. */
function setUp(t) {
  const folder = mkdtempSync(join(tmpdir(), 'skydocked-deploy-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const at = (...parts) => join(folder, ...parts);
  for (const script of ['deploy.sh', 'update-home.sh']) {
    mkdirSync(at('repo/scripts'), { recursive: true });
    copyFileSync(join(import.meta.dirname, script), at('repo/scripts', script));
  }
  write(at('repo/packaging/arch/PKGBUILD'), '');
  const git = (...args) => spawnSync('git', ['-C', at('repo'), '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }).stdout.trim();
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'one');

  write(at('app/reopen.sh'), '');
  write(at('app/usr/bin/skydocked'), 'old');
  write(at('app/profile/.agentd/agentd.sqlite'), 'chats');
  write(at('app/profile/.ollama/model'), 'large');
  write(at('new/usr/bin/skydocked'), 'new', 0o755);
  write(at('new/usr/lib/skydocked/dist/main.js'), '');
  write(at('config/skydocked-deploy.conf'), `APP_ROOT=${at('app')}\nHOME_SSH=me@server\nHOME_CONTAINER=my-home\n`);
  write(at('open'), '');

  const bin = (name, body) => write(at('bin', name), `#!/bin/bash\n${body}\n`, 0o755);
  bin('ssh', `cat >/dev/null
case "$*" in
  *'image inspect'*) exit 1 ;;
  *'docker build'*) echo home-build >>"$T/log"; exit "\${HOME_BUILD:-0}" ;;
  *'bash -s'*) echo home-update >>"$T/log"; exit "\${HOME_UPDATE:-0}" ;;
esac`);
  bin('makepkg', `echo app-build >>"$T/log"; [[ -z \${APP_BUILD:-} ]] || exit 1; tar --zstd -cf "$PKGDEST/skydocked-1-1-x86_64.pkg.tar.zst" -C "$T/new" usr`);
  bin('pgrep', '[[ -e $T/open ]]');
  bin('pkill', '[[ -n ${STAYS_OPEN:-} ]] || rm -f "$T/open"');
  bin('systemd-run', `app=$(cat "$T/app/usr/bin/skydocked"); echo "start $app" >>"$T/log"; [[ $app == "\${CRASHES:-}" ]] || touch "$T/open"`);
  bin('sleep', '');

  const deploy = (env = {}) => spawnSync('bash', [at('repo/scripts/deploy.sh')], {
    encoding: 'utf8',
    timeout: 20_000,
    env: { T: folder, HOME: at('home'), XDG_CONFIG_HOME: at('config'), XDG_CACHE_HOME: at('cache'), PATH: `${at('bin')}:/usr/local/bin:/usr/bin:/bin`, ...env },
  });
  const log = () => (existsSync(at('log')) ? readFileSync(at('log'), 'utf8').trim().split('\n') : []);
  return { at, deploy, log, app: () => readFileSync(at('app/usr/bin/skydocked'), 'utf8'), revision: git('rev-parse', 'HEAD') };
}

test('a deploy updates Home and then the app, and keeps the old app and its data', (t) => {
  const { at, deploy, log, app, revision } = setUp(t);
  const result = deploy();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(log().slice(0, 2).sort(), ['app-build', 'home-build']);
  assert.deepEqual(log().slice(2), ['home-update', 'start new']);
  assert.equal(app(), 'new');
  assert.equal(readFileSync(at('app/usr/REVISION'), 'utf8').trim(), revision);
  const previous = at('app/previous', readdirSync(at('app/previous'))[0]);
  assert.equal(readFileSync(join(previous, 'usr/bin/skydocked'), 'utf8'), 'old');
  const saved = spawnSync('tar', ['-tf', join(previous, 'profile.tar')], { encoding: 'utf8' }).stdout;
  assert.match(saved, /agentd\.sqlite/);
  assert.doesNotMatch(saved, /model/);
});

test('a second deploy of the same commit does not build or restart the app again', (t) => {
  const { deploy, log } = setUp(t);
  deploy();
  const result = deploy();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(log().filter((line) => line === 'app-build').length, 1);
  assert.equal(log().filter((line) => line.startsWith('start')).length, 1);
});

for (const [part, env] of [['app', { APP_BUILD: '1' }], ['home', { HOME_BUILD: '1' }]]) {
  test(`a failed ${part} build changes nothing`, (t) => {
    const { at, deploy, log, app } = setUp(t);
    const result = deploy(env);
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`The ${part} build failed`));
    assert.ok(!log().includes('home-update'));
    assert.equal(app(), 'old');
    assert.ok(existsSync(at('open')));
  });
}

test('the app stays on the old version when the Home update fails', (t) => {
  const { at, deploy, app } = setUp(t);
  assert.notEqual(deploy({ HOME_UPDATE: '1' }).status, 0);
  assert.equal(app(), 'old');
  assert.ok(existsSync(at('open')));
});

test('an app that does not quit keeps its files', (t) => {
  const { deploy, app } = setUp(t);
  const result = deploy({ STAYS_OPEN: '1' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Quit Skydocked/);
  assert.equal(app(), 'old');
});

test('the old app returns when the new one does not stay open', (t) => {
  const { deploy, log, app } = setUp(t);
  const result = deploy({ CRASHES: 'new' });
  assert.equal(result.status, 1);
  assert.equal(app(), 'old');
  assert.deepEqual(log().slice(-2), ['start new', 'start old']);
});
