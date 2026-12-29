import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { launch } from '../../tools/visual/browser.mjs';
import { call, daemonFlow, root, until } from './harness.mjs';

const chart = (q4) =>
  `\`\`\`chart\n${JSON.stringify({ type: 'bar', title: 'Revenue by quarter', unit: '$', labels: ['Q1', 'Q2', 'Q3', 'Q4'], series: [{ name: 'Americas', values: [320000, 355000, 410000, q4] }, { name: 'Europe', values: [210000, 232000, 268000, 301000] }] })}\n\`\`\``;
const kpi = `\`\`\`kpi\n${JSON.stringify({ items: [{ label: 'Revenue', value: 783000, unit: '$', change: 15.5, changeLabel: 'vs Q3', trend: [530, 587, 678, 783] }, { label: 'Churn', value: 2.1, unit: '%', change: -0.4, changeLabel: 'vs Q3', better: 'down', trend: [3, 2.8, 2.5, 2.1] }] })}\n\`\`\``;
const table = '| Region | Q3 | Q4 |\n|---|--:|--:|\n| Americas | $410K | $482K |\n| Europe | $268K | $301K |';
const diagram = '```mermaid\ngraph LR\n  A[Draft] --> B{Approved?}\n  B -->|yes| C[Publish]\n  B -->|no| A\n```';
const content = `Revenue grew in both regions.\n\n${kpi}\n\n${chart(455000)}\n\n${table}\n\n## How a change ships\n\n${diagram}\n\n<script>document.title = 'attacked'</script>`;

/** Stands in for the Rust shell. A command it does not know answers null, as a shell with nothing to report does. */
function installShell() {
  const callbacks = [];
  const post = async (command, args) => {
    const answer = await fetch(`/invoke/${command}`, { method: 'POST', body: JSON.stringify(args) });
    if (!answer.ok) throw await answer.json();
    return answer.json();
  };
  const channel = (updates) => {
    let index = 0;
    const id = Number(String(updates.toJSON?.() ?? updates).replace('__CHANNEL__:', ''));
    return (message) => callbacks[id]({ index: index++, message });
  };
  async function follow({ updates }) {
    const tell = channel(updates);
    tell({ kind: 'opening', lastSeq: 0 });
    for (let after = 0; ; ) {
      const { events } = await post('events', { after });
      if (events.length > 0) tell({ kind: 'events', events });
      after = events.at(-1)?.seq ?? after;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  window.isTauri = true;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
    transformCallback: (run) => callbacks.push(run) - 1,
    unregisterCallback() {},
    invoke: async (command, args) => {
      if (command === 'follow') return void follow(args);
      if (command === 'home_status') return { kind: 'local' };
      if (command === 'chat_reminders') return { items: [] };
      if (command === 'claim_reminders') return { bots: [] };
      if (command === 'load_documents') return { onboarding_completed: JSON.stringify({ version: 1, value: true }) };
      if (command === 'desktop_status') return { agentd: { state: 'connected', url: '' }, shortcut: { state: 'off' }, trayShown: true, notifications: null, hyprland: null, openAtLogin: false };
      return ['open_page', 'export_page', 'share_page'].includes(command) ? post(command, args) : null;
    },
  };
}

async function serveApp(agent, session) {
  const query = (values) => new URLSearchParams(Object.entries(values).flatMap(([key, value]) => (value === null ? [] : [[key, String(value)]])));
  const commands = {
    events: ({ after }) => agent.client.call('GET', `/v1/sessions/${session}/events?after=${after}`),
    open_page: ({ pageId, version, theme }) => agent.client.call('GET', `/v1/pages/${pageId}?${query({ version, theme })}`),
    export_page: ({ pageId, version, format }) => agent.client.call('GET', `/v1/pages/${pageId}/export?${query({ version, format })}`),
    share_page: async ({ pageId, isShared }) => (await agent.client.call(isShared ? 'PUT' : 'DELETE', `/v1/pages/${pageId}/share`)).share,
  };
  const page = readFileSync(join(root, 'app/dist/index.html'), 'utf8').replace('<head>', () => `<head><script>(${installShell})()</script>`);
  const server = createServer(async (request, response) => {
    const command = commands[/^\/invoke\/(\w+)$/.exec(request.url)?.[1]];
    if (!command) return response.writeHead(200, { 'content-type': 'text/html' }).end(page);
    const [status, answer] = await command(await json(request)).then(
      (value) => [200, value],
      (error) => [500, { kind: 'refused', message: error.message }],
    );
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close().closeAllConnections() };
}

async function useApp({ browser, url, theme, step, folder, id }) {
  const tab = await browser.page({ width: 1536, height: 912 });
  const becomes = (expression) => until(expression, () => tab.evaluate(`Boolean(${expression})`));
  const shoot = async (name) => {
    await tab.wait(400);
    writeFileSync(join(folder, `desktop-${theme}-${name}.png`), await tab.screenshot());
  };
  const frame = `document.querySelector('.page-frame')`;
  // A blocked iframe can have the right srcdoc attribute and still show a blank page.
  const showsText = (selector, expected) => until(`${selector} renders ${expected}`, async () => {
    try {
      return (await tab.frameText(selector)).includes(expected);
    } catch (error) {
      // A preview can remount between Chromium's querySelector and describeNode calls.
      if (error.message === 'Could not find node with given id') return false;
      throw error;
    }
  });
  const showsVersion = (version) => showsText('.page-frame', version === 1 ? 'Revenue grew in both regions.' : 'Both regions grew in Q4.');
  await step(`${theme}: the chat shows one card for the new Page and one for its edit`, async () => {
    await tab.open(`${url}/?theme=${theme}`);
    await becomes(`document.querySelectorAll('.page-card').length === 2`);
    assert.deepEqual(await tab.evaluate(`[...document.querySelectorAll('.page-card small')].map((line) => line.title)`), ['Page created · Version 1', 'Page updated · Version 2']);
    await showsText('.page-preview', 'Both regions grew in Q4.');
    assert.equal(await tab.evaluate(`document.querySelector('.page-preview').getAttribute('sandbox')`), '');
    await shoot('1-card');
  });
  await step(`${theme}: a card opens the newest version across the window`, async () => {
    await tab.click('.page-card');
    await becomes(`${frame}?.srcdoc.includes('data-theme="${theme}"')`);
    await showsVersion(2);
    assert.equal(await tab.evaluate(`document.querySelector('.page-versions').textContent.trim()`), 'Version 2');
    assert.equal(await tab.evaluate(`document.querySelector('#page-panel').offsetWidth === innerWidth`), true);
    assert.equal(await tab.evaluate(`${frame}.getAttribute('sandbox').includes('allow-scripts')`), false);
    await shoot('2-reader');
  });
  await step(`${theme}: the history shows version 1, and leads back to the newest`, async () => {
    await tab.click('[data-action="page-versions"]');
    await shoot('3-history');
    await tab.evaluate(`[...document.querySelectorAll('.menu-item')].find((item) => item.textContent.includes('Version 1')).click()`);
    await becomes(`document.querySelector('.page-old')?.textContent.includes('version 1 of 2')`);
    await becomes(`${frame}.srcdoc.includes('$455,000')`);
    await showsVersion(1);
    await tab.click('[data-action="latest-page"]');
    await becomes(`!document.querySelector('.page-old') && ${frame}.srcdoc.includes('$482,000')`);
    await showsVersion(2);
  });
  await step(`${theme}: the Page fills the window, and Escape brings the chat back`, async () => {
    await tab.click('.dock textarea');
    await tab.type('Keep this draft');
    await becomes(`document.querySelector('.dock textarea').value === 'Keep this draft'`);
    await shoot('4-full-screen');
    await tab.key('Escape');
    await becomes(`!document.querySelector('#page-panel')`);
    assert.equal(await tab.evaluate(`document.querySelector('.dock textarea').value`), 'Keep this draft');
    await tab.click('.page-card');
    await showsVersion(2);
    await tab.click('.page-return');
    await becomes(`!document.querySelector('#page-panel')`);
    await tab.click('.page-card');
    await showsVersion(2);
  });
  await step(`${theme}: a link is made and turned off again`, async () => {
    await tab.click('[data-action="share-page"]');
    await tab.click('[data-action="start-sharing"]');
    await becomes(`document.querySelector('.page-link input')`);
    await shoot('5-share');
    const link = await tab.evaluate(`document.querySelector('[aria-label="This computer link"]').value`);
    assert.equal((await fetch(link)).status, 200);
    await tab.click('[data-action="stop-sharing"]');
    await becomes(`document.querySelector('[data-action="start-sharing"]')`);
    assert.equal((await fetch(link)).status, 404);
  });
  await step(`${theme}: the window reported no error and ran nothing from ${id}`, async () => {
    assert.deepEqual(tab.errors, []);
    assert.notEqual(await tab.evaluate('document.title'), 'attacked');
  });
  await tab.close();
}

export const pagesFlow = daemonFlow({
  name: 'pages',
  async run({ agent, step, folder }) {
    const session = await agent.cli('new', 'Chief of Staff');
    const send = async (tool, input) => {
      await agent.cli('send', session, call(tool, input));
      const { status, output } = (await agent.results(session)).at(-1);
      assert.equal(status, 'ok', output);
      return output;
    };
    const made = await step('write_page creates a Page with a table, a chart, KPI tiles and a diagram', async () => {
      const page = JSON.parse(await send('write_page', { title: 'Q4 business review', content }));
      assert.equal(page.version, 1);
      return page;
    });
    const { id } = made;
    await step('edit_page updates the same Page and bumps its version', async () => {
      const replacements = [
        { find: 'Revenue grew in both regions.', replace: 'Both regions grew in Q4.' },
        { find: '410000,455000', replace: '410000,482000' },
      ];
      assert.deepEqual(JSON.parse(await send('edit_page', { id, replacements })), { ...made, version: 2 });
      assert.equal((await agent.http('GET', '/v1/pages')).pages.length, 1);
    });
    await step('both versions are in the history after a restart', async () => {
      await agent.shutDown();
      await agent.boot();
      const { version, latest, revisions } = await agent.client.call('GET', `/v1/pages/${id}`);
      writeFileSync(join(folder, 'history.json'), `${JSON.stringify({ id, version, latest, revisions }, null, 2)}\n`);
      assert.deepEqual([version, latest, revisions.map((revision) => revision.version)], [2, 2, [2, 1]]);
    });
    await step('the exports and the shared Page hold no script', async () => {
      for (const format of ['markdown', 'html']) {
        const file = await agent.client.call('GET', `/v1/pages/${id}/export?format=${format}`);
        writeFileSync(join(folder, file.name), file.text);
        assert.doesNotMatch(file.text, /<script/i);
      }
      const { share } = await agent.client.call('PUT', `/v1/pages/${id}/share`);
      assert.doesNotMatch(await (await fetch(share.url)).text(), /<script/i);
      await agent.client.call('DELETE', `/v1/pages/${id}/share`);
    });
    const [app, browser] = await Promise.all([serveApp(agent, session), launch()]);
    try {
      for (const theme of ['dark', 'light']) await useApp({ browser, url: app.url, theme, step, folder, id });
      await step('the Page fits an iPhone, where the app shows the same document', async () => {
        for (const theme of ['dark', 'light']) {
          const tab = await browser.page({ width: 390, height: 844, scale: 2, mobile: true });
          await tab.open('about:blank');
          const { html } = await agent.client.call('GET', `/v1/pages/${id}?theme=${theme}`);
          await tab.evaluate(`document.open(); document.write(${JSON.stringify(html)}); document.close()`);
          await tab.wait(300);
          assert.equal(await tab.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
          writeFileSync(join(folder, `iphone-width-${theme}.png`), await tab.screenshot());
          await tab.close();
        }
      });
    } finally {
      app.close();
      await browser.close();
    }
  },
});
