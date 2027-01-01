import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { launch } from '../../tools/visual/browser.mjs';
import { call, daemonFlow, listen, root, servePage } from './harness.mjs';
import { watching } from './page.mjs';

const token = 'verify-live-remote-token';
const everything = join(root, 'node_modules/@modelcontextprotocol/server-everything/dist/index.js');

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

const answers = {
  gh: { signedOut: 'no oauth token found for github.com', signedIn: 'verify-user' },
  vercel: { signedOut: 'Error: No existing credentials found', signedIn: { user: { username: 'verify-user' }, teams: [], projects: [], deployments: [] } },
};

// agentd finds these before the real programs, so the flow never uses the accounts of this computer.
function setProgram(agent, name, state) {
  const { signedOut, signedIn } = answers[name];
  const act = {
    signedOut: `console.error(${JSON.stringify(signedOut)}); process.exit(1);`,
    signedIn: `console.log(${JSON.stringify(typeof signedIn === 'string' ? signedIn : JSON.stringify(signedIn))});`,
  }[state];
  mkdirSync(agent.programs, { recursive: true });
  writeFileSync(join(agent.programs, name), `#!${process.execPath}\n${act}\n`, { mode: 0o755 });
}

async function useTab(tab, { agent, step, folder, remote }) {
  const { shows, hides, says, shoot } = watching(tab, folder);
  const fill = async (name, text) => {
    await tab.click(`.custom-connector [name="${name}"]`);
    await tab.type(text);
  };
  const pick = (name, value) =>
    tab.evaluate(`(() => {
      const select = document.querySelector('.custom-connector [name="${name}"]');
      select.value = ${JSON.stringify(value)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
  const openCustom = () => tab.click('.dialog-apps .apps-custom button');
  const connect = () => tab.click('.custom-connector [type="submit"]');

  await step('Connect apps lists the built-in connectors and the Google services', async () => {
    await tab.key('M', { ctrl: true, shift: true });
    for (const preset of ['github', 'vercel', 'tailscale']) await shows(`.dialog-apps [data-preset="${preset}"]`);
    for (const service of ['gmail', 'calendar', 'sheets', 'docs', 'sites', 'drive', 'tasks', 'slides', 'contacts']) await shows(`.dialog-apps [data-google-service="${service}"]`);
    await hides('.dialog-apps [data-preset="google-workspace"]');
    await shows('.dialog-apps .apps-custom button');
    await shoot('1-presets');
  });
  await step('a server of your own can be called tailscale, and keeps its own sign-in', async () => {
    await agent.http('POST', '/v1/connectors', { name: 'tailscale', server: { type: 'http', url: `${remote.url}/mcp`, auth: { type: 'oauth' } } });
    await shows('[data-connector="tailscale"]');
    await tab.click('[data-preset="tailscale"]');
    await says('body', 'You already have a custom app named tailscale. Disconnect it first.');
    await hides('.connector-page');
    await tab.click('[data-connector="tailscale"]');
    await shows('.connector-page [data-action="sign-in"]');
    await hides('.connector-accounts');
    await tab.key('Escape');
    await hides('.connector-page');
    await agent.http('DELETE', '/v1/connectors/tailscale');
  });
  await step('Vercel defaults to browser sign-in without a token or CLI', async () => {
    const { presets } = await agent.http('GET', '/v1/connectors');
    const vercel = presets.find(({ id }) => id === 'vercel');
    assert.deepEqual(vercel.fields, []);
    assert.equal(vercel.cli, null);
    const { connector } = await agent.http('POST', '/v1/connectors', { preset: 'vercel', values: {} });
    assert.equal(connector.server.url, 'https://mcp.vercel.com/');
    assert.equal(connector.server.auth.type, 'oauth');
    await shows('[data-connector="vercel"]');
    await tab.click('[data-connector="vercel"]');
    await shows('.connector-page [data-action="sign-in"]');
    await says('.connector-page', 'Needs you to sign in');
    await hides('.connector-page [name="token"]');
    await shoot('1-vercel-sign-in');
    await tab.key('Escape');
    await hides('.connector-page');
    await agent.http('DELETE', '/v1/connectors/vercel');
    await hides('[data-connector="vercel"]');
  });
  await step('a saved Vercel CLI connection still opens in Manage', async () => {
    setProgram(agent, 'vercel', 'signedIn');
    await agent.http('POST', '/v1/connectors', { preset: 'vercel', cli: true });
    await shows('[data-connector="vercel"]');
    await tab.click('[data-connector="vercel"]');
    await says('.connector-page', 'Connected');
    await shows('.connector-page .app-permissions:not([open])');
    await shoot('1-vercel-connected');
  });
  await step('a connector whose program signed out asks for a sign-in, and Reconnect brings it back', async () => {
    setProgram(agent, 'vercel', 'signedOut');
    await tab.click('[data-action="reconnect"]');
    await says('.connector-page', 'Needs you to sign in');
    await says('.connector-page', 'vercel login');
    await shoot('1-vercel-needs-sign-in');
    setProgram(agent, 'vercel', 'signedIn');
    await tab.click('[data-action="reconnect"]');
    await says('.connector-page', 'Connected');
    await shows('.connector-page .app-permissions:not([open])');
    await tab.key('Escape');
    await hides('.connector-page');
  });
  await step('a program on this computer connects and shows its tools', async () => {
    await openCustom();
    await fill('name', 'local');
    await pick('kind', 'stdio');
    await fill('command', process.execPath);
    await fill('args', everything);
    await shoot('2-custom-program');
    await connect();
    await says('.connector-page', 'Connected, ');
    await shoot('3-program-connected');
    await tab.key('Escape');
    await hides('.connector-page');
  });
  await step('the search finds one connector among those that are connected', async () => {
    await tab.click('.dialog-apps [aria-label="Search apps"]');
    await tab.type('local');
    await hides('[data-connector="vercel"]');
    await shows('[data-connector="local"]');
    await tab.evaluate('document.activeElement.select()');
    await tab.key('Backspace');
    await shows('[data-connector="vercel"]');
  });
  await step('a server at a web address connects with a token that no answer repeats', async () => {
    await openCustom();
    await fill('name', 'tickets');
    await fill('url', `${remote.url}/mcp`);
    await fill('headerKey', 'Authorization');
    await fill('headerValue', `Bearer ${token}`);
    await shoot('4-custom-address');
    await connect();
    await says('.connector-page', 'Connected, 2 tools');
    assert.doesNotMatch(JSON.stringify(await agent.http('GET', '/v1/connectors')), new RegExp(token));
  });
  await step('a refused token says so, and a new one takes its place', async () => {
    const replace = async (value) => {
      await tab.click('.connector-page [name="token"]');
      await tab.type(value);
      await tab.click('[data-action="replace-token"]');
    };
    await replace('a-token-that-is-wrong');
    await says('.connector-page', 'Needs a new token');
    await shoot('4-token-refused');
    await replace(token);
    await says('.connector-page', 'Connected, 2 tools');
  });
  const session = await agent.cli('new', 'tickets');
  const [read, close] = ['read_ticket', 'close_ticket'].map((tool) => call(`mcp__tickets__${tool}`, {}));
  await step('Auto-review checks a connector read even with a saved safe flag', async () => {
    await tab.click('.connector-page .app-permissions > summary');
    await says('.permission-group:has([aria-label="Read ticket"]) .permission-heading button', 'Reads');
    await shows('[aria-label="Read ticket"] input[value="default"]:checked');
    await hides('[data-tool="read_ticket"]');
    await shoot('5-server-connected');
    await agent.http('PATCH', '/v1/connectors/tickets', { safe: { read_ticket: true } });
    assert.match(await agent.cli('send', session, read), /\[needs approval\]/);
    assert.match(await agent.cli('approve', ...(await agent.nextApproval())), /\[ok\] the ticket is open/);
  });
  await step('a connector write waits when the reviewer cannot decide', async () => {
    await says('.permission-group:has([aria-label="Close ticket"]) .permission-heading button', 'Writes & mixed');
    await shows('[aria-label="Close ticket"] input[value="default"]:checked');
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
  causes: ['sign in to use this connector', 'SignInNeeded', 'the server refused the token'],
  async run({ agent, step, folder }) {
    const [remote, page, browser] = await Promise.all([startRemoteMcp(), servePage(agent), launch()]);
    try {
      for (const [name, state] of [['gh', 'signedIn'], ['vercel', 'signedOut']]) setProgram(agent, name, state);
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
