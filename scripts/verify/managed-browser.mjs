/**
 * Installs the real Chrome for Bots from Google, on a PATH without any browser, and opens a public page with it.
 * It downloads about 200 MB, so `verify:live` leaves it out. Give the main.js of an installed Skydocked to check that one.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Agent, call, root, until } from './harness.mjs';

const entry = resolve(process.argv[2] ?? join(root, 'dist/main.js'));
const folder = join(root, 'artifacts/verify-browser');
mkdirSync(folder, { recursive: true });

const programs = mkdtempSync(join(tmpdir(), 'verify-browser-'));
for (const name of ['tar', 'xz']) symlinkSync(execFileSync('which', [name], { encoding: 'utf8' }).trim(), join(programs, name));
process.env.PATH = programs;

const agent = new Agent({ entry, folder, config: {} });
const installed = () => (existsSync(join(agent.home, 'browser')) ? readdirSync(join(agent.home, 'browser')) : []);
const setup = () => agent.client.call('GET', '/v1/browser/setup');

async function step(what, run) {
  const before = performance.now();
  await run();
  console.log(`ok  ${what} (${((performance.now() - before) / 1000).toFixed(1)} s)`);
}

async function openPage() {
  const id = await agent.cli('new', 'browser');
  await agent.cli('send', id, call('browser_open', { url: 'https://example.com/' }));
  await agent.cli('approve', ...(await agent.nextApproval()));
  return (await agent.results(id)).at(-1);
}

try {
  await agent.boot();
  await step('without a browser, the Bot asks for one', async () => {
    assert.deepEqual(await setup(), { state: 'missing' });
    const { status, output } = await openPage();
    assert.equal(status, 'error');
    assert.match(output, /Set up browser/);
  });
  await step('a crash during the download leaves nothing that counts as a browser', async () => {
    await agent.client.call('POST', '/v1/browser/setup');
    await until('a part of the download', async () => (await setup()).received > 20_000_000, 60_000);
    await agent.crash();
    assert.deepEqual(installed(), ['download.deb']);
    await agent.boot();
    assert.deepEqual([await setup(), installed()], [{ state: 'missing' }, []]);
  });
  await step('the browser installs', async () => {
    await agent.client.call('POST', '/v1/browser/setup');
    await until('the end of the setup', async () => (await setup()).state !== 'installing', 300_000);
    assert.deepEqual(await setup(), { state: 'ready' });
    console.log(`    version ${installed().join(', ')}`);
  });
  await step('the Bot opens and reads a public page without a restart', async () => {
    const { status, output } = await openPage();
    assert.equal(status, 'ok', output);
    assert.match(output, /Example Domain/);
  });
  await step('the browser is still there after a restart', async () => {
    await agent.shutDown();
    await agent.boot();
    assert.deepEqual(await setup(), { state: 'ready' });
    assert.match((await openPage()).output, /Example Domain/);
  });
} finally {
  await agent.close();
}
