import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { WebSocketServer } from 'ws';
import { launch } from '../../tools/visual/browser.mjs';
import { Agent, call, root, servePage, until } from './harness.mjs';
import { watching } from './page.mjs';

const tokens = { bot: 'xoxb-verify-live-acme-01', app: 'xapp-1-A0VERIFY-live-01', betaBot: 'xoxb-verify-live-beta-01', signing: 'verifylivesigningsecret01' };
const teams = {
  [tokens.bot]: { team: 'Acme', team_id: 'T0ACME', user_id: 'U0SKYDOCKED', bot_id: 'B0SKYDOCKED', url: 'https://acme.slack.com/' },
  [tokens.betaBot]: { team: 'Beta Labs', team_id: 'T0BETA', user_id: 'U1SKYDOCKED', bot_id: 'B1SKYDOCKED', url: 'https://beta-labs.slack.com/' },
};
const channels = [{ id: 'C0SUPPORT', name: 'support', is_member: true }, { id: 'C0DAILY', name: 'daily', is_member: true }];

/** Stands in for the Web API and the Socket Mode server of Slack. */
async function startSlack() {
  const posts = [];
  const server = createServer(async (request, response) => {
    const method = request.url.replace('/api/', '');
    const team = teams[request.headers.authorization?.replace('Bearer ', '')];
    const form = Object.fromEntries(new URLSearchParams(await text(request)));
    const answers = {
      'auth.test': () => team,
      'conversations.list': () => ({ channels }),
      'conversations.info': () => ({ channel: channels.find(({ id }) => id === form.channel) }),
      'users.info': () => ({ user: { name: 'ana', is_bot: false } }),
      'chat.postMessage': () => {
        posts.push(form);
        return { channel: form.channel, ts: '1700000009.000100' };
      },
    };
    const opensLink = method === 'apps.connections.open' && request.headers.authorization === `Bearer ${tokens.app}`;
    const answer = opensLink ? { ok: true, url: `ws://${address}/link` } : team && answers[method] ? { ok: true, ...answers[method]() } : { ok: false, error: 'invalid_auth' };
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
  });
  const links = new WebSocketServer({ server });
  const acks = [];
  links.on('connection', (socket) => {
    socket.on('message', (data) => acks.push(JSON.parse(data).envelope_id));
    socket.send(JSON.stringify({ type: 'hello' }));
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const address = `127.0.0.1:${server.address().port}`;
  let count = 0;
  return {
    api: `http://${address}/api`,
    posts,
    async emit(event) {
      const id = `envelope-${++count}`;
      const payload = { type: 'event_callback', team_id: 'T0ACME', event: { channel: 'C0SUPPORT', ts: `17000000${10 + count}.000100`, ...event } };
      for (const socket of links.clients) socket.send(JSON.stringify({ type: 'events_api', envelope_id: id, payload }));
      await until(`the answer to ${id}`, () => acks.includes(id));
    },
    close() {
      for (const socket of links.clients) socket.terminate();
      server.close().closeAllConnections();
    },
  };
}

async function useTab(tab, { agent, step, folder, slack, routine }) {
  const { shows, hides, says, shoot } = watching(tab, folder);
  const fill = async (name, value) => {
    await tab.click(`.dialog-slack [name="${name}"]`);
    await tab.type(value);
  };
  const submit = () => tab.click('.dialog-slack [type="submit"]');
  const runs = async () => (await agent.http('GET', `/v1/routines/${routine}/runs`)).runs;

  await step('Connect apps has a Slack row that connects a workspace over Socket Mode', async () => {
    await tab.key('M', { ctrl: true, shift: true });
    await shows('.dialog-apps [data-slack-open]');
    await tab.evaluate(`document.querySelector('[data-slack-open]').scrollIntoView({ block: 'center' })`);
    await shoot('1-connected-apps');
    await tab.click('[data-slack-open]');
    await tab.click('[data-slack-add]');
    await shows('.dialog-slack [name="appToken"]');
    await shoot('2-connect-form');
    await fill('botToken', tokens.bot);
    await fill('appToken', 'xapp-1-A0VERIFY-wrong');
    await submit();
    await says('.dialog-slack [role="alert"]', 'app-level token did not work');
    await tab.evaluate(`document.querySelector('.dialog-slack [name="appToken"]').select()`);
    await tab.type(tokens.app);
    await submit();
    await hides('.dialog-slack');
    await says('[data-slack-workspace="T0ACME"] .connector-badge', 'Connected');
  });
  await step('the search in Connect apps finds Slack by its name and by a workspace', async () => {
    await tab.key('Escape');
    await hides('.slack-page');
    const search = async (words) => {
      await tab.evaluate(`document.querySelector('.dialog-apps [aria-label="Search apps"]').select()`);
      await tab.type(words);
    };
    await tab.click('.dialog-apps [aria-label="Search apps"]');
    await search('vercel');
    await hides('[data-slack-open]');
    for (const words of ['slack', 'acme']) {
      await search(words);
      await shows('[data-slack-open]');
      await hides('.dialog-apps [data-preset="vercel"]');
    }
    await tab.click('[data-slack-open]');
    await shows('.slack-page');
  });
  await step('a second workspace connects through the Events API and shows its request path', async () => {
    await tab.click('[data-slack-add]');
    await shows('.dialog-slack [name="mode"]');
    await tab.evaluate(`(() => {
      const select = document.querySelector('.dialog-slack [name="mode"]');
      select.value = 'events';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await shows('.dialog-slack [name="signingSecret"]');
    await fill('botToken', tokens.betaBot);
    await fill('signingSecret', tokens.signing);
    await submit();
    await says('[data-slack-workspace="T0BETA"]', '/slack/events');
    await says('[data-slack-workspace="T0BETA"] .connector-badge', 'Waiting for Slack');
  });
  await step('the delivery list of a workspace names a real channel', async () => {
    await tab.click('[data-slack-delivery="T0ACME"]');
    await fill('channels', '#daily');
    await submit();
    await says('[data-slack-workspace="T0ACME"]', '#daily');
    await shoot('3-workspaces');
  });
  await step('a trigger for mentions with a keyword is set up in the form', async () => {
    await tab.click('[data-slack-new-trigger]');
    await fill('name', 'Support questions');
    await fill('channels', '#support');
    await fill('keywords', 'outage, down');
    await shoot('4-trigger-form');
    await submit();
    await says('.slack-page', 'Mentions of the app in #support with "outage" or "down"');
  });
  await step('only a matching event starts the routine, and its reply reaches the delivery channel once', async () => {
    await slack.emit({ type: 'message', user: 'U0ANA', text: 'the site is down' });
    await slack.emit({ type: 'app_mention', user: 'U0ANA', text: '<@U0SKYDOCKED> thanks' });
    await slack.emit({ type: 'app_mention', user: 'U0SKYDOCKED', bot_id: 'B0SKYDOCKED', text: '<@U0SKYDOCKED> the site is down' });
    const event = { type: 'app_mention', user: 'U0ANA', text: '<@U0SKYDOCKED> the site is down', ts: '1700000050.000100' };
    await slack.emit(event);
    await slack.emit(event);
    await until('the delivery', () => slack.posts.length > 0);
    assert.equal((await runs()).length, 1);
    assert.deepEqual(slack.posts.map(({ channel, text: posted }) => [channel, posted]), [['C0DAILY', 'ok']]);
    await says('.slack-page', 'Started a run');
    await tab.evaluate(`document.querySelector('[data-slack-new-trigger]').scrollIntoView({ block: 'end' })`);
    await shoot('5-trigger-ran');
  });
  await step('a message that a Bot writes waits for approval', async () => {
    const session = await agent.cli('new', 'slack');
    await agent.cli('send', session, call('mcp__orbit-slack__post_message', { workspace: 'acme.slack.com', channel: '#support', text: 'We are on it' }));
    assert.equal(slack.posts.length, 1);
    await agent.cli('approve', ...(await agent.nextApproval()));
    assert.equal(slack.posts.at(-1).text, 'We are on it');
  });
  await step('no file, answer or log of agentd holds a token', async () => {
    const files = readdirSync(agent.home, { withFileTypes: true }).filter((entry) => entry.isFile()).map(({ name }) => readFileSync(join(agent.home, name), 'latin1'));
    const seen = [...files, readFileSync(join(folder, 'daemon.log'), 'utf8'), JSON.stringify(await agent.http('GET', '/v1/slack'))].join('\n');
    for (const token of Object.values(tokens)) assert.ok(!seen.includes(token));
  });
  await step('Remove deletes a workspace, and the other one stays', async () => {
    await tab.click('[data-slack-remove="T0BETA"]');
    await shoot('6-remove');
    await tab.click('dialog[open] form .is-danger');
    await hides('[data-slack-workspace="T0BETA"]');
    await shows('[data-slack-workspace="T0ACME"]');
  });
  await step('the page reported no error', () => assert.deepEqual(tab.errors, []));
}

export const slackFlow = {
  name: 'slack',
  async run({ step, folder }) {
    const slack = await startSlack();
    const agent = new Agent({ entry: join(root, 'scripts/verify/slack-daemon.mjs'), folder });
    writeFileSync(join(agent.home, 'slack-api'), slack.api);
    let page;
    let browser;
    try {
      await step('agentd starts with a Slack that runs on this computer', () => agent.boot());
      const { id: routine } = await agent.http('POST', '/v1/routines', { title: 'Triage support', prompt: 'Sort this out.\nDeliver to Slack: #daily', schedule: { kind: 'interval', everySeconds: 86_400 } });
      [page, browser] = await Promise.all([servePage(agent), launch()]);
      const tab = await browser.page({ width: 1536, height: 1000 });
      await tab.open(`${page.url}/?agentd&theme=dark`);
      await useTab(tab, { agent, step, folder, slack, routine });
      await step('agentd shuts down cleanly', () => agent.close());
    } finally {
      await browser?.close();
      page?.close();
      await agent.close().catch(() => {});
      slack.close();
    }
  },
};
