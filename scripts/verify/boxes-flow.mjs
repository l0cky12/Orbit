import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch } from '../../tools/visual/browser.mjs';
import { daemonFlow, readyHelper, root, servePage, until } from './harness.mjs';

const realHost = process.env.SKYDOCKED_BOX_TEST_HOST;
const box = `verify-${randomUUID().slice(0, 8)}`;

async function startMockEngine() {
  const child = spawn(process.execPath, ['--import', 'tsx', 'test/serve-docker-engine.ts'], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
  return readyHelper(child);
}

async function useTab(tab, { agent, step, folder, address, openDesktop }) {
  const becomes = (expression) => until(expression, () => tab.evaluate(`Boolean(${expression})`), 40_000);
  const shows = (selector) => becomes(`document.querySelector(${JSON.stringify(selector)})`);
  const hides = (selector) => becomes(`!document.querySelector(${JSON.stringify(selector)})`);
  const says = (selector, text) => becomes(`document.querySelector(${JSON.stringify(selector)})?.textContent.includes(${JSON.stringify(text)})`);
  const shoot = async (name) => {
    await tab.wait(400);
    writeFileSync(join(folder, `${name}.png`), await tab.screenshot());
  };
  const click = async (selector) => {
    await shows(selector);
    await tab.click(selector);
  };
  const fill = async (name, text) => {
    await click(`.box-form [name="${name}"]`);
    await tab.evaluate(`document.querySelector('.box-form [name="${name}"]').select()`);
    await tab.type(text);
  };
  const choose = (name, value) => tab.evaluate(`(() => {
    const select = document.querySelector('.box-form [name="${name}"]');
    select.value = ${JSON.stringify(value)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  // The form that was checked stays in the page behind the review, so only the visible one counts.
  const submit = async (confirm) => {
    const button = `[...document.querySelectorAll('.box-form [type="submit"]')].find((each) => each.offsetParent && !each.disabled && each.textContent === ${JSON.stringify(confirm)})`;
    await becomes(button);
    await tab.evaluate(`${button}.click()`);
  };
  const pickMore = async (name, label) => {
    await click(`[data-more="${name}"]`);
    const item = `[...document.querySelectorAll('[role="menuitem"]')].find((each) => each.textContent === ${JSON.stringify(label)})`;
    await becomes(item);
    await tab.evaluate(`${item}.click()`);
  };
  const isIn = (state, name = box) => shows(`[data-box="${name}"][data-state="${state}"]`);
  const placement = async () => (await agent.http('GET', '/v1/boxes/placement')).placement;
  const hosts = async () => (await agent.http('GET', '/v1/boxes')).hosts;
  const target = { host: 'homelab', box };
  const own = `${box}-own`;
  let bot;

  const readLink = async () => {
    await shows('[data-action="open-desktop"]');
    const link = await tab.evaluate('document.querySelector(\'[data-action="open-desktop"]\').href');
    assert.match(link, /^http:\/\/127\.0\.0\.1:\d+\/desktop\/vnc\.html#/);
    return link;
  };
  const closeDialog = async () => {
    await tab.key('Escape');
    await hides('.dialog-boxes');
  };

  await step('Settings shows this PC, and leads to other hosts and to BYO Cloud', async () => {
    await tab.evaluate('Skydocked.openSettings("boxes")');
    for (const place of ['[data-host="this-pc"]', '[data-action="add-host"]', '[data-action="byo-cloud"]']) await shows(place);
    await becomes('!document.querySelector(\'[data-action="scan"]\').disabled');
    await shoot('1-no-hosts');
  });
  await step('a host that does not answer is refused with the reason, and the form stays open', async () => {
    await click('[data-action="add-host"]');
    await shows('.box-form [name="platform"]');
    await choose('platform', 'docker');
    await fill('name', 'homelab');
    await fill('address', 'unix:///run/no-docker-here.sock');
    await submit('Check connection');
    await says('.box-form .boxes-trouble', 'Docker is not running at this address');
    await shoot('2-host-refused');
  });
  await step('the check saves nothing, and Save host attaches the host', async () => {
    await fill('address', address);
    await submit('Check connection');
    await says('.boxes-page', 'Host connected');
    assert.deepEqual(await hosts(), []);
    await submit('Save host');
    await shows('[data-detach="homelab"]');
  });
  await step('a new shared computer is reviewed first, and then sets itself up', async () => {
    await click('[data-action="new-computer"]');
    await shows('.box-form [name="name"]');
    await click('.box-form button.box-text');
    await shows('[data-action="scan"]');
    // A second scan would add rows late and move the buttons below them.
    assert.equal(await tab.evaluate('document.querySelector(\'[data-action="scan"]\').disabled'), false);
    await click('[data-action="new-computer"]');
    await fill('name', box);
    await shoot('3-new-computer');
    await submit('Review computer');
    await says('.box-form', 'Assign later');
    assert.deepEqual((await hosts())[0].boxes.filter(({ name }) => name === box), []);
    await submit('Create container');
    await isIn('running');
    await shoot('4-running');
  });
  if (!realHost) await step('replacing the computer during Bot selection requires a new choice', async () => {
    await click(`[data-assign="${box}"]`);
    await says('.box-form', 'Review change');
    const path = '/v1/boxes/hosts/homelab/boxes';
    const previous = (await hosts())[0].boxes.find(({ name }) => name === box);
    await agent.http('DELETE', `${path}/${box}/instances/${previous.instanceId}`);
    const { box: replacement } = await agent.http('POST', path, { name: box });
    assert.notEqual(replacement.instanceId, previous.instanceId);
    await says('.box-form', 'select it again');
    await shows('.box-form [type="submit"]:disabled');
    assert.deepEqual((await placement()).assignments, []);
    await click('.box-form button.box-text');
    await isIn('running');
  });
  await step('a new default computer names the Bots that move to it', async () => {
    await click(`[data-default="${box}"]`);
    await says('.box-form', 'Bots that follow the default');
    await shoot('5-change-default');
    await submit('Change default');
    await shows(`[data-computer="${box}"] [data-bot]`);
    bot = await tab.evaluate(`document.querySelector('[data-computer="${box}"] [data-bot]').dataset.bot`);
    assert.deepEqual((await placement()).defaultBox, target);
    // The desktop app tells agentd its Bots. A page in a browser does not.
    const { id: sessionId } = await agent.http('POST', '/v1/sessions', {});
    await agent.http('PUT', '/v1/agents', { agents: [{ id: bot, name: 'Verify', instructions: 'Help.', sessionId }] });
  });
  await step('Connect gives a desktop link on this computer that does not hold the token', async () => {
    await click(`[data-connect="${box}"]`);
    const link = await readLink();
    await shoot('6-connect');
    const { connection } = await agent.http('POST', `/v1/boxes/hosts/homelab/boxes/${box}/connect`, {});
    if (connection.phone) assert.ok(!link.includes(connection.phone.token));
    await closeDialog();
  });
  await step('a Bot has its own screen', async () => {
    await click(`[data-screen="${bot}"]`);
    const link = await readLink();
    await closeDialog();
    if (realHost) await openDesktop(link);
  });
  await step('Stop stops the computer, and Start runs it again', async () => {
    await pickMore(box, 'Stop');
    await isIn('stopped');
    await shoot('8-stopped');
    await click(`[data-start="${box}"]`);
    await isIn('running');
  });
  await step('the default computer is not deleted before its Bots have another place to work', async () => {
    await pickMore(box, 'Delete');
    await says('dialog[open].dialog-small', 'Stop using');
    await shoot('9-in-use');
    await tab.click('dialog[open].dialog-small form [type="submit"]');
    await submit('Stop using it');
    await hides(`[data-computer="${box}"] [data-bot]`);
    assert.equal((await placement()).defaultBox, null);
  });
  if (!realHost) await step('a new private reservation interrupts a second setup with a recovery action', async () => {
    await click('[data-action="roster"]');
    await click(`.box-group [data-bot="${bot}"]`);
    await click('.box-option [value="private"]');
    await shows('.box-form [name="name"]');
    const name = `${box}-peer`;
    await agent.http('POST', '/v1/boxes/hosts/homelab/provision', { name, bot, isPrivate: true });
    await says('.box-form', 'already has a private computer');
    await shows('.box-form [type="submit"]:disabled');
    await click('[data-action="review-reservation"]');
    await isIn('running', name);
    await agent.http('PUT', `/v1/boxes/placement/bots/${bot}`, { target: null });
    const peer = (await hosts())[0].boxes.find((item) => item.name === name);
    await agent.http('DELETE', `/v1/boxes/hosts/homelab/boxes/${name}/instances/${peer.instanceId}`);
    await hides(`[data-box="${name}"]`);
  });
  await step('a Bot gets a private computer from its own page', async () => {
    await click('[data-action="roster"]');
    await click(`.box-group [data-bot="${bot}"]`);
    await click('.box-option [value="private"]');
    await fill('name', own);
    await shoot('10-private');
    await submit('Review computer');
    await submit('Create container');
    await isIn('running', own);
    const { assignments, privateBoxes } = await placement();
    const expected = [{ bot, target: { host: 'homelab', box: own } }];
    assert.deepEqual([assignments, privateBoxes], [expected, expected]);
  });
  await step('the Bot moves to the shared computer, and then back to the default', async () => {
    await click(`[data-computer="${own}"] [data-bot="${bot}"]`);
    await click('.box-option [value="shared"]');
    await submit('Review change');
    await submit('Save assignment');
    await shows(`[data-computer="${box}"] [data-bot="${bot}"]`);
    assert.deepEqual((await placement()).assignments, [{ bot, target }]);
    await click(`[data-computer="${box}"] [data-bot="${bot}"]`);
    await click('.box-option [value="default"]');
    await submit('Review change');
    await submit('Save assignment');
    await hides(`[data-computer="${box}"] [data-bot="${bot}"]`);
    assert.deepEqual((await placement()).assignments, []);
  });
  await step('Delete asks first, then removes the computer', async () => {
    for (const name of [own, box]) {
      await pickMore(name, 'Delete');
      await shows('dialog[open] form .is-danger');
      await isIn('running', name);
      await tab.click('dialog[open] form .is-danger');
      await hides(`[data-box="${name}"]`);
    }
    assert.deepEqual((await hosts())[0].boxes.filter(({ name }) => name === box || name === own), []);
  });
  await step('Detach forgets the host', async () => {
    await click('[data-detach="homelab"]');
    await click('dialog[open].dialog-small form [type="submit"]');
    await hides('[data-detach="homelab"]');
    assert.deepEqual(await hosts(), []);
  });
  await step('the page reported no error', () => assert.deepEqual(tab.errors, []));
}

export const boxesFlow = daemonFlow({
  name: 'boxes',
  async run({ agent, step, folder }) {
    const engine = realHost ? { address: realHost, close() {} } : await step('mock Docker engine starts', startMockEngine);
    let page, browser;
    try {
      page = await servePage(agent);
      browser = await launch();
      const openDesktop = async (link) => {
        const desktop = await browser.page({ width: 1440, height: 900 });
        await desktop.open(link);
        await until('the desktop to appear', () => desktop.evaluate('document.documentElement.classList.contains("noVNC_connected")'));
        await desktop.wait(6_000);
        writeFileSync(join(folder, '7-desktop.png'), await desktop.screenshot());
      };
      const tab = await browser.page({ width: 1536, height: 912 });
      await tab.open(`${page.url}/?agentd&theme=dark`);
      await useTab(tab, { agent, step, folder, address: engine.address, openDesktop }).catch(async (error) => {
        writeFileSync(join(folder, 'failed.png'), await tab.screenshot());
        throw error;
      });
    } finally {
      page?.close();
      await Promise.all([browser?.close(), engine.close()]);
    }
  },
});
