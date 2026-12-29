import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');
const matches = (text, pattern) => [...text.matchAll(pattern)].map(([, found]) => found);
const missing = (wanted, from) => [...wanted].filter((name) => !from.has(name)).sort();

const MAIN = 'main';
const ownFiles = {
  'quick-chat': ['app/src/native/quick-chat.ts', 'app/src/native/QuickChat.tsx'],
  'point-and-chat': globSync('app/src/components/point-and-chat/*.{ts,tsx}', { cwd: root }),
};

const registered = new Set(matches(/generate_handler!\[([^\]]+)\]/.exec(read('src-tauri/src/commands.rs'))[1], /(\w+)/g));
const declared = new Set(matches(/COMMANDS: &\[&str\] = &\[([^\]]+)\]/.exec(read('src-tauri/build.rs'))[1], /"(\w+)"/g));

const allowed = new Map(
  JSON.parse(read('src-tauri/tauri.conf.json')).app.security.capabilities.map((window) => {
    const { permissions } = JSON.parse(read(`src-tauri/capabilities/${window}.json`));
    return [window, new Set(matches(permissions.join('\n'), /^allow-(.+)$/gm).map((name) => name.replaceAll('-', '_')))];
  }),
);

const [helpers, shell] = read('app/src/native/bridge.ts').split('export const shell = {');
const calls = shell.matchAll(/^ {2}(\w+): (?:(?!^ {2}\w+: )[^])*?\b(invoke<.+>|subscribe)\("(\w+)"/gm);
// Each subscription needs permission to stop listening in the same window.
const commandOf = new Map([...calls].map(([, method, call, command]) => [method, call === 'subscribe' ? [command, 'unfollow'] : [command]]));
const commands = new Set([...commandOf.values()].flat());
const calledIn = (files) => new Set(files.flatMap((file) => matches(read(file), /\bshell\.(\w+)/g)).flatMap((method) => commandOf.get(method) ?? []));

const otherWindows = Object.values(ownFiles).flat().map(normalize);
const calledElsewhere = calledIn(globSync('app/src/**/*.{ts,tsx}', { cwd: root }).filter((file) => !otherWindows.includes(file)));
const onlyInOtherWindows = new Set(missing(calledIn(otherWindows), calledElsewhere));
const needed = new Map([
  [MAIN, new Set(missing(commands, onlyInOtherWindows))],
  ...Object.entries(ownFiles).map(([window, files]) => [window, calledIn(files)]),
]);

test('the commands and the calls are found in the source', () => {
  for (const names of [registered, declared, commands, ...allowed.values(), ...needed.values()]) assert.ok(names.size > 0);
  assert.equal(commandOf.size, matches(shell, /\b(invoke<|subscribe\()/g).length);
  assert.deepEqual(matches(helpers, /\binvoke<.+?>\(([^,]+)/g), ['command', '"unfollow"']);
  assert.deepEqual(commandOf.get('follow'), ['follow', 'unfollow']);
  assert.deepEqual(commandOf.get('followRun'), ['follow_run', 'unfollow']);
});

test('src-tauri/build.rs declares exactly the commands in generate_handler!', () => {
  assert.deepEqual(missing(registered, declared), [], 'add these to COMMANDS in src-tauri/build.rs, or Tauri refuses them');
  assert.deepEqual(missing(declared, registered), [], 'remove these from COMMANDS in src-tauri/build.rs');
});

test('some window may call each command', () => {
  assert.deepEqual(missing(registered, new Set([...allowed.values()].flatMap((names) => [...names]))), [], 'add "allow-<command>" to a file in src-tauri/capabilities/');
});

test('the interface calls only commands in generate_handler!', () => {
  assert.deepEqual(missing(commands, registered), []);
});

for (const [window, names] of allowed) {
  test(`src-tauri/capabilities/${window}.json allows what the ${window} window calls`, () => {
    assert.ok(needed.has(window), 'list the files of this window in ownFiles');
    assert.deepEqual(missing(needed.get(window), names), [], `add "allow-<command>" to src-tauri/capabilities/${window}.json`);
    assert.deepEqual(missing(names, registered), [], 'these commands do not exist');
  });
}
