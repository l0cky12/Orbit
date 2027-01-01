import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch } from '../../tools/visual/browser.mjs';
import { Agent, call, daemonFlow, root, servePage, until } from './harness.mjs';

/* Made up. None of them opens anything. */
const STRIPE_KEY = 'sk_test_madeUpForTheVaultFlow01';
const PASSWORD = 'made-Up/Pa55word,"quoted"';
const TOTP_BYTES = Buffer.from('12345678901234567890');
const TOTP_KEY = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const PASSPHRASE = 'made up passphrase';
const SECRETS = [STRIPE_KEY, PASSWORD, 'made-Up/Pa55word', TOTP_KEY, PASSPHRASE];

const ENV_FILE = `# from a project\nSTRIPE_SECRET_KEY=${STRIPE_KEY}\nEMPTY=\nNODE_ENV=production\n`;
const CSV_FILE = [
  'Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes',
  `GitHub,https://github.com/login,ana,"${PASSWORD.replaceAll('"', '""')}",otpauth://totp/GitHub?secret=${TOTP_KEY},false,false,,`,
  'No password,https://empty.example,ana,,,false,false,,',
].join('\n');

/** RFC 6238 again, apart from the code under test. */
function codeAt(seconds) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(seconds / 30)));
  const digest = createHmac('sha1', TOTP_BYTES).update(counter).digest();
  return String((digest.readUInt32BE(digest.at(-1) & 0xf) & 0x7fffffff) % 1e6).padStart(6, '0');
}

async function useTab(tab, { agent, step, folder, other }) {
  const becomes = (expression) => until(expression, () => tab.evaluate(`Boolean(${expression})`));
  const shows = (selector) => becomes(`document.querySelector(${JSON.stringify(selector)})`);
  const says = (selector, text) => becomes(`document.querySelector(${JSON.stringify(selector)})?.textContent.includes(${JSON.stringify(text)})`);
  const click = async (selector) => {
    await shows(`${selector}:enabled`);
    await tab.click(selector);
  };
  const shoot = async (name) => {
    for (const theme of ['dark', 'light']) {
      await tab.evaluate(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
      await tab.wait(300);
      writeFileSync(join(folder, `${name}-${theme}.png`), await tab.screenshot());
    }
  };
  const chooseFile = (name, text) =>
    tab.evaluate(`(() => {
      const input = document.querySelector('[data-vault-file]');
      const chosen = new DataTransfer();
      chosen.items.add(new File([${JSON.stringify(text)}], ${JSON.stringify(name)}));
      input.files = chosen.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
  const importFile = async (name, text, first, shot) => {
    await click('[data-action="add-entry"]');
    await click('.vault-menu [role="menuitem"]:last-child');
    await shows('[data-vault-file]');
    await chooseFile(name, text);
    await says('tr[data-status="new"]', first);
    await shoot(shot);
    await click('[data-action="save-import"]');
    await becomes(`!document.querySelector('[data-action="save-import"]')`);
  };
  // The previous Settings dialog can still be in the DOM during its exit animation.
  const settings = 'dialog.dialog-settings[open]';
  const lockButton = `${settings} [data-action="toggle-vault-lock"]`;
  const toggleLock = async () => {
    await shows(`${lockButton}:enabled[aria-disabled="false"]`);
    await tab.evaluate(`document.querySelector('${lockButton}').focus()`);
    assert.ok(await tab.evaluate(`document.activeElement.matches('${lockButton}')`));
    await tab.key('Enter');
  };
  const { client } = agent;

  await step('Settings shows an empty Vault', async () => {
    await tab.evaluate('Skydocked.openSettings("vault")');
    await shows('.vault-empty');
    await shoot('1-empty');
  });
  await step('a .env file is previewed and saved, without its blank and its setting', async () => {
    await importFile('.env', ENV_FILE, 'STRIPE_SECRET_KEY', '2-import-env');
    await shows('[data-entry="STRIPE_SECRET_KEY"]');
    const { entries } = await agent.http('GET', '/v1/vault');
    assert.deepEqual(entries.map(({ title }) => title), ['STRIPE_SECRET_KEY']);
  });
  await step('a 1Password CSV is previewed and saved, without the row that has no password', async () => {
    await importFile('1password.csv', CSV_FILE, 'GitHub', '3-import-csv');
    await click('[data-vault-tab="login"]');
    await shows('[data-entry="GitHub"]');
    const { entries } = await agent.http('GET', '/v1/vault');
    assert.deepEqual(entries.map(({ title }) => title), ['GitHub', 'STRIPE_SECRET_KEY']);
  });
  await step('the login shows the 2FA code that RFC 6238 gives for this moment', async () => {
    await click('[data-entry="GitHub"]');
    await becomes(`/^\\d{3} \\d{3}$/.test(document.querySelector('[data-code]')?.textContent)`);
    const before = codeAt(Date.now() / 1_000);
    const shown = (await tab.evaluate(`document.querySelector('[data-code]').textContent`)).replace(' ', '');
    assert.ok([before, codeAt(Date.now() / 1_000), codeAt(Date.now() / 1_000 - 2)].includes(shown), `${shown} is not ${before}`);
    await shoot('4-code');
    await click('.vault-view .is-solid');
  });
  await step('a Bot cannot copy the key, password or code into a file', async () => {
    const { id } = await client.call('POST', '/v1/sessions', { title: 'Scout' });
    const permissions = await client.call('GET', '/v1/permissions');
    await client.call('PUT', '/v1/permissions', { ...permissions, mode: 'run' });
    const names = ['STRIPE_SECRET_KEY', 'GITHUB_PASSWORD', 'GITHUB_TOTP'].map((name) => `{{secret:${name}}}`);
    await client.call('POST', `/v1/sessions/${id}/messages`, { text: call('write_file', { path: 'typed.txt', content: names.join('|') }) });
    await until('the call to end', async () => (await agent.results(id)).length === 1);
    assert.equal((await agent.results(id))[0].status, 'denied');
    assert.equal(existsSync(join(agent.home, 'workspace/typed.txt')), false);
    await client.call('PUT', '/v1/permissions', permissions);
  });
  await step('locking after reopening Settings hides the entries and unlocking restores them', async () => {
    await click(`${settings} > .dialog-close`);
    await becomes(`!document.querySelector('${settings}')`);
    await tab.evaluate('Skydocked.openSettings("vault")');
    await toggleLock();
    await says(lockButton, 'Unlock Vault');
    await becomes(`!document.querySelector('${settings} [data-entry]')`);
    assert.deepEqual(await agent.http('GET', '/v1/vault'), { locked: true, entries: [], presets: [] });
    await shoot('5-locked');
    await toggleLock();
    await shows(`${settings} [data-entry="STRIPE_SECRET_KEY"]`);
    await shoot('5-unlocked');
  });
  await step('the encrypted backup opens on a new Skydocked with its passphrase only', async () => {
    const { bundle } = await client.call('POST', '/v1/vault/backup', { passphrase: PASSPHRASE });
    for (const text of [...SECRETS, 'GitHub', 'ana']) assert.equal(bundle.includes(`"${text}"`), false);
    await other.boot();
    await assert.rejects(other.client.call('POST', '/v1/vault/restore', { bundle, passphrase: 'a wrong passphrase' }), /does not open the backup/);
    assert.deepEqual((await other.client.call('GET', '/v1/vault')).entries, []);
    assert.equal(readdirSync(other.home).includes('vault.enc'), false);
    assert.deepEqual(await other.client.call('POST', '/v1/vault/restore', { bundle, passphrase: PASSPHRASE }), { added: 2, updated: 0, unchanged: 0 });
    assert.deepEqual((await other.client.call('GET', '/v1/vault')).entries.map(({ title }) => title), ['GitHub', 'STRIPE_SECRET_KEY']);

    await tab.click('.vault-tools summary');
    await click('[data-action="restore-vault"]');
    await shows('.dialog-small [name="passphrase"]');
    await chooseFile('skydocked-vault.json', bundle);
    await tab.click('.dialog-small [name="passphrase"]');
    await tab.type('a wrong passphrase');
    await click('.dialog-small [type="submit"]');
    await says('.dialog-small [role="alert"]', 'does not open the backup');
    await shoot('6-wrong-passphrase');
    await tab.key('Escape');
  });
  await step('no file, log or answer holds a secret, and neither does the page', async () => {
    const files = [agent, other].flatMap(({ home }) => readdirSync(home, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()));
    const written = files.map((entry) => readFileSync(join(entry.parentPath, entry.name), 'latin1'));
    const said = [readFileSync(join(folder, 'daemon.log'), 'utf8'), JSON.stringify(await agent.http('GET', '/v1/vault')), await tab.evaluate('document.documentElement.outerHTML + JSON.stringify({ ...localStorage })')];
    for (const secret of SECRETS) for (const text of [...written, ...said]) assert.equal(text.includes(secret), false);
  });
  await step('the page reported no error', () => assert.deepEqual(tab.errors, []));
}

export const vaultFlow = daemonFlow({
  name: 'vault',
  async run({ agent, step, folder }) {
    const other = new Agent({ entry: join(root, 'dist/main.js'), folder });
    const [page, browser] = await Promise.all([servePage(agent), launch()]);
    try {
      const tab = await browser.page({ width: 1536, height: 912 });
      await tab.open(`${page.url}/?agentd&theme=dark`);
      await useTab(tab, { agent, step, folder, other });
    } finally {
      await other.close();
      await browser.close();
      page.close();
    }
  },
});
