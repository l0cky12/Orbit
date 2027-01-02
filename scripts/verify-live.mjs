import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { parseArgs } from 'node:util';
import { appFlows } from './verify/app-flows.mjs';
import { boxesFlow } from './verify/boxes-flow.mjs';
import { byoBoxesFlow } from './verify/byo-boxes-flow.mjs';
import { cloudFlow, cloudSource } from './verify/cloud-flow.mjs';
import { homeFlow } from './verify/home-flow.mjs';
import { connectorsFlow } from './verify/connectors-flow.mjs';
import { daemonFlows } from './verify/daemon-flows.mjs';
import { memoryFlow } from './verify/memory-flow.mjs';
import { pagesFlow } from './verify/pages-flow.mjs';
import { root, runFlow } from './verify/harness.mjs';
import { providerAccountsFlow } from './verify/provider-accounts-flow.mjs';
import { questionCardsFlow } from './verify/question-cards-flow.mjs';
import { slackFlow } from './verify/slack-flow.mjs';
import { controlServer, tailscaleFlow } from './verify/tailscale-flow.mjs';
import { usageFlow } from './verify/usage-flow.mjs';
import { vaultFlow } from './verify/vault-flow.mjs';

const pageFlows = [...appFlows, memoryFlow, connectorsFlow, boxesFlow, byoBoxesFlow, cloudFlow, pagesFlow, tailscaleFlow, providerAccountsFlow, questionCardsFlow, slackFlow, usageFlow, vaultFlow];
const flows = [...daemonFlows, homeFlow, ...pageFlows];
const cloudFlows = [homeFlow, cloudFlow];
const names = flows.map(({ name }) => name).join(', ');
const artifacts = join(root, 'artifacts/verify-live');

function readArguments() {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { daemon: { type: 'string', default: 'dist/main.js' } } });
    const unknown = positionals.filter((wanted) => !flows.some(({ name }) => name === wanted));
    if (unknown.length > 0) throw new Error(`unknown flow: ${unknown.join(', ')}`);
    const chosen = flows.filter(({ name }) => positionals.length === 0 || positionals.includes(name));
    const skipped = cloudSource ? [] : chosen.filter((flow) => cloudFlows.includes(flow));
    if (skipped.length > 0) {
      const reason = `set SKYDOCKED_CLOUD to the path of a Skydocked-cloud checkout to run: ${skipped.map(({ name }) => name).join(', ')}`;
      if (positionals.length > 0) throw new Error(reason);
      console.log(`SKIP ${reason}`);
    }
    return { entry: resolve(root, values.daemon), chosen: chosen.filter((flow) => !skipped.includes(flow)) };
  } catch (error) {
    console.error(`${error.message}\nusage: npm run verify:live -- [--daemon <file>] [flow ...]\nflows: ${names}`);
    process.exit(2);
  }
}

async function npm(...args) {
  console.log(`> npm ${args.join(' ')}`);
  const [file, ...prefix] = process.env.npm_execpath ? [process.execPath, process.env.npm_execpath] : ['npm'];
  const [code] = await once(spawn(file, [...prefix, '--silent', ...args], { cwd: root, stdio: 'inherit' }), 'close');
  if (code !== 0) throw new Error(`npm ${args.join(' ')} exited with ${code}`);
}

async function buildApp() {
  if (!existsSync(join(root, 'app/node_modules'))) await npm('--prefix', 'app', 'ci');
  await npm('--prefix', 'app', 'run', 'build');
}

async function buildTailnet() {
  await npm('run', process.platform === 'win32' ? 'build:tailnet:windows' : 'build:tailnet');
  execFileSync('go', ['build', '-o', controlServer, './testnet/serve'], { cwd: join(root, 'sidecar/tailnet'), stdio: 'inherit' });
}

for (const [signal, code] of [['SIGHUP', 129], ['SIGINT', 130], ['SIGTERM', 143]]) process.once(signal, () => process.exit(code));

const { entry, chosen } = readArguments();
rmSync(artifacts, { recursive: true, force: true });
mkdirSync(artifacts, { recursive: true });

await Promise.all([npm('run', 'build'), chosen.some((flow) => pageFlows.includes(flow)) ? buildApp() : null, chosen.some((flow) => [tailscaleFlow, homeFlow].includes(flow)) ? buildTailnet() : null]);

// Starting every browser and daemon at once can starve daemon restarts on small CI runners.
const concurrency = Math.min(8, availableParallelism());
const results = await Readable.from(chosen)
  .map((flow) => runFlow(flow, { entry, artifacts }), { concurrency })
  .toArray();
for (const { name: flow, status: outcome, steps, error } of results) {
  console.log(`\n${outcome === 'passed' ? 'PASS' : 'FAIL'} ${flow}`);
  for (const { name, status, ms } of steps) console.log(`  ${status === 'passed' ? 'ok  ' : 'FAIL'} ${name} (${ms} ms)`);
  if (error) console.log(`\n${error.replace(/^/gm, '  ')}`);
}

const passed = results.every(({ status }) => status === 'passed');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const report = { status: passed ? 'passed' : 'failed', commit: git('rev-parse', 'HEAD'), uncommittedChanges: git('status', '--porcelain') !== '', node: process.version, daemon: relative(root, entry), flows: results };
writeFileSync(join(artifacts, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(`\n${results.filter(({ status }) => status === 'passed').length} of ${results.length} flows passed. Artifacts: ${relative(root, artifacts)}/`);
process.exit(passed ? 0 : 1);
