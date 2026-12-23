import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { launch } from '../../tools/visual/browser.mjs';
import { call, daemonFlow, root, until } from './harness.mjs';

const token = 'verify-live-remote-token';
const everything = join(root, 'node_modules/@modelcontextprotocol/server-everything/dist/index.js');

async function listen(handle) {
  const server = createServer((request, response) => {
    handle(request, response).catch((error) => response.writeHead(500).end(error.message));
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close().closeAllConnections() };
}

const startRemoteMcp = () =>
  listen(async (request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`) return response.writeHead(401).end();
    const mcp = new McpServer({ name: 'tickets', version: '1.0.0' });
    const answer = (text) => () => ({ content: [{ type: 'text', text }] });
    mcp.registerTool('read_ticket', { description: 'Read the ticket', annotations: { readOnlyHint: true } }, answer('the ticket is open'));
    mcp.registerTool('close_ticket', { description: 'Close the ticket' }, answer('the ticket is closed'));
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    await mcp.connect(transport);
    await transport.handleRequest(request, response, request.method === 'POST' ? await json(request) : undefined);
  });

// The page never holds agentd's token, so its server adds the token to each request.
const servePage = (agent) =>
  listen(async (request, response) => {
    if (!request.url.startsWith('/v1/')) {
      return response.writeHead(200, { 'content-type': 'text/html' }).end(readFileSync(join(root, 'app/dist/index.html')));
    }
    const answer = await fetch(`${agent.url}${request.url}`, {
      method: request.method,
      headers: { authorization: `Bearer ${readFileSync(join(agent.home, 'token'), 'utf8').trim()}` },
      ...(request.method === 'GET' ? {} : { body: await new Response(request).text() }),
    });
    response.writeHead(answer.status, { 'content-type': 'application/json' }).end(await answer.text());
  });

async function useTab(tab, { agent, step, folder, remote }) {
  const becomes = (expression) => until(expression, () => tab.evaluate(`Boolean(${expression})`));
  const shows = (selector) => becomes(`document.querySelector(${JSON.stringify(selector)})`);
  const hides = (selector) => becomes(`!document.querySelector(${JSON.stringify(selector)})`);
  const says = (selector, text) => becomes(`document.querySelector(${JSON.stringify(selector)})?.textContent.includes(${JSON.stringify(text)})`);
  const shoot = async (name) => {
    await tab.wait(400);
    writeFileSync(join(folder, `${name}.png`), await tab.screenshot());
  };
  const fill = async (name, text) => {
    await tab.click(`.dialog-connector [name="${name}"]`);
    await tab.type(text);
  };
  const pick = (name, value) =>
    tab.evaluate(`(() => {
      const select = document.querySelector('.dialog-connector [name="${name}"]');
      select.value = ${JSON.stringify(value)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
  const connect = () => tab.click('.dialog-connector [type="submit"]');

  await step('Settings lists the built-in connectors', async () => {
    await tab.evaluate('Orbit.openSettings("connectors")');
    for (const preset of ['github', 'tailscale', 'google-workspace', 'custom']) await shows(`[data-preset="${preset}"]`);
    await shoot('1-presets');
  });
  await step('a program on this computer connects and shows its tools', async () => {
    await tab.click('[data-preset="custom"]');
    await fill('name', 'local');
    await fill('command', process.execPath);
    await fill('args', everything);
    await shoot('2-custom-program');
    await connect();
    await says('.connector-page', 'Connected, ');
    await shoot('3-program-connected');
    await tab.key('Escape');
    await hides('.connector-page');
  });
  await step('a server at a web address connects with a token that no answer repeats', async () => {
    await tab.click('[data-preset="custom"]');
    await fill('name', 'tickets');
    await pick('kind', 'http');
    await fill('url', `${remote.url}/mcp`);
    await pick('signIn', 'token');
    await fill('token', token);
    await shoot('4-custom-address');
    await connect();
    await says('.connector-page', 'Connected, 2 tools');
    assert.doesNotMatch(JSON.stringify(await agent.http('GET', '/v1/connectors')), new RegExp(token));
  });
  const session = await agent.cli('new', 'tickets');
  const [read, close] = ['read_ticket', 'close_ticket'].map((tool) => call(`mcp__tickets__${tool}`, {}));
  await step('a tool that only reads asks first, until its switch says otherwise', async () => {
    await agent.cli('send', session, read);
    assert.match(await agent.cli('approve', ...(await agent.nextApproval())), /\[ok\] the ticket is open/);
    await tab.click('[data-tool="read_ticket"]');
    await shows('[data-tool="read_ticket"][aria-checked="true"]');
    await shoot('5-server-connected');
    assert.match(await agent.cli('send', session, read), /\[ok\] the ticket is open/);
  });
  await step('a tool that writes has no such switch, and waits for approval', async () => {
    await hides('[data-tool="close_ticket"]');
    await agent.cli('send', session, close);
    await agent.cli('deny', ...(await agent.nextApproval()));
    assert.equal((await agent.results(session)).at(-1).status, 'denied');
  });
  await step('a connector that is turned off lends no tools', async () => {
    await tab.click('.connector-page [data-enable="tickets"]');
    await says('.connector-page', 'Turned off');
    await agent.cli('send', session, read);
    assert.equal((await agent.results(session)).at(-1).status, 'error');
  });
  await step('disconnect deletes the connector and its token', async () => {
    const saved = () => readFileSync(join(agent.home, 'secrets.json'), 'utf8').includes(token);
    assert.equal(saved(), true);
    await tab.click('[data-action="disconnect"]');
    await shoot('6-disconnect');
    await tab.click('dialog[open] form .is-danger');
    await hides('[data-connector="tickets"]');
    await hides('.connector-page');
    assert.equal(saved(), false);
  });
  await step('the page reported no error', () => assert.deepEqual(tab.errors, []));
}

export const connectorsFlow = daemonFlow({
  name: 'connectors',
  async run({ agent, step, folder }) {
    const [remote, page, browser] = await Promise.all([startRemoteMcp(), servePage(agent), launch()]);
    try {
      const tab = await browser.page({ width: 1536, height: 912 });
      await tab.open(`${page.url}/?agentd&theme=dark`);
      await useTab(tab, { agent, step, folder, remote });
    } finally {
      await browser.close();
      page.close();
      remote.close();
    }
  },
});
