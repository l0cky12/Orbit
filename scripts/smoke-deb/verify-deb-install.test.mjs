import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const SCRIPT = join(import.meta.dirname, 'verify-deb-install.sh');
const SKIPPED = 77;
const CONTROL = `Package: skydocked
Version: 1.2.3
Architecture: amd64
Maintainer: Skydocked
Depends: bubblewrap, libwebkit2gtk-4.1-0
Description: test package
`;
const FOLDERS = ['usr', 'usr/bin', 'usr/share', 'usr/share/applications'];
const FILES = ['usr/bin/skydocked', 'usr/bin/orbit', 'usr/bin/agentd', 'usr/share/applications/Skydocked.desktop'];

/* The tar and ar files are written by hand, because GNU tar always ends a folder name with a slash and Tauri never does. */
function tarEntry(name, type, content = '') {
  const header = Buffer.alloc(512);
  const octal = (value, length) => value.toString(8).padStart(length - 1, '0');
  header.write(name, 0);
  header.write(octal(type === '5' ? 0o755 : 0o644, 8), 100);
  header.write(octal(0, 8), 108);
  header.write(octal(0, 8), 116);
  header.write(octal(content.length, 12), 124);
  header.write(octal(0, 12), 136);
  header.write(' '.repeat(8), 148);
  header.write(type, 156);
  header.write('ustar\0' + '00', 257);
  header.write(`${octal(header.reduce((sum, byte) => sum + byte, 0), 7)}\0`, 148);
  return Buffer.concat([header, Buffer.from(content), Buffer.alloc(-content.length & 511)]);
}

const tar = (...entries) => Buffer.concat([...entries, Buffer.alloc(1024)]);

function ar(members) {
  const parts = Object.entries(members).map(([name, content]) => {
    const header = `${name.padEnd(16)}${'0'.padEnd(12)}${'0'.padEnd(6)}${'0'.padEnd(6)}${'100644'.padEnd(8)}${String(content.length).padEnd(10)}\`\n`;
    return Buffer.concat([Buffer.from(header), content, Buffer.alloc(content.length % 2, '\n')]);
  });
  return Buffer.concat([Buffer.from('!<arch>\n'), ...parts]);
}

function verify(t, { folders, files }, expected) {
  const directory = mkdtempSync(join(tmpdir(), 'skydocked-smoke-deb-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const deb = join(directory, 'skydocked.deb');
  writeFileSync(
    deb,
    ar({
      'debian-binary': Buffer.from('2.0\n'),
      'control.tar': tar(tarEntry('control', '0', CONTROL)),
      'data.tar': tar(...folders.map((name) => tarEntry(name, '5')), ...files.map((name) => tarEntry(name, '0', 'x'))),
    }),
  );
  const { status, stdout, stderr } = spawnSync('bash', [SCRIPT, deb], { encoding: 'utf8' });
  if (status === SKIPPED && !process.env.CI) return t.skip(stdout.trim());
  assert.equal(status, expected.status, stdout + stderr);
  assert.match(stdout, expected.output);
}

const STYLES = {
  './usr/share': { folder: (path) => `./${path}`, file: (path) => `./${path}` },
  'usr/share/': { folder: (path) => `${path}/`, file: (path) => path },
  'usr/share, as Tauri writes it': { folder: (path) => path, file: (path) => path },
  './usr/share/, as dpkg-deb writes it': { folder: (path) => `./${path}/`, file: (path) => `./${path}` },
};

for (const [style, { folder, file }] of Object.entries(STYLES)) {
  test(`accepts a good package that lists folders like ${style}`, (t) => {
    verify(t, { folders: FOLDERS.map(folder), files: FILES.map(file) }, { status: 0, output: /files: 4$/m });
  });

  test(`rejects only the misplaced file in a package that lists folders like ${style}`, (t) => {
    const misplaced = { folders: [...FOLDERS, 'srv'].map(folder), files: [...FILES, 'srv/notes.txt'].map(file) };
    verify(t, misplaced, { status: 1, output: /puts files where a package should not: \/srv\/notes\.txt$/m });
  });
}
