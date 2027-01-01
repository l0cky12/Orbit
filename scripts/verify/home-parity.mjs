// Playwright replaces the webview. Tauri's mock runtime dispatches the real
// commands below to independent local profiles and a disposable Home.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { initHome } from '../../dist/home/account.js';
import { desktop } from '../../tools/visual/home-desktop.mjs';
import { Agent, listen, root } from './harness.mjs';

const { chromium } = createRequire(join(root, 'e2e/package.json'))('@playwright/test');
const folder = join(root, 'artifacts/parity/desktop');
mkdirSync(folder, { recursive: true });
const email = 'alex@example.test';
const password = 'only a disposable fixture';
const cargo = execFileSync('cargo', [
  'test', '-j2', '--manifest-path', 'src-tauri/Cargo.toml', '--locked', '--lib', '--no-run', '--message-format=json',
], { cwd: root, encoding: 'utf8', maxBuffer: 20_000_000 });
const binary = cargo.trim().split('\n').map(line => JSON.parse(line)).find(entry => entry.executable && entry.profile.test)?.executable;
assert(binary);
const children = new Set();
function nativeDevice(home) {
  const child = spawn(binary, ['parity_device', '--ignored', '--nocapture'], {
    cwd: root, env: { ...process.env, SKYDOCKED_PARITY_DEVICE: home }, stdio: ['pipe', 'pipe', 'inherit'],
  });
  children.add(child);
  const pending = [];
  const closed = once(child, 'close').then(([code]) => {
    children.delete(child);
    for (const reply of pending) reply.reject(new Error('Native device closed'));
    return code;
  });
  createInterface({ input: child.stdout }).on('line', line => {
    const index = line.indexOf('reply {');
    if (index < 0) return;
    const result = JSON.parse(line.slice(index + 6));
    const reply = pending.shift();
    if ('Ok' in result) reply.resolve(result.Ok);
    else reply.reject(new Error(String(result.Err)));
  });
  return {
    call(command, args) {
      const reply = Promise.withResolvers();
      pending.push(reply);
      child.stdin.write(JSON.stringify([command, args ?? {}]) + '\n');
      return reply.promise;
    },
    async close() {
      child.stdin.end();
      assert.equal(await closed, 0);
    },
  };
}
const nativeCommands = [
  'home_status', 'home_sync_status', 'home_sync', 'home_history', 'home_login', 'home_disconnect', 'save_document', 'load_documents',
  'box_placement', 'box_overview', 'byo_clouds', 'vault_overview', 'set_vault_lock', 'add_vault_entry',
  'list_memories', 'list_skills', 'refresh_pulled_skills', 'list_pulled_skills', 'act_on_skill_packs',
  'weekly_usage', 'usage_limits', 'provider_overview', 'provider_account', 'get_permissions',
];
const browser = await chromium.launch({ chromiumSandbox: true, executablePath: process.env.SKYDOCKED_CHROMIUM });
const agents = [];
const requests = [];
const models = await listen(async (req, res) => {
  const account = /^\/(Work|Personal)\/v1\/models$/.exec(req.url)?.[1];
  if (!account || req.headers.authorization !== 'Bearer fixture-' + account) {
    res.writeHead(401).end();
    return;
  }
  requests.push(account);
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ object: 'list', data: [{ id: 'training-model', object: 'model', owned_by: 'fixture' }] }));
});
async function boot(name) {
  const dir = join(folder, name);
  mkdirSync(dir, { recursive: true });
  const agent = new Agent({ folder: dir, entry: 'dist/main.js' });
  agents.push(agent);
  if (name === 'home') await initHome(agent.home, email, password, 0);
  await agent.boot();
  return agent;
}

try {
  const home = await boot('home');
  const log = readFileSync(join(folder, 'home/daemon.log'), 'utf8');
  const server = log.trim().split('\n').reverse().map(line => { try { return JSON.parse(line).homeUrl; } catch { return null; } }).find(Boolean);
  assert.match(server, /^http:\/\/127\.0\.0\.1:\d+$/);
  async function screen(name, baseline) {
    const local = await boot(name);
    let device;
    let token;
    if (baseline) {
      const response = await fetch(server + '/v1/home/login', { method: 'POST', body: JSON.stringify({ email, password }) });
      assert.equal(response.status, 200);
      token = (await response.json()).token;
    } else device = nativeDevice(local.home);
    const errors = [];
    const context = await browser.newContext({
      viewport: { width: 1200, height: 800 }, colorScheme: 'dark',
      recordVideo: { dir: folder, size: { width: 1200, height: 800 } },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    page.on('pageerror', error => errors.push(error.message));
    await page.exposeFunction('bridge', async (command, args) => {
      if (device) return device.call(command, args);
      const paths = { box_placement: '/v1/boxes/placement', box_overview: '/v1/boxes', byo_clouds: '/v1/byo-boxes', vault_overview: '/v1/vault' };
      const res = await fetch(server + paths[command], { headers: { authorization: 'Bearer ' + token } });
      const answer = await res.json();
      if (!res.ok) throw new Error(answer.error);
      return answer;
    });
    const commands = baseline ? ['box_placement', 'box_overview', 'byo_clouds', 'vault_overview'] : nativeCommands;
    const at = '2026-12-01T09:00:00.000Z';
    const events = name === 'desktop' ? [
      { seq: 1, at, kind: 'turn_started', turnId: 'turn-1', text: 'When is the training session?' },
      { seq: 2, at, kind: 'assistant_message', content: [{ type: 'text', text: 'The training session starts at nine.' }] },
      { seq: 3, at, kind: 'turn_ended', status: 'completed', reason: '' },
    ] : [];
    await page.addInitScript({ content: `(${desktop})({ connected: ${!!baseline}, events: ${JSON.stringify(events)} });
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
      const native = window.__TAURI_INTERNALS__;
      const original = native.invoke;
      native.invoke = async (cmd,args,request) => {
        if (!${JSON.stringify(commands)}.includes(cmd)) return original(cmd,args,request);
        try { return await window.bridge(cmd,args); }
        catch (error) { throw error.message.replace(/^.*?Error: /, ''); }
      };` });
    const file = baseline || join(root, 'app/dist/index.html');
    await page.goto(pathToFileURL(resolve(file)).href);
    const settings = async () => {
      await page.locator('#sidebar [data-bot]').first().waitFor();
      await page.keyboard.press('Control+,');
    };
    await settings();
    const shoot = async label => {
      await page.waitForTimeout(450);
      const text = await page.locator('.settings-page').innerText();
      console.log(name, label, text.slice(0, 90).replaceAll('\n', ' '));
      assert(!text.includes(password));
      await page.screenshot({ path: join(folder, name + '-' + label + '.png') });
      return text;
    };
    const tab = async id => page.locator('.settings-nav [data-page="' + id + '"]').click();
    const account = async () => {
      await tab('account');
      await page.locator('[data-action=open-home]').click();
    };
    const enroll = async (seed = false) => {
      await account();
      await page.locator('[name=server]').fill(server);
      await page.locator('[name=email]').fill(email);
      await page.locator('.home-settings [name=password]').fill(password);
      await page.locator('.home-settings [type=submit]').click();
      if (seed) await page.getByRole('button', { name: 'Upload settings', exact: true }).click();
      await page.getByText('Up to date', { exact: true }).first().waitFor();
      await shoot('sync');
    };
    const finish = async () => {
      await context.close();
      await device?.close();
      assert.deepEqual(errors, []);
      await page.video().saveAs(join(folder, name + '.webm'));
    };
    async function restart() {
      await page.goto('about:blank');
      await device.close();
      await local.shutDown();
      await local.boot();
      device = nativeDevice(local.home);
      await page.goto(pathToFileURL(resolve(file)).href);
      await settings();
    }
    return { page, tab, shoot, restart, account, enroll, finish };
  }

  if (process.argv[2]) {
    const old = await screen('before', process.argv[2]);
    for (const id of ['boxes', 'vault']) {
      await old.tab(id);
      assert.match(await old.shoot(id), /No such Home endpoint/);
    }
    await old.finish();
  }
  const a = await screen('desktop');
  const b = await screen('laptop');
  const tour = async state => {
    for (const id of ['general', 'providers', 'voice', 'account', 'usage', 'bots', 'memory', 'skills', 'boxes', 'permissions', 'vault']) {
      await a.tab(id);
      if (id === 'providers') await a.page.getByRole('button', { name: 'Add provider', exact: true }).waitFor();
      if (id === 'usage') await a.page.getByText('Loading usage…').waitFor({ state: 'hidden' });
      if (id === 'vault') await a.page.getByRole('button', { name: 'Add item' }).waitFor();
      if (id === 'boxes') await a.page.getByText('Nothing attached', { exact: true }).waitFor();
      if (id === 'skills') await a.page.getByText('Loading your skills.').waitFor({ state: 'hidden' });
      if (id === 'vault' && state !== 'local') await a.page.locator('[data-entry="Training login"]').waitFor();
      assert.doesNotMatch(await a.shoot(state + '-' + id), /No such Home endpoint|not_found/);
    }
  };
  await tour('local');
  await a.page.getByRole('button', { name: 'Add item' }).click();
  await a.page.getByRole('menuitem', { name: 'Login', exact: true }).click();
  for (const [key, value] of Object.entries({ title: 'Training login', url: 'https://example.test', username: email, password })) {
    await a.page.locator('.vault-editor [name=' + key + ']').last().fill(value);
  }
  await a.page.getByRole('button', { name: 'Save login' }).click();
  await a.page.locator('[data-entry="Training login"]').waitFor();
  await a.page.getByRole('button', { name: 'Lock Vault' }).click();
  await a.page.getByRole('button', { name: 'Unlock Vault' }).waitFor();
  await a.shoot('locked');
  await a.page.getByRole('button', { name: 'Unlock Vault' }).click();
  await a.page.locator('[data-entry="Training login"]').waitFor();
  const provider = a.page.locator('.provider[data-provider="openai-compatible"] button');
  const detail = a.page.locator('.account-detail[data-provider="openai-compatible"]');
  async function addAccount(name) {
    await a.tab('providers');
    await a.page.getByRole('button', { name: 'Add provider', exact: true }).click();
    await a.page.getByRole('searchbox', { name: 'Search providers' }).fill('LM Studio');
    await provider.click();
    const form = a.page.getByRole('form', { name: 'Add account' });
    await form.getByLabel('Account name').fill(name);
    await form.getByLabel('Server address').fill(models.url + '/' + name + '/v1');
    await form.getByLabel('API key (optional)').fill('fixture-' + name);
    await a.shoot('setup-' + name);
    await form.getByRole('button', { name: 'Verify and save' }).click();
    await detail.getByRole('button', { name, exact: true }).waitFor();
    assert(requests.includes(name));
  }
  async function checkAccount(name, label) {
    const account = detail.getByRole('button', { name, exact: true });
    if (await account.getAttribute('aria-expanded') !== 'true') await account.click();
    requests.length = 0;
    await detail.getByRole('button', { name: 'Test connection' }).click();
    await detail.getByText('Model list received').waitFor();
    assert(requests.includes(name));
    await a.shoot(label);
  }
  await addAccount('Work');
  await a.enroll(true);
  await b.enroll();
  // The history event stream is a fixture. Encryption, IPC, storage and
  // transfer to the second profile go through the production code.
  const passphrase = 'disposable training chat fixture';
  for (const device of [a, b]) {
    await device.page.getByText('Check for a copy', { exact: true }).click();
    await device.page.getByLabel('Copy passphrase', { exact: true }).fill(passphrase);
    if (device === a) {
      await device.page.getByLabel('Repeat passphrase').fill(passphrase);
      await device.page.getByText('Encrypt and send', { exact: true }).click();
      await device.page.getByText('Encrypted copy sent.', { exact: false }).waitFor();
    } else {
      await device.page.getByText('Import copy', { exact: true }).click();
      await device.page.getByText('Saved to Imported copies', { exact: false }).waitFor();
      const docs = await device.page.evaluate(() => window.bridge('load_documents', {}));
      assert.equal(JSON.parse(docs['skydocked-imports']).value.length, 1);
      assert.match(docs['skydocked-imports'], /training session starts at nine/);
      assert(!JSON.stringify(docs).includes(passphrase));
    }
    await device.shoot('transfer');
  }
  await tour('connected');
  await addAccount('Personal');
  await checkAccount('Personal', 'accounts');
  await home.shutDown();
  await checkAccount('Work', 'offline-work');
  await a.tab('general');
  const toggle = '[data-toggle=wordWrap]';
  await a.page.locator(toggle).click();
  await a.account();
  await a.page.getByText('Sync now', { exact: true }).click();
  await a.page.getByText('Changes waiting to sync', { exact: true }).waitFor();
  await a.shoot('pending');
  await tour('offline');
  await b.tab('general');
  const spelling = '[data-toggle=spelling]';
  await b.page.locator(spelling).click();
  await b.account();
  await b.page.getByText('Sync now', { exact: true }).click();
  await b.page.getByText('Changes waiting to sync', { exact: true }).waitFor();
  await b.shoot('pending');
  const settings = JSON.parse(readFileSync(join(home.home, 'home-account.json'), 'utf8'));
  settings.port = Number(new URL(server).port);
  writeFileSync(join(home.home, 'home-account.json'), JSON.stringify(settings));
  await home.boot();
  await a.account();
  for (const device of [a, b, a]) {
    await device.page.getByText('Sync now', { exact: true }).click();
    await device.page.getByText('Up to date', { exact: true }).waitFor();
  }
  for (const device of [a, b]) {
    await device.tab('general');
    for (const control of [toggle, spelling]) {
      assert.equal(await device.page.locator(control).getAttribute('aria-checked'), 'false', control);
    }
    const docs = await device.page.evaluate(() => window.bridge('load_documents', {}));
    assert(!JSON.stringify(docs).includes('fixture-'));
    const overview = await device.page.evaluate(() => window.bridge('provider_overview', { configuredOnly: false }));
    const names = (overview.accounts ?? []).map(account => account.label).sort();
    assert.deepEqual(names, device === a ? ['Personal', 'Work'] : []);
    const saved = JSON.parse(docs['home-preferences']);
    assert.equal(saved.attempt, undefined);
    assert.equal(saved.snapshot.appearance.wordWrap, false);
    assert.equal(saved.snapshot.appearance.spelling, false);
    await device.shoot('reconciled');
  }
  await home.shutDown();
  // Two edits to the same setting need a decision. Shut the second
  // page down offline so the order of publication is deterministic.
  const accent = color => '[data-pick="accent"] [aria-label="' + color + '"]';
  for (const [device, color] of [[a, 'Pink'], [b, 'Green']]) {
    await device.page.locator(accent(color)).click();
    await device.account();
    await device.page.getByText('Sync now', { exact: true }).click();
    await device.page.getByText('Changes waiting to sync', { exact: true }).waitFor();
  }
  await b.page.goto('about:blank');
  await home.boot();
  await a.page.getByText('Sync now', { exact: true }).click();
  await a.page.getByText('Up to date', { exact: true }).waitFor();
  await b.restart();
  await b.account();
  await b.page.getByText('Review changes from another device', { exact: true }).waitFor();
  assert.match(await b.shoot('conflict'), /This device · Green\s+Home · Pink/);
  await b.page.getByRole('button', { name: 'Use this device' }).click();
  await b.page.getByText('Up to date', { exact: true }).waitFor();
  await a.page.getByText('Sync now', { exact: true }).click();
  await a.page.getByText('Up to date', { exact: true }).waitFor();
  for (const device of [a, b]) {
    await device.tab('general');
    assert.equal(await device.page.locator(accent('Green')).getAttribute('aria-checked'), 'true');
    const docs = await device.page.evaluate(() => window.bridge('load_documents', {}));
    assert.equal(JSON.parse(docs['home-preferences']).snapshot.appearance.accent, 'Green');
    await device.shoot('resolved');
  }
  await home.shutDown();
  const { deviceId } = await b.page.evaluate(() => window.bridge('home_sync_status', {}));
  assert.match(deviceId, /^[a-f0-9]{16}$/);
  const devices = await home.runCli('home', 'sync-devices');
  assert.equal(devices.code, 0);
  assert(devices.output.includes(deviceId));
  assert.equal((await home.runCli('home', 'revoke-sync', deviceId)).code, 0);
  const accountFile = join(home.home, `home-sync-devices-${settings.account.id}.json`);
  const expired = JSON.parse(readFileSync(accountFile, 'utf8'));
  assert.equal(Object.keys(expired).length, 1);
  assert(!Object.keys(expired).some(id => id.startsWith(deviceId)));
  await home.boot();
  await b.account();
  await b.page.getByText('Sync now', { exact: true }).click();
  await b.page.getByText('Sign-in expired.', { exact: false }).waitFor();
  await b.shoot('revoked');
  await a.account();
  await a.page.getByText('Sync now', { exact: true }).click();
  await a.page.getByText('Up to date', { exact: true }).waitFor();
  await a.shoot('still-connected');
  await home.shutDown();
  for (const id of Object.keys(expired)) expired[id] = Date.now() - 1;
  writeFileSync(accountFile, JSON.stringify(expired));
  await home.boot();
  await a.page.getByText('Sync now', { exact: true }).click();
  await a.page.getByText('Sign-in expired.', { exact: false }).waitFor();
  await a.shoot('expired');
  await tour('expired');
  const disconnect = async () => {
    await a.account();
    await a.page.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await a.page.locator('[name=email]').waitFor();
  };
  await disconnect();
  await tour('disconnected');
  await a.enroll();
  await tour('reconnected');
  await disconnect();
  await a.restart();
  await a.tab('general');
  assert.equal(await a.page.locator(toggle).getAttribute('aria-checked'), 'false');
  await a.shoot('restarted');
  await tour('restarted');
  await a.tab('providers');
  await provider.click();
  await checkAccount('Personal', 'restarted-personal');
  await checkAccount('Work', 'restarted-work');
  await a.finish();
  await b.finish();
} finally {
  models.close();
  for (const child of children) child.kill();
  await browser.close();
  for (const agent of agents) await agent.shutDown();
}
