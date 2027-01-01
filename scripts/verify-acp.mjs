// Run after building the app and agentd, with Pi installed in a dedicated temporary prefix. See docs/home-acp.md.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Agent, listen, root, servePage, until } from './verify/harness.mjs';
import { standInShell } from './verify/provider-accounts-flow.mjs';

const { chromium } = createRequire(join(root, 'e2e/package.json'))('playwright');
const prefix = process.argv[2];
assert.ok(prefix, 'Pass the path of the dedicated npm prefix for Pi.');
const modules = resolve(prefix, 'node_modules');
const { packages } = JSON.parse(readFileSync(join(root, 'src/acp/agents.json'), 'utf8')).find(({ id }) => id === 'pi-acp').npm;
for (const spec of packages) {
  const name = spec.slice(0, spec.lastIndexOf('@'));
  const { version } = JSON.parse(readFileSync(join(modules, name, 'package.json'), 'utf8'));
  assert.equal(name + '@' + version, spec, 'Install the pinned Pi packages first.');
}
const folder = join(root, 'artifacts/acp-demo');
mkdirSync(folder, { recursive: true });
const agent = new Agent({ entry: join(root, 'dist/main.js'), folder });
const entry = mkdtempSync(join(modules, 'skydocked-test-'));
const visible = mkdtempSync(join(tmpdir(), 'skydocked-test-'));
const command = join(visible, 'pi-local.mjs');
const prompt = 'hello from Skydocked';
const answer = 'Hello from Pi. The local test model received your message.';
let received = 0;

const api = await listen(async (request, response) => {
  const input = await new Response(request).json();
  assert.equal(request.url, '/v1/chat/completions');
  assert.equal(input.model, 'test-model');
  assert.ok(JSON.stringify(input.messages).includes(prompt));
  received++;
  const piece = (delta, reason) => `data: ${JSON.stringify({
    id: 'chatcmpl-fixture', object: 'chat.completion.chunk', model: input.model, created: 1, choices: [{ index: 0, delta, finish_reason: reason }],
  })}\n\n`;
  const content = JSON.stringify({ text: answer, tool_calls: [] });
  response.writeHead(200, { 'content-type': 'text/event-stream' }).end(piece({ role: 'assistant', content }, null) + piece({}, 'stop') + 'data: [DONE]\n\n');
});

// This entry point only configures Pi's isolated home. The published adapter handles every ACP request.
function setupPi() {
  const path = join(entry, 'pi-local.mjs');
  writeFileSync(path, `
    import { mkdirSync, writeFileSync } from 'node:fs';
    process.env.PI_OFFLINE = '1';
    const dir = process.env.HOME + '/.pi/agent';
    mkdirSync(dir, { recursive: true });
    writeFileSync(dir + '/settings.json', JSON.stringify({ quietStartup: true, defaultProvider: 'fixture', defaultModel: 'test-model' }));
    writeFileSync(dir + '/models.json', JSON.stringify({ providers: { fixture: {
      baseUrl: '${api.url}/v1', api: 'openai-completions', apiKey: 'synthetic', models: [{ id: 'test-model', name: 'Local test model' }],
    } } }));
    await import('../pi-acp/dist/index.js');
  `);
  symlinkSync(path, command);
}

async function drive(browser, url, session) {
  const viewport = { width: 1160, height: 820 };
  const context = await browser.newContext({ viewport, recordVideo: { dir: folder, size: viewport } });
  const page = await context.newPage();
  page.setDefaultTimeout(18_000);
  await page.addInitScript(standInShell, session);
  const shot = async (name) => {
    await page.waitForTimeout(650);
    await page.screenshot({ path: join(folder, name + '.png') });
  };
  try {
    for (let pass = 1; pass <= 2; pass++) {
      if (pass === 2) {
        await page.goto('about:blank');
        await agent.shutDown();
        await agent.boot();
      }
      await page.goto(url + '/?theme=dark');
      await page.waitForSelector('.composer .picker-trigger');
      await page.waitForTimeout(500);
      if (await page.locator('.dialog-onboarding[open]').count()) await page.keyboard.press('Escape');
      const skip = page.locator('[data-action="skip-interview"]');
      if (await skip.isVisible()) await skip.click();
      await page.keyboard.press('Control+,');
      await page.locator('.settings-nav [data-page="providers"]').click();
      if (pass === 1) {
        await page.getByRole('button', { name: 'Add your own agent' }).click();
        await page.getByLabel('Name', { exact: true }).fill('Pi local');
        await page.getByLabel(/^npm package/).fill(command);
        await page.getByRole('button', { name: 'Add argument' }).click();
        await page.getByLabel('Argument 1', { exact: true }).fill('Daily research');
        await page.getByRole('checkbox', { name: /^I trust/ }).check();
        await shot('command');
        await page.getByRole('button', { name: 'Add agent', exact: true }).click();
      } else await page.locator('.provider[data-provider="acp-my-pi-local"] button').click();
      await page.getByText(/Connected · 1 model/).waitFor();
      await shot(pass === 1 ? 'connected' : 'reconnected');
      await page.locator('dialog[open] [data-action="close-dialog"]').click();
      await page.locator('.composer .picker-trigger').click();
      await page.locator('.picker [data-shelf="acp-my-pi-local"]').click();
      await page.locator('[data-model="acp-my-pi-local:fixture/test-model"]').click();
      await page.keyboard.press('Escape');
      await page.locator('#composer-input').fill(prompt);
      await page.locator('#composer-input').press('Enter');
      await until('a completed Pi turn', async () => (await agent.events(session)).filter((event) => event.kind === 'turn_ended' && event.status === 'completed').length === pass, 30_000);
      assert.equal(received, pass);
      await page.getByText(answer, { exact: true }).last().waitFor();
      await shot('reply-' + pass);
      console.log(`PASS ${pass}: Pi answered via the loopback test model.`);
    }
  } catch (error) {
    await shot('failed');
    throw error;
  } finally {
    await context.close();
  }
}

try {
  setupPi();
  await agent.boot();
  const session = await agent.cli('new', 'ACP verification');
  const page = await servePage(agent);
  try {
    const browser = await chromium.launch({ channel: 'chrome', chromiumSandbox: true, slowMo: 220 });
    try {
      await drive(browser, page.url, session);
    } finally {
      await browser.close();
    }
  } finally {
    page.close();
  }
} finally {
  api.close();
  rmSync(visible, { recursive: true, force: true });
  rmSync(entry, { recursive: true, force: true });
  await agent.close();
}
