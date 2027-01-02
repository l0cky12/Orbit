import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { appFlows } from '../verify/app-flows.mjs';
import { boxesFlow } from '../verify/boxes-flow.mjs';
import { byoBoxesFlow } from '../verify/byo-boxes-flow.mjs';
import { cloudFlow } from '../verify/cloud-flow.mjs';
import { homeFlow } from '../verify/home-flow.mjs';
import { connectorsFlow } from '../verify/connectors-flow.mjs';
import { slackFlow } from '../verify/slack-flow.mjs';
import { daemonFlows } from '../verify/daemon-flows.mjs';
import { root } from '../verify/harness.mjs';
import { memoryFlow } from '../verify/memory-flow.mjs';
import { pagesFlow } from '../verify/pages-flow.mjs';
import { providerAccountsFlow } from '../verify/provider-accounts-flow.mjs';
import { tailscaleFlow } from '../verify/tailscale-flow.mjs';
import { questionCardsFlow } from '../verify/question-cards-flow.mjs';
import { usageFlow } from '../verify/usage-flow.mjs';
import { vaultFlow } from '../verify/vault-flow.mjs';

const read = (path) => readFileSync(join(root, path), 'utf8');
const matches = (text, pattern) => [...text.matchAll(pattern)].map(([, found]) => found);
const spans = (text) => matches(text, /`([^`]+)`/g);

const rows = read('docs/feature-map.md').split('\n').filter((line) => /^\| (?!Feature )/.test(line)).map((line) => line.split('|').slice(1, -1));
const listed = new Set(rows.flatMap(([, reachedThrough]) => spans(reachedThrough)));
const flows = [...daemonFlows, ...appFlows, connectorsFlow, boxesFlow, byoBoxesFlow, cloudFlow, homeFlow, memoryFlow, pagesFlow, providerAccountsFlow, tailscaleFlow, questionCardsFlow, slackFlow, usageFlow, vaultFlow].map(({ name }) => name);

const testExists = (file, name) => matches(read(file), /\b(?:describe(?:\.concurrent|\.skipIf\([^)]*\))?|it(?:\.sequential|\.(?:for|skipIf)\([^)]*\))?)\('(.+?)',/g).some((title) => title.includes(name));
const checksExist = (file, names) => {
  const titles = matches(read(file), /\bcheck\(["`](.+?)["`],/g);
  return matches(names, /"([^"]+)"/g).every((name) => titles.some((title) => title.includes(name)));
};
const commands = [
  { form: /^npm --prefix e2e test -- ([\w-]+\.spec\.ts)$/, exists: (file) => existsSync(join(root, 'e2e', file)) },
  { form: /^npm --prefix (infra\/[\w-]+) test$/, exists: (folder) => existsSync(join(root, folder, 'package.json')) && 'test' in JSON.parse(read(`${folder}/package.json`)).scripts },
  { form: /^npm run verify:live -- (\S+)$/, exists: (flow) => flows.includes(flow) },
  { form: /^npm run (eval:memory) -- \S+ (?:development|holdout)$/, exists: (script) => script in JSON.parse(read('package.json')).scripts },
  { form: /^node (scripts\/[\w-]+\/check\.mjs)$/, exists: (file) => existsSync(join(root, file)) },
  { form: /^npm run (verify:browser|verify:home-parity)$/, exists: (script) => script in JSON.parse(read('package.json')).scripts },
  { form: /^cargo test --test (\w+)$/, exists: (name) => existsSync(join(root, 'src-tauri/tests', `${name}.rs`)) },
  { form: /^node (scripts\/meeting-notes\/\w+\.mjs)(?: [\w-]+)*$/, exists: (file) => existsSync(join(root, file)) },
  { form: /^node --test (app\/test\/[\w-]+\.test\.mjs)$/, exists: (file) => existsSync(join(root, file)) },
  { form: /^npm --prefix e2e test -- ([\w-]+\.spec\.ts)$/, exists: (file) => existsSync(join(root, 'e2e', file)) },
  { form: /^npx vitest run (test\/\S+\.test\.ts)$/, exists: (file) => existsSync(join(root, file)) },
  { form: /^npx vitest run (test\/\S+\.test\.ts) -t "([^"]+)"$/, exists: testExists },
  { form: /^SKYDOCKED_PAGE=app\/dist\/index\.html node (tools\/visual\/interact\.mjs) (".+")$/, exists: checksExist },
  { form: /^node (tools\/visual\/(?:saving|vault-form|home-settings)\.mjs) (".+")$/, exists: checksExist },
];

const routesIn = (text) => matches(text, /'((?:GET|POST|PUT|PATCH|DELETE)',\s*'\/v1\/[^']+)'/g).map((route) => route.replace(/',\s*'/, ' '));

const shipped = {
  'agentctl command': matches(/const USAGE = `([^`]+)`/.exec(read('src/cli.ts'))[1], /(?:^ {2}|\| )((?:cron |memory |skill |home )?[a-z-]+)/gm).map((command) => `agentctl ${command}`),
  'Home route': routesIn(read('src/home/profile.ts') + read('src/home/snapshot.ts') + read('src/home/vault.ts') + read('src/home/sync.ts')),
  'HTTP route': routesIn(read('src/http.ts') + read('src/pages/routes.ts') + read('src/skills/market-routes.ts')),
  'memory route': routesIn(read('src/memories/routes.ts')),
  'HTTP route of a card': globSync('src/cards/*/routes.ts', { cwd: root }).flatMap((file) => routesIn(read(file))),
  'routine suggestion route': routesIn(read('src/routines/suggestion-routes.ts')),
  'reminder route': routesIn(read('src/reminders/reminders.ts')),
  'HTTP stream': matches(read('src/http.ts'), /'(\/v1\/[^']*stream)'/g).map((path) => `GET ${path}`),
  'multi-agent route': matches(read('src/multi-agent/routes.ts'), /'([A-Z]+',\s*'\/v1\/[^']+)'/g).map((route) => route.replace(/',\s*'/, ' ')),
  'call route': routesIn(read('src/live-call/routes.ts')),
  'recording route': routesIn(read('src/meet/recording-routes.ts')),
  'notification route': matches(read('src/notifications/routes.ts'), /'([A-Z]+',\s*'\/v1\/[^']+)'/g).map((route) => route.replace(/',\s*'/, ' ')),
  'Vault route': matches(read('src/vault/routes.ts'), /'([A-Z]+',\s*'\/v1\/[^']+)'/g).map((route) => route.replace(/',\s*'/, ' ')),
  'provider kind': [...matches(read('src/config.ts'), /(?:kind: z\.literal|hosted)\('([^']+)'/g), ...matches(read('src/hosted-providers.ts'), /^ {2}'?([a-z-]+)'?: \{ name:.*keyName/gm)],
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

test('each infrastructure operation has an explicit Home forwarding or local-only decision', () => {
  const localOnly = new Set([
    'POST boxes/hosts/:/boxes',
    'POST boxes/hosts/:/boxes/:/connect',
    'POST boxes/placement/bots/:/screen',
  ]);
  const registered = shipped['HTTP route']
    .filter((route) => route.includes(' /v1/boxes') || route.includes(' /v1/byo-boxes'))
    .map((route) => route.replace(' /v1/', ' ').replace(/:\w+/g, ':'));
  const forwarded = matches(read('src/home/gateway.ts'), /'((?:GET|POST|DELETE|PUT|PATCH) (?:byo-)?boxes[^']*)'/g);
  assert.ok(forwarded.length > 0);
  assert.deepEqual([...forwarded, ...localOnly].sort(), registered.sort());
});
