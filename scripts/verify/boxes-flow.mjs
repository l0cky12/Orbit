import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { launch } from '../../tools/visual/browser.mjs';
import { daemonFlow, root, servePage, until } from './harness.mjs';

const realHost = process.env.ORBIT_BOX_TEST_HOST;
const box = `verify-${randomUUID().slice(0, 8)}`;

async function startMockEngine() {
  const child = spawn(process.execPath, ['--import', 'tsx', 'test/serve-docker-engine.ts'], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
  const [address] = await once(createInterface({ input: child.stdout }), 'line');
  return { address, close: () => child.kill() };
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
  const fill = async (name, text) => {
    await tab.click(`.dialog-boxes [name="${name}"]`);
    await tab.evaluate(`document.querySelector('.dialog-boxes [name="${name}"]').select()`);
    await tab.type(text);
  };
  const submit = () => tab.click('.dialog-boxes [type="submit"]');
  const isIn = (state) => shows(`[data-box="${box}"][data-state="${state}"]`);

  await step('Settings offers a server and this computer as hosts', async () => {
    await tab.evaluate('Orbit.openSettings("boxes")');
    for (const place of ['remote', 'local']) await shows(`[data-attach="${place}"]`);
    await shoot('1-no-hosts');
  });
  await step('a host that does not answer is refused with the reason, and the form stays open', async () => {
    await tab.click('[data-attach="local"]');
    await fill('name', 'homelab');
    await fill('address', 'unix:///run/no-docker-here.sock');
    await submit();
    await says('.dialog-boxes .boxes-trouble', 'Docker is not running at this address');
    await shoot('2-host-refused');
  });
  await step('a host that answers is attached', async () => {
    await fill('address', address);
    await submit();
    await shows('[data-create="homelab"]');
    await hides('.dialog-boxes');
  });
  await step('a new box starts and then runs', async () => {
    await tab.click('[data-create="homelab"]');
    await fill('name', box);
    await shoot('3-new-box');
    await submit();
    await isIn('running');
    await shoot('4-running');
  });
  await step('Connect gives a desktop link on this computer that does not hold the token', async () => {
    await tab.click(`[data-connect="${box}"]`);
    await shows('[data-action="open-desktop"]');
    await shoot('5-connect');
    const link = await tab.evaluate('document.querySelector(\'[data-action="open-desktop"]\').href');
    assert.match(link, /^http:\/\/127\.0\.0\.1:\d+\/desktop\/vnc\.html#/);
    const { connection } = await agent.http('POST', `/v1/boxes/hosts/homelab/boxes/${box}/connect`, {});
    if (connection.phone) assert.ok(!link.includes(connection.phone.token));
    await tab.key('Escape');
    await hides('.dialog-boxes');
    if (realHost) await openDesktop(link);
  });
  await step('Stop stops the box, and Start runs it again', async () => {
    await tab.click(`[data-stop="${box}"]`);
    await isIn('stopped');
    await shoot('7-stopped');
    await tab.click(`[data-start="${box}"]`);
    await isIn('running');
  });
  await step('Delete asks first, then removes the box', async () => {
    await tab.click(`[data-delete="${box}"]`);
    await shoot('8-delete');
    await isIn('running');
    await tab.click('dialog[open] form .is-danger');
    await hides(`[data-box="${box}"]`);
    assert.deepEqual((await agent.http('GET', '/v1/boxes')).hosts[0].boxes.filter(({ name }) => name === box), []);
  });
  await step('Detach forgets the host', async () => {
    await tab.click('[data-detach="homelab"]');
    await tab.click('dialog[open] form [type="submit"]');
    await hides('[data-detach="homelab"]');
    assert.deepEqual((await agent.http('GET', '/v1/boxes')).hosts, []);
  });
  await step('the page reported no error', () => assert.deepEqual(tab.errors, []));
}

export const boxesFlow = daemonFlow({
  name: 'boxes',
  async run({ agent, step, folder }) {
    const engine = realHost ? { address: realHost, close() {} } : await startMockEngine();
    const [page, browser] = await Promise.all([servePage(agent), launch()]);
    const openDesktop = async (link) => {
      const desktop = await browser.page({ width: 1440, height: 900 });
      await desktop.open(link);
      await until('the desktop to appear', () => desktop.evaluate('document.documentElement.classList.contains("noVNC_connected")'));
      await desktop.wait(1_500);
      writeFileSync(join(folder, '6-desktop.png'), await desktop.screenshot());
    };
    try {
      const tab = await browser.page({ width: 1536, height: 912 });
      await tab.open(`${page.url}/?agentd&theme=dark`);
      await useTab(tab, { agent, step, folder, address: engine.address, openDesktop });
    } finally {
      await browser.close();
      page.close();
      engine.close();
    }
  },
});
