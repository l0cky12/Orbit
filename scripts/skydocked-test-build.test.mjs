import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const SCRIPT = join(import.meta.dirname, 'skydocked-test-build.sh');
const LINK = 'https://example.com/authorize?a=1&b=2';

function write(path, content, mode = 0o644) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content, { mode });
}

function run(command, args, options) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 20_000, ...options });
  assert.equal(result.status, 0, `${command} ended with ${result.status}: ${result.error ?? result.stderr}`);
  return result.stdout;
}

/* Two apps open web links, and the one that is not the default comes first, as ChatGPT does on Arch. */
function setUp(folder, name, configHome) {
  const home = join(folder, "a tester's home");
  const share = join(folder, 'share');
  mkdirSync(home);
  for (const browser of ['other', 'default']) {
    const program = join(folder, 'browsers', browser);
    write(program, `#!/bin/sh\necho "${browser}|$1|$HOME|\${XDG_CONFIG_HOME-unset}|\${XDG_DATA_HOME-unset}|\${AGENTD_HOME-unset}"\n`, 0o755);
    write(join(share, 'applications', `${browser}.desktop`), `[Desktop Entry]\nType=Application\nName=${browser}\nExec=${program} %U\nMimeType=x-scheme-handler/http;x-scheme-handler/https;\n`);
  }
  write(join(share, 'applications/mimeinfo.cache'), '[MIME Cache]\nx-scheme-handler/http=other.desktop;default.desktop;\nx-scheme-handler/https=other.desktop;default.desktop;\n');
  write(join(configHome ?? join(home, '.config'), 'mimeapps.list'), '[Default Applications]\nx-scheme-handler/http=default.desktop\nx-scheme-handler/https=default.desktop\n');

  write(join(folder, 'bin/pgrep'), '#!/bin/sh\nexit 1\n', 0o755);
  write(join(folder, 'package/usr/bin', name), `#!/bin/sh\necho "app|$HOME"\nxdg-open '${LINK}'\n`, 0o755);
  write(join(folder, 'package/usr/lib', name, 'dist/main.js'), '');
  const archive = join(folder, 'skydocked.pkg.tar.zst');
  run('tar', ['--zstd', '-cf', archive, '-C', join(folder, 'package'), 'usr']);

  const env = {
    HOME: home,
    PATH: `${join(folder, 'bin')}:/usr/local/bin:/usr/bin:/bin`,
    DISPLAY: ':99',
    XDG_CURRENT_DESKTOP: 'Hyprland',
    XDG_DATA_DIRS: share,
    ...(configHome && { XDG_CONFIG_HOME: configHome }),
  };
  return { archive, env, home };
}

for (const [name, custom] of [['skydocked', false], ['skydocked', true], ['orbit', false]]) {
  test(`a web link from the ${name} program opens in the default browser with its real profile${custom ? ' in a custom XDG_CONFIG_HOME' : ''}`, (t) => {
    const folder = mkdtempSync(join(tmpdir(), 'skydocked-test-build-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const configHome = custom ? join(folder, 'my config') : undefined;
    const { archive, env, home } = setUp(folder, name, configHome);
    const browser = `default|${LINK}|${home}|${configHome ?? 'unset'}|unset|unset`;

    const first = run('bash', [SCRIPT, archive], { env });
    const root = /^Test files stay in (.+)$/m.exec(first)[1];
    const resumed = run('bash', [join(root, 'reopen.sh'), '--resume'], { env });

    for (const output of [first, resumed]) {
      assert.deepEqual(output.trim().split('\n').slice(-2), [`app|${root}/profile`, browser]);
    }
  });
}
