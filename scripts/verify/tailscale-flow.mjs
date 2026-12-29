import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { launch } from '../../tools/visual/browser.mjs';
import { call, daemonFlow, root, servePage, until } from './harness.mjs';
import { watching } from './page.mjs';

/** The build step of verify-live makes this program, which is a Tailscale control server for tests. */
export const controlServer = join(root, 'artifacts/tailnet-control');

async function startControl() {
  const child = spawn(controlServer, { stdio: ['pipe', 'pipe', 'ignore'] });
  const [url] = await once(createInterface({ input: child.stdout }), 'line');
  return { url, close: () => child.stdin.end() };
}

// agentd runs this in place of the program that opens the browser, so the flow decides when the person signs in.
function setBrowser(agent) {
  const opened = join(agent.home, 'opened-page');
  mkdirSync(agent.programs, { recursive: true });
  writeFileSync(join(agent.programs, 'xdg-open'), `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(opened)}, process.argv[2]);\n`, { mode: 0o755 });
  return {
    hasOpened: () => existsSync(opened),
    async openedPage() {
      const url = await until('agentd to open the sign-in page', () => existsSync(opened) && readFileSync(opened, 'utf8'));
      rmSync(opened);
      return url;
    },
  };
}

// Keeps the next request to `path` in the page until `held.letGo()`, as a slow connection would.
const holdNext = (path) => `{
  const send = window.fetch;
  const held = (window.held = { answered: [] });
  window.fetch = async (url, options) => {
    if (url.endsWith(${JSON.stringify(path)}) && !held.letGo) await new Promise((letGo) => (held.letGo = letGo));
    const answer = await send(url, options);
    held.answered.push(url.split('/').at(-1));
    return answer;
  };
}`;

async function useTab(tab, { agent, step, folder }) {
  const { becomes, shows, hides, says, shoot } = watching(tab, folder);
  const browser = setBrowser(agent);
  const connector = async () => (await agent.http('GET', '/v1/connectors')).connectors.find(({ name }) => name === 'tailscale');
  const accounts = async () => (await connector()).server.accounts;
  const login = async () => (await connector()).login;
  const folders = () => readdirSync(join(agent.home, 'tailscale'));
  const signIn = async () => assert.equal((await fetch(await browser.openedPage())).status, 200);

  await step('Tailscale starts as one account that is not connected', async () => {
    await tab.key('M', { ctrl: true, shift: true });
    await shows('[data-preset="tailscale"]');
    await tab.evaluate(`document.querySelector('[data-preset="tailscale"]').scrollIntoView({ block: 'center' })`);
    await shoot('0-connected-apps');
    await tab.click('[data-preset="tailscale"]');
    await says('.connector-accounts', 'Personal tailnet · Default');
    await says('.connector-accounts', 'Not connected');
    await shows('dialog[open] .dialog-head .icon');
    await shoot('1-not-connected');
  });
  await step('Connect opens the sign-in page in the browser, and the account connects after it', async () => {
    await tab.click('[data-action="connect-account"]');
    await says('.connector-accounts', 'Connecting...');
    await shows('[data-action="cancel-sign-in"]');
    await shows('[data-action="open-sign-in"]');
    await says('body', 'Opened the Tailscale sign-in flow in your browser. Return here once it completes.');
    await shoot('2-connecting');
    await signIn();
    await shows('[data-account-state="connected"]');
    await says('.connector-page', 'Connected, 6 tools');
    await says('.connector-accounts', 'orbit-test.ts.net');
    await shoot('3-connected');
  });
  await step('Cancel ends a sign-in and keeps no account', async () => {
    await tab.click('[data-action="add-account"]');
    await browser.openedPage();
    await tab.click('[data-action="cancel-sign-in"]');
    await hides('[data-action="cancel-sign-in"]');
    assert.equal((await accounts()).length, 1);
    await until('the folder of the cancelled sign-in to go', () => folders().length === 1);
  });
  await step('Cancel also stops a sign-in whose request reaches agentd after it', async () => {
    await tab.evaluate(holdNext('/login'));
    await tab.click('[data-action="add-account"]');
    await tab.click('[data-action="cancel-sign-in"]');
    await becomes(`window.held.answered.includes('cancel')`);
    await tab.evaluate('window.held.letGo()');
    await hides('[data-action="cancel-sign-in"]');
    assert.equal(browser.hasOpened(), false);
    assert.equal(folders().length, 1);
    assert.equal((await accounts()).length, 1);
  });
  await step('Cancel ends the sign-in on the page, and also the one that is still on its way', async () => {
    await tab.evaluate(holdNext('/login'));
    await tab.click('[data-action="add-account"]');
    await agent.http('POST', '/v1/connectors/tailscale/login', {});
    await browser.openedPage();
    await shows('[data-action="open-sign-in"]');
    await tab.click('[data-action="cancel-sign-in"]');
    await until('no sign-in', async () => (await login()) === null);
    await tab.evaluate('window.held.letGo()');
    await hides('[data-action="cancel-sign-in"]');
    assert.equal(browser.hasOpened(), false);
    await until('the folder of the cancelled sign-in to go', () => folders().length === 1);
  });
  await step('a slow Cancel leaves a newer sign-in alone, and Cancel also ends one that the page did not start', async () => {
    await tab.click('[data-action="add-account"]');
    await browser.openedPage();
    await shows('[data-action="open-sign-in"]');
    await tab.evaluate(holdNext('/login/cancel'));
    await tab.click('[data-action="cancel-sign-in"]');
    await becomes('window.held.letGo');
    const newer = (await agent.http('POST', '/v1/connectors/tailscale/login', {})).connector.login;
    await browser.openedPage();
    await tab.evaluate('window.held.letGo()');
    await becomes(`window.held.answered.includes('cancel')`);
    assert.deepEqual(await login(), newer);
    await tab.click('[data-action="cancel-sign-in"]');
    await hides('[data-action="cancel-sign-in"]');
    assert.equal(await login(), null);
    await until('the folders of the cancelled sign-ins to go', () => folders().length === 1);
  });
  await step('a second account connects, and becomes the default', async () => {
    await tab.click('[data-action="add-account"]');
    await signIn();
    await until('the second account', async () => (await accounts()).filter(({ status }) => status === 'connected').length === 2);
    const [first, second] = await accounts();
    assert.notEqual(first.login, second.login);
    await shows('[data-action="make-default"]');
    await shoot('4-two-accounts');
    await tab.click('[data-action="make-default"]');
    await says(`.connector-accounts [data-account="${second.id}"]`, ' · Default');
    assert.equal((await accounts())[0].id, second.id);
  });
  await step('a Bot sees both accounts and pings the device of the other one', async () => {
    const session = await agent.cli('new', 'tailnet');
    const run = async (tool, input) => {
      await agent.cli('send', session, call(`mcp__tailscale__${tool}`, input));
      return agent.cli('approve', ...(await agent.nextApproval()));
    };
    const status = await run('status', {});
    for (const { login } of await accounts()) assert.ok(status.includes(login), status);
    // The control server numbers devices in order, so this is the first account's device.
    assert.match(await run('ping', { host: '100.64.0.1' }), /\[ok\].*"reachable":true/);
  });
  await step('each account has its own private folder, and stays signed in after a restart', async () => {
    for (const name of folders()) assert.equal(statSync(join(agent.home, 'tailscale', name)).mode & 0o777, 0o700);
    await agent.shutDown();
    await agent.boot();
    await until('both accounts to connect again', async () => (await accounts()).every(({ status }) => status === 'connected'));
    assert.equal(browser.hasOpened(), false);
  });
  await step('the page recovers from the restart', async () => {
    await hides('.connector-trouble');
    await says('.connector-page', 'Connected, 6 tools');
    await hides('[data-account-state]:not([data-account-state="connected"])');
  });
  await step('Remove signs an account out and deletes its folder', async () => {
    await tab.click('[data-action="remove-account"]');
    await shows('dialog[open] form .is-danger');
    await shoot('5-remove');
    await tab.click('dialog[open] form .is-danger');
    await until('one account', async () => (await accounts()).length === 1);
    await until('one folder', () => folders().length === 1);
  });
  await step('the page reported no error', () => assert.deepEqual(tab.errors, []));
}

export const tailscaleFlow = {
  name: 'tailscale',
  async run(context) {
    const control = await startControl();
    const flow = daemonFlow({
      name: 'tailscale',
      causes: ['connect a Tailscale account'],
      config: () => ({ tailscaleControlUrl: control.url }),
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
    try {
      await flow.run(context);
    } finally {
      control.close();
    }
  },
};
