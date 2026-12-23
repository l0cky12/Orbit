import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const eslint = new ESLint({ cwd: root });

async function rulesBrokenBy(filePath, code) {
  const [result] = await eslint.lintText(code, { filePath });
  return [...new Set(result.messages.map(({ ruleId, message }) => ruleId ?? message))];
}

const boundary = 'local/import-boundaries';
const noisy = 'local/no-noisy-comments';
const unused = '@typescript-eslint/no-unused-vars';

const rejected = [
  ['the app imports the daemon', boundary, 'app/src/ui/x.ts', "import '../../../src/engine.js';"],
  ['the app imports a type from the daemon', boundary, 'app/src/core/x.ts', "export type { AgentEvent } from '../../../src/events.js';"],
  ['the app names a daemon type inline', boundary, 'app/src/core/x.ts', "export type E = import('../../../src/events.js').AgentEvent;"],
  ['the app loads the daemon later', boundary, 'app/src/ui/x.ts', "await import('../../../dist/client.js');"],
  ['the app imports a Node module', boundary, 'app/src/lib/x.ts', "import 'node:fs';"],
  ['the daemon imports the app', boundary, 'src/x.ts', "export * from '../app/src/core/types';"],
  ['the daemon imports a test', boundary, 'src/x.ts', "import '../test/helpers.js';"],
  ['a daemon test imports the app', boundary, 'test/x.ts', "import '../app/src/core/mock';"],
  ['a visual tool imports app source', boundary, 'tools/visual/x.mjs', "import '../../app/src/core/mock.ts';"],
  ['the app requires the daemon', boundary, 'app/src/ui/x.ts', "import engine = require('../../../src/engine.js');\nengine.run();"],
  ['the app core imports the interface', boundary, 'app/src/core/x.ts', "import '../ui/state';"],

  ['an unused variable', unused, 'src/x.ts', 'const left = 1;'],
  ['an unused function', unused, 'app/src/x.tsx', 'function Old() { return <p />; }'],
  ['an unused import', unused, 'app/src/x.ts', "import { useState } from 'react';"],
  ['an unused parameter', unused, 'src/x.ts', 'export const f = (a: number) => 1;'],
  ['code after a return', 'no-unreachable', 'src/x.ts', 'export function f() { return 1; f(); }'],
  ['a branch that can never run', 'no-constant-condition', 'src/x.ts', 'export function f() { if (false) f(); }'],
  ['a value that is never read', 'no-useless-assignment', 'src/x.ts', 'export function f() { let a = 1; a = 2; return a; }'],
  ['an expression without an effect', '@typescript-eslint/no-unused-expressions', 'src/x.ts', 'export const a = 1; a + 1;'],

  ['commented-out code', noisy, 'src/x.ts', '// const old = load();\nexport const a = 1;'],
  ['commented-out code over several lines', noisy, 'src/x.ts', '// if (ready) {\n//   start()\n// }\nexport const a = 1;'],
  ['commented-out JSX', noisy, 'app/src/x.tsx', 'export const a = <p>{/* <Old name="x" /> */}</p>;'],
  ['a divider', noisy, 'src/x.ts', '// ===== Helpers =====\nexport const a = 1;'],
  ['narration', noisy, 'src/x.ts', '// Now we open the database\nexport const a = 1;'],
  ['a doc comment that says "this function"', noisy, 'src/x.ts', '/** This function opens a file. */\nexport const a = 1;'],
  ['a comment that repeats the next line', noisy, 'src/x.ts', '// Create the session store\nexport const sessionStore = 1;'],
  ['a comment that repeats its own line', noisy, 'src/x.ts', 'export const retryCount = 3; // retry count'],
  ['a task note', 'no-warning-comments', 'src/x.ts', '// TODO: handle errors\nexport const a = 1;'],
  ['a disable comment that disables nothing', "Unused eslint-disable directive (no problems were reported from 'no-empty').", 'src/x.ts', '// eslint-disable-next-line no-empty\nexport const a = 1;'],
];

const accepted = [
  ['the daemon imports its own files', 'src/x.ts', "import './engine.js';\nimport 'node:fs';"],
  ['a test imports the daemon and its build', 'test/x.ts', "import '../src/engine.js';\nimport '../dist/events.js';"],
  ['the interface imports the app core', 'app/src/ui/x.ts', "import '../core/types';\nimport '../lib/store';\nimport 'react';"],
  ['a folder with a longer name is not its neighbour', 'prototypes/x.ts', "import '../src/engine.js';"],
  ['a comment that gives a reason', 'src/x.ts', '// SQLite keeps the lock until the last reader closes.\nexport const a = 1;'],
  ['a reason with code words in it', 'src/x.ts', '// A closed socket (or a paused one) throws here; see `close()`.\nexport const a = 1;'],
  ['a comment that starts with a label', 'src/x.ts', '// Note: Chromium drops the first event.\nexport const a = 1;'],
  ['shorthand notation', 'src/x.ts', '// O(n)\nexport const a = 1;\n// host => port\nexport const b = 1;\n// [start, end]\nexport const c = 1;'],
  ['a name with a remark in brackets', 'src/x.ts', '// Chromium (headless)\nexport const a = 1;'],
  ['a reason told as "we"', 'src/x.ts', '// We retry here because SQLite reports SQLITE_BUSY while a reader is open.\nexport const a = 1;'],
  ['a warning about "this file"', 'src/x.ts', '// This file is generated by tools/build-prototype.mjs; edit the source instead.\nexport const a = 1;'],
  ['a quoted run of dashes', 'src/x.ts', '// The header is "-----BEGIN PRIVATE KEY-----", so the key is PEM.\nexport const a = 1;'],
  ['a type reference', 'app/src/x.d.ts', '/// <reference types="vite/client" />'],
];

for (const [name, rule, file, code] of rejected) {
  test(`rejects ${name}`, async () => assert.deepEqual(await rulesBrokenBy(file, code), [rule]));
}
for (const [name, file, code] of accepted) {
  test(`accepts ${name}`, async () => assert.deepEqual(await rulesBrokenBy(file, code), []));
}
