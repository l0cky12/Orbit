import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createPublicKey, verify } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream, existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { launch } from '../../tools/visual/browser.mjs';
import { daemonFlow, root, servePage, until } from './harness.mjs';

const email = 'verify@example.com';
const password = 'verify-live cloud password';

/** A checkout of the private Skydocked-cloud repository. The checks that use the control plane need it. */
export const cloudSource = process.env.SKYDOCKED_CLOUD && resolve(root, process.env.SKYDOCKED_CLOUD);

let installing;
export const installCloud = () => installing ??= install();

async function install() {
  if (existsSync(join(cloudSource, 'node_modules'))) return;
  const [code] = await once(spawn('npm', ['ci', '--silent'], { cwd: cloudSource, stdio: 'inherit' }), 'close');
  assert.equal(code, 0, `npm ci failed in ${cloudSource}`);
}

async function startCloud(folder) {
  await installCloud();
  const child = spawn(process.execPath, [join(cloudSource, 'test/stand-in.ts')], { stdio: ['pipe', 'pipe', 'pipe'] });
  child.stderr.pipe(createWriteStream(join(folder, 'control-plane.log')));
  const closed = once(child, 'close');
  const first = once(createInterface({ input: child.stdout }), 'line').then(([line]) => JSON.parse(line));
  const failed = closed.then(() => {
    throw new Error('the control plane did not start: read control-plane.log');
  });
  failed.catch(() => {});
  const addresses = await Promise.race([first, failed]);
  return {
    ...addresses,
    async stop() {
      child.stdin.end();
      await closed;
    },
  };
}

async function claimsOf(token, cloud) {
  const { keys } = await (await fetch(`${cloud.cloud}/.well-known/jwks.json`)).json();
  const [head, payload, signature] = token.split('.');
  assert.ok(verify(null, Buffer.from(`${head}.${payload}`), createPublicKey({ key: keys[0], format: 'jwk' }), Buffer.from(signature, 'base64url')));
  return JSON.parse(Buffer.from(payload, 'base64url').toString());
}

async function useCloud(tab, { agent, step, folder, cloud }) {
  const shows = (selector) => until(selector, () => tab.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`));
  const says = (text) => until(`the page to say ${text}`, () => tab.evaluate(`document.querySelector('.cloud')?.textContent.includes(${JSON.stringify(text)})`));
  const shoot = async (name) => {
    await tab.wait(400);
    writeFileSync(join(folder, `${name}.png`), await tab.screenshot());
  };
  const opened = () => until('a page to open', () => tab.evaluate('globalThis.opened.shift()'));
  const visit = async (url) => assert.equal((await fetch(url)).status, 200);
  const comeBack = () => tab.evaluate('void dispatchEvent(new Event("focus"))');
  const create = async (number) => {
    await shows('[data-action="cloud-create"]:not(:disabled)');
    await tab.click('[data-action="cloud-create"]');
    await until(`Box ${number}`, () => tab.evaluate(`document.querySelectorAll('[data-open-box]').length === ${number}`));
  };
  const machines = async () => {
    const { account } = await agent.http('GET', '/v1/cloud');
    return Promise.all(
      account.boxes.map(async ({ id }) => {
        const answer = await fetch(`${cloud.fly}/v1/apps/orbit-box-${id}/machines`, { headers: { authorization: `Bearer ${cloud.flyToken}` } });
        return (await answer.json())[0].state;
      }),
    );
  };

  await tab.evaluate('globalThis.opened = []; globalThis.open = (url) => void globalThis.opened.push(url)');
  await step('Settings asks for an account', async () => {
    await tab.evaluate('Skydocked.openSettings("account")');
    await shows('.cloud-sign-in');
    await shoot('1-signed-out');
  });
  await step('a new account sees the plans, and no box', async () => {
    await tab.click('.cloud-sign-in .is-bare');
    await tab.click('.cloud-sign-in [name="email"]');
    await tab.type(email);
    await tab.click('.cloud-sign-in [name="password"]');
    await tab.type(password);
    await tab.click('.cloud-sign-in [type="submit"]');
    await says('Choose a plan');
    await shoot('2-plans');
  });
  await step('a payment in the browser gives the plan and its quota', async () => {
    await tab.click('[data-plan="pro"]');
    await visit(await opened());
    await comeBack();
    await says('0 / 3 boxes');
  });
  await step('one click creates a box, up to the quota', async () => {
    await create(1);
    await says('1 / 3 boxes');
    await shoot('3-one-of-three');
    await create(2);
    await create(3);
    await says('3 / 3 boxes');
    await says('Team has room for 10 boxes');
    await shoot('4-full');
    await assert.rejects(agent.http('POST', '/v1/cloud', { kind: 'create_box', name: 'Box 4' }), /Your plan includes 3 boxes/);
    assert.deepEqual(await machines(), ['started', 'started', 'started']);
  });
  await step('Open leads straight to the box, with a signed token for two minutes', async () => {
    await tab.click('[data-open-box]');
    const page = new URL(await opened());
    const id = /^orbit-box-(\w+)\.fly\.dev$/.exec(page.hostname)[1];
    assert.equal(page.pathname, '/connect');
    const claims = await claimsOf(page.hash.replace('#token=', ''), cloud);
    assert.deepEqual([claims.aud, claims.iss, claims.exp - claims.iat], [`orbit-box:${id}`, 'https://cloud.skydocked.test', 120]);
  });
  let portal;
  await step('Upgrade leads to the billing portal, and a larger plan makes room', async () => {
    await tab.click('[data-action="cloud-upgrade"]');
    portal = await opened();
    await visit(`${portal}?price=price_team`);
    await comeBack();
    await says('3 / 10 boxes');
  });
  await step('a failed payment keeps the boxes on and stops new ones', async () => {
    await visit(`${portal}?status=past_due`);
    await comeBack();
    await says('Your last payment failed');
    await shows('[data-action="cloud-create"]:disabled');
    assert.deepEqual(await machines(), ['started', 'started', 'started']);
    await shoot('5-payment-failed');
  });
  await step('a canceled plan pauses every box', async () => {
    await visit(`${portal}?status=canceled`);
    await comeBack();
    await says('Your plan has ended');
    await says('Paused');
    await until('the machines to stop', async () => (await machines()).every((state) => state === 'stopped'));
    assert.equal(await tab.evaluate('document.querySelectorAll("[data-open-box]").length'), 0);
    await shoot('6-ended');
  });
  await step('a new payment starts the boxes again', async () => {
    await tab.click('[data-plan="pro"]');
    await visit(await opened());
    await comeBack();
    await until('the boxes to run', () => tab.evaluate('document.querySelectorAll("[data-open-box]").length === 3'));
    assert.deepEqual(await machines(), ['started', 'started', 'started']);
  });
  await step('sign out ends the session', async () => {
    await tab.click('[data-action="cloud-sign-out"]');
    await shows('.cloud-sign-in');
    assert.deepEqual(await agent.http('GET', '/v1/cloud'), { state: 'signed_out' });
  });
  await step('the page reported no error', () => assert.deepEqual(tab.errors, []));
}

export const cloudFlow = {
  name: 'cloud',
  async run(context) {
    const cloud = await context.step('the control plane starts with a pretend Stripe and Fly.io', () => startCloud(context.folder));
    const flow = daemonFlow({
      name: 'cloud',
      config: () => ({ cloudUrl: cloud.cloud }),
      async run({ agent, step, folder }) {
        const [page, browser] = await Promise.all([servePage(agent), launch()]);
        try {
          const tab = await browser.page({ width: 1280, height: 860 });
          await tab.open(`${page.url}/?agentd&theme=dark`);
          await useCloud(tab, { agent, step, folder, cloud });
        } finally {
          await browser.close();
          page.close();
        }
      },
    });
    try {
      await flow.run(context);
    } finally {
      await cloud.stop();
    }
  },
};
