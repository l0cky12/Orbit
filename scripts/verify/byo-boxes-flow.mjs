import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch } from '../../tools/visual/browser.mjs';
import { daemonFlow, root, servePage, until } from './harness.mjs';

/* The stand-ins in test/fake-clouds.ts accept only these. */
const FLY_TOKEN = 'fm2_flyOrganizationTokenForTests,fm2_flyDischargeTokenForTests';
const HETZNER_TOKEN = 'hetznerProjectTokenForTests0123456789';
const TAILSCALE_KEY = 'tskey-auth-kTests-0123456789abcdef';
const WRONG_TOKEN = 'fm2_aTokenThatFlyDoesNotAccept';

async function useTab(tab, { agent, step, folder }) {
  const becomes = (expression) => until(expression, () => tab.evaluate(`Boolean(${expression})`));
  const shows = (selector) => becomes(`document.querySelector(${JSON.stringify(selector)})`);
  const hides = (selector) => becomes(`!document.querySelector(${JSON.stringify(selector)})`);
  const says = (selector, text) => becomes(`document.querySelector(${JSON.stringify(selector)})?.textContent.includes(${JSON.stringify(text)})`);
  const shoot = async (name) => {
    await tab.wait(400);
    writeFileSync(join(folder, `${name}.png`), await tab.screenshot());
  };
  const inCloud = (cloud, selector) => `[data-cloud="${cloud}"] ${selector}`;
  const click = async (selector) => {
    await shows(`${selector}:enabled`);
    await tab.click(selector);
  };
  const paste = async (selector, text) => {
    await click(selector);
    await tab.type(text);
  };
  const saveToken = async (cloud, token) => {
    await paste(inCloud(cloud, '[name="token"]'), token);
    await click(inCloud(cloud, '.byo-token button'));
  };
  const confirm = () => click('.dialog-small [type="submit"]');
  const boxIs = (cloud, state) => shows(inCloud(cloud, `[data-box="skydocked"] [data-state="${state}"]`));

  await step('Settings shows both clouds with their price, and no token yet', async () => {
    await tab.evaluate('Skydocked.openSettings("boxes", "BYO Cloud")');
    for (const cloud of ['fly', 'hetzner']) await says(`[data-cloud="${cloud}"]`, 'Not connected');
    await shoot('1-not-connected');
  });
  await step('a token that Fly.io refuses is not saved, and the reason does not repeat it', async () => {
    await saveToken('fly', WRONG_TOKEN);
    await says(inCloud('fly', '[role="alert"]'), 'Fly.io');
    assert.equal(await tab.evaluate(`document.body.textContent.includes(${JSON.stringify(WRONG_TOKEN)})`), false);
    await shoot('2-token-refused');
  });
  await step('a box on Fly.io is created in one form that shows its cost', async () => {
    await saveToken('fly', FLY_TOKEN);
    await click(inCloud('fly', '[data-action="create-box"]'));
    await says('.byo-price', '$0.019 an hour');
    await shoot('3-create-on-fly');
    await confirm();
    await boxIs('fly', 'running');
    await shoot('4-fly-running');
  });
  await step('Connect gives a link to the desktop of the box', async () => {
    await click(inCloud('fly', '[data-action="connect-box"]'));
    await shows('.dialog-byo [data-action="open-desktop"][href^="https://skydocked-box-skydocked-"]');
    await shoot('5-connect');
    await tab.key('Escape');
    await hides('.dialog-byo');
  });
  await step('Stop puts the box to sleep and shows what it still costs, and Start wakes it', async () => {
    await click(inCloud('fly', '[data-action="stop-box"]'));
    await boxIs('fly', 'stopped');
    await says(inCloud('fly', '.byo-cost'), 'No compute cost while asleep');
    await shoot('6-fly-stopped');
    await click(inCloud('fly', '[data-action="start-box"]'));
    await boxIs('fly', 'running');
  });
  await step('a box on Hetzner takes a Tailscale key', async () => {
    await saveToken('hetzner', HETZNER_TOKEN);
    await click(inCloud('hetzner', '[data-action="create-box"]'));
    await paste('.dialog-byo [name="tailscaleKey"]', TAILSCALE_KEY);
    await shoot('7-create-on-hetzner');
    await confirm();
    await boxIs('hetzner', 'running');
    await tab.evaluate(`document.querySelector('[data-cloud="hetzner"]').scrollIntoView({ block: 'end' })`);
    await shoot('8-both-running');
  });
  await step('the page is readable in the light theme', async () => {
    await tab.evaluate(`document.documentElement.dataset.theme = 'light'`);
    await shoot('8-light');
    await tab.evaluate(`document.documentElement.dataset.theme = 'dark'`);
  });
  await step('Destroy asks first, and then deletes the box', async () => {
    await click(inCloud('fly', '[data-action="destroy-box"]'));
    await says('.dialog-small', 'all its files');
    await shoot('9-destroy');
    await confirm();
    await hides(inCloud('fly', '[data-box="skydocked"]'));
    const { clouds } = await agent.http('GET', '/v1/byo-boxes');
    assert.deepEqual(clouds.map(({ status }) => status.boxes.length), [0, 1]);
  });
  await step('the Vault page lists the stored tokens, and Remove forgets one', async () => {
    await click('[data-page="vault"]');
    await tab.click('.vault-tools summary');
    await says('.settings-page', 'Hetzner Cloud API token');
    await shoot('10-vault');
    await click('[data-page="boxes"]');
    await click('[data-action="byo-cloud"]');
    await click(inCloud('hetzner', '[data-action="remove-token"]'));
    await says('.dialog-small', 'keep costing money');
    await confirm();
    await says('[data-cloud="hetzner"]', 'Not connected');
  });
  await step('no file, log or answer of agentd holds a token', async () => {
    const files = readdirSync(agent.home, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
    const written = files.map((entry) => readFileSync(join(entry.parentPath, entry.name), 'latin1')).join('\n');
    const said = readFileSync(join(folder, 'daemon.log'), 'utf8') + JSON.stringify(await agent.http('GET', '/v1/byo-boxes'));
    for (const secret of [FLY_TOKEN, ...FLY_TOKEN.split(','), WRONG_TOKEN, HETZNER_TOKEN, TAILSCALE_KEY]) {
      assert.equal(written.includes(secret), false);
      assert.equal(said.includes(secret), false);
    }
  });
  await step('the page reported no error', () => assert.deepEqual(tab.errors, []));
}

const flow = daemonFlow({
  name: 'byo-boxes',
  async run({ agent, step, folder }) {
    const [page, browser] = await Promise.all([servePage(agent), launch()]);
    try {
      const tab = await browser.page({ width: 1536, height: 912 });
      await tab.open(`${page.url}/?agentd&theme=dark`);
      await useTab(tab, { agent, step, folder });
    } finally {
      await browser.close();
      page.close();
    }
  },
});

export const byoBoxesFlow = { ...flow, run: (options) => flow.run({ ...options, entry: join(root, 'test/cloud-daemon.mjs') }) };
