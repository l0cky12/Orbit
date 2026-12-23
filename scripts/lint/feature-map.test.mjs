import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { appFlow } from '../verify/app-flow.mjs';
import { daemonFlows } from '../verify/daemon-flows.mjs';

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const read = (path) => readFileSync(join(root, path), 'utf8');
const matches = (text, pattern) => [...text.matchAll(pattern)].map(([, found]) => found);
const spans = (text) => matches(text, /`([^`]+)`/g);

const rows = read('docs/feature-map.md').split('\n').filter((line) => /^\| (?!Feature )/.test(line)).map((line) => line.split('|').slice(1, -1));
const listed = new Set(rows.flatMap(([, reachedThrough]) => spans(reachedThrough)));
const flows = [...daemonFlows, appFlow].map(({ name }) => name);

const commands = [
  { form: /^npm run verify:live -- (\S+)$/, exists: (flow) => flows.includes(flow) },
  { form: /^npx vitest run (test\/\S+\.test\.ts)$/, exists: (file) => read(file).length > 0 },
  { form: /^npx vitest run (test\/\S+\.test\.ts) -t "([^"]+)"$/, exists: (file, name) => matches(read(file), /\bit(?:\.for[^'\n]*\))?\('(.+?)',/g).some((title) => title.includes(name)) },
  { form: /^(?:ORBIT_PAGE=app\/dist\/index\.html )?node (tools\/visual\/(?:interact|saving)\.mjs) (".+")$/, exists: (file, names) => matches(names, /"([^"]+)"/g).every((name) => matches(read(file), /\bcheck\(["`](.+?)["`],/g).some((title) => title.includes(name))) },
];

const shipped = {
  'agentctl command': matches(/const USAGE = `([^`]+)`/.exec(read('src/cli.ts'))[1], /(?:^ {2}|\| )((?:cron |memory )?[a-z]+)/gm).map((command) => `agentctl ${command}`),
  'HTTP route': matches(read('src/http.ts'), /'((?:GET|POST|PUT|PATCH|DELETE)',\s*'\/v1\/[^']+)'/g).map((route) => route.replace(/',\s*'/, ' ')),
  'HTTP stream': matches(read('src/http.ts'), /'(\/v1\/[^']*stream)'/g).map((path) => `GET ${path}`),
  'provider kind': matches(read('src/config.ts'), /(?:kind: z\.literal|hosted)\('([^']+)'/g),
};

test('every row names a feature, a way to reach it and a check', () => {
  assert.ok(rows.length > 0);
  for (const row of rows) assert.ok(row.length === 3 && row.every((cell) => cell.trim()) && spans(row[2]).length > 0, row.join('|'));
});

for (const command of new Set(rows.flatMap(([, , check]) => spans(check)))) {
  test(`exists: ${command}`, () => {
    const known = commands.find(({ form }) => form.test(command));
    assert.ok(known, 'the command has no known form');
    assert.ok(known.exists(...known.form.exec(command).slice(1)), 'the command names a flow, test or check that does not exist');
  });
}

for (const [kind, names] of Object.entries(shipped)) {
  test(`lists every ${kind}`, () => {
    assert.ok(names.length > 0, `found no ${kind} in the source`);
    assert.deepEqual(names.filter((name) => !listed.has(name)), []);
  });
}
