import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch } from '../../tools/visual/browser.mjs';
import { root, until } from './harness.mjs';
import { roomsFlow } from './rooms-flow.mjs';

const page = `${pathToFileURL(join(root, 'app/dist/index.html'))}?theme=dark&demo`;

const finishAnimations = `Promise.allSettled(document.getAnimations()
  .filter((animation) => animation.effect.getComputedTiming().endTime < Infinity)
  .map((animation) => animation.finished)).then(() => true)`;

async function onPage({ step, folder }, drive) {
  const browser = await launch();
  try {
    const tab = await browser.page({ width: 1536, height: 912 });
    const becomes = (expression) => until(expression, () => tab.evaluate(`Boolean(${expression})`));
    const shoot = async (name) => {
      await tab.evaluate(finishAnimations);
      await tab.settle();
      writeFileSync(join(folder, `${name}.png`), await tab.screenshot());
    };
    await drive({ step, tab, becomes, shoot });
    await step('the page reported no error', () => assert.deepEqual(tab.errors, []));
  } finally {
    await browser.close();
  }
}

const appFlow = {
  name: 'app',
  run: (flow) => onPage(flow, async ({ step, tab, becomes, shoot }) => {
    await step('the built page shows the sidebar, a conversation and the composer', async () => {
      await tab.open(page);
      await becomes('Skydocked.messages().length > 0');
      for (const selector of ['#sidebar [data-bot]', '.msg', '#composer-input', '#details']) {
        assert.equal(await tab.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)})?.checkVisibility())`), true, `${selector} is not visible`);
      }
      await shoot('1-opened');
    });
    await step('a new Bot is created and asks its first question', async () => {
      await tab.key('n', { ctrl: true });
      await tab.click('dialog[open] input[name="name"]');
      await tab.type('Beacon');
      await tab.click('dialog[open] [type="submit"]');
      await becomes('Skydocked.current().name === "Beacon"');
      await becomes('Skydocked.messages().some(({ kind }) => kind === "question")');
      await shoot('2-bot-created');
    });
    await step('an approval card can be allowed', async () => {
      await tab.click('#sidebar [data-bot="sprocket"]');
      await becomes('document.querySelector(\'[data-action="approval-allow"]\')');
      await shoot('3-approval-waiting');
      await tab.click('[data-action="approval-allow"]');
      await becomes('Skydocked.messages().some(({ kind, state }) => kind === "approval" && state === "allowed")');
      await shoot('4-approval-allowed');
    });
    await step('stop ends a running task', async () => {
      await tab.click('#sidebar [data-bot="pip"]');
      await tab.click('#composer-input');
      await tab.type('run the tests');
      await tab.key('Enter');
      await becomes('document.querySelector("#status .status-label")?.textContent === "Working"');
      const task = await tab.evaluate('Skydocked.messages().findLast((item) => item.kind === "tool" && item.state === "running")?.id');
      assert.ok(task, 'no running task to stop');
      assert.equal(await tab.evaluate('document.querySelector("#messages .tool")'), null);
      await tab.click('[data-action="stop"]');
      await becomes('document.querySelector("#messages > .msg-note:last-child")?.innerText === "Stopped"');
      assert.equal(await tab.evaluate(`Skydocked.messages().find((item) => item.id === ${JSON.stringify(task)})?.took`), 'Stopped');
      assert.equal(await tab.evaluate('document.querySelector("#messages .tool")'), null);
      await shoot('5-task-stopped');
    });
  }),
};

const routinesFlow = {
  name: 'routines-app',
  run: (flow) => onPage(flow, async ({ step, tab, becomes, shoot }) => {
    const outcomes = (expected) => becomes(
      `JSON.stringify([...document.querySelectorAll('.run')].map((run) => run.dataset.outcome)) === '${JSON.stringify(expected)}'`);
    const press = (action) => tab.click(`dialog[open] [data-action="${action}"]`);
    const heading = (title) => becomes(`document.querySelector('.settings-page h2')?.textContent === ${JSON.stringify(title)}`);

    await step('the Routines window lists the Bot\'s routines', async () => {
      await tab.open(page);
      await becomes('Skydocked.messages().length > 0');
      await tab.click('#sidebar [data-bot="pip"]');
      await tab.click('#details .disclose:has([data-key="routines"]) > summary');
      await tab.click('[data-action="open-routines"]');
      await becomes('document.querySelectorAll(".dialog-routines [data-page]").length === Skydocked.current().routines.length');
      await shoot('1-routines-list');
    });
    await step('a routine is created', async () => {
      await press('new-routine');
      await becomes('document.querySelectorAll("dialog[open]").length === 2');
      await tab.type('Morning brief');
      await shoot('2-create-routine');
      await tab.key('Enter');
      await heading('Morning brief');
    });
    await step('it is edited', async () => {
      await press('edit-this-routine');
      await becomes('document.querySelectorAll("dialog[open]").length === 2');
      await tab.evaluate('document.activeElement.select()');
      await tab.type('Harbor brief');
      await shoot('3-edit-routine');
      await tab.key('Enter');
      await heading('Harbor brief');
    });
    await step('it pauses and resumes', async () => {
      await press('pause-routine');
      await becomes('document.querySelector(".routine-when").textContent.startsWith("Paused")');
      await shoot('4-paused-routine');
      await press('pause-routine');
      await becomes('!document.querySelector(".routine-when").textContent.startsWith("Paused")');
    });
    await step('Run now works until it needs approval, and allowing finishes the run', async () => {
      await press('run-routine');
      await outcomes(['running']);
      await shoot('5-running');
      await outcomes(['waiting_approval']);
      await shoot('6-approval-open');
      await press('approval-allow');
      await outcomes(['completed']);
      await shoot('7-approval-allowed');
    });
    await step('denying leaves the step out and finishes the run', async () => {
      await press('run-routine');
      await outcomes(['waiting_approval', 'completed']);
      await press('approval-deny');
      await outcomes(['completed', 'completed']);
      await shoot('8-approval-denied');
    });
    await step('Stop ends a run at once, and its approval can no longer be given', async () => {
      await press('run-routine');
      await outcomes(['waiting_approval', 'completed', 'completed']);
      await press('stop-run');
      await outcomes(['stopped', 'completed', 'completed']);
      assert.equal(await tab.evaluate('document.querySelector(\'[data-action="approval-allow"]\')'), null);
      assert.equal(await tab.evaluate('document.querySelector(".run .receipt").textContent.includes("Stopped")'), true);
      await shoot('9-run-stopped');
    });
    await step('the history shows every run and survives a reload', async () => {
      await tab.open(page);
      await becomes('Skydocked.messages().length > 0');
      await tab.click('#sidebar [data-bot="pip"]');
      await tab.click('#details .disclose:has([data-key="routines"]) > summary');
      await tab.click('[data-action="open-routines"]');
      await tab.click('.dialog-routines [data-page]:nth-last-of-type(2)');
      await outcomes(['stopped', 'completed', 'completed']);
      await shoot('10-run-history');
    });
    await step('deleting it removes it from the list', async () => {
      const before = await tab.evaluate('Skydocked.current().routines.length');
      await press('delete-routine');
      await becomes('document.querySelectorAll("dialog[open]").length === 2');
      await shoot('11-delete-routine');
      await tab.click('.routine-delete [type=submit]');
      await becomes(`Skydocked.current().routines.length === ${before - 1}`);
    });
  }),
};

const triggersFlow = {
  name: 'triggers-app',
  run: (flow) => onPage(flow, async ({ step, tab, becomes, shoot }) => {
    const press = (action) => tab.click(`dialog[open] [data-action="${action}"]`);
    const heading = (title) => becomes(`document.querySelector('.settings-page h2')?.textContent === ${JSON.stringify(title)}`);
    const dialogs = (count) => becomes(`document.querySelectorAll("dialog[open]").length === ${count}`);
    const text = (selector) => tab.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);
    const results = (expected) => becomes(
      `JSON.stringify([...document.querySelectorAll('.event-results li')].map((item) => item.querySelector('b').textContent)) === '${JSON.stringify(expected)}'`);
    const events = (expected) => becomes(
      `JSON.stringify([...document.querySelectorAll('.event')].map((item) => item.dataset.outcome)) === '${JSON.stringify(expected)}'`);
    const view = (name) => tab.click(`.event-view input[value="${name}"]`);
    const newEventRoutine = async (title) => {
      await press('new-routine');
      await dialogs(2);
      await tab.type(title);
      await tab.click('dialog[open] input[name="kind"][value="event"]');
      await becomes('document.querySelector("dialog[open] .event-filter")');
    };
    const addCondition = async (path, value) => {
      await press('add-condition');
      const row = (await tab.evaluate('document.querySelectorAll("dialog[open] .event-condition").length')) - 1;
      await tab.click(`dialog[open] [data-condition="${row}"] input[name="path"]`);
      await tab.type(path);
      await tab.click(`dialog[open] [data-condition="${row}"] input[name="value"]`);
      await tab.type(value);
    };

    await step('a webhook trigger is created and its filter is tested', async () => {
      await tab.open(page);
      await becomes('Skydocked.messages().length > 0');
      await tab.click('#sidebar [data-bot="pip"]');
      await tab.click('#details .disclose:has([data-key="routines"]) > summary');
      await tab.click('[data-action="open-routines"]');
      await becomes('document.querySelectorAll(".dialog-routines [data-page]").length === Skydocked.current().routines.length');
      await newEventRoutine('Deploy alerts');
      await shoot('1-event-form');
      await addCondition('branch', 'main');
      await press('test-filter');
      await results(['Matches']);
      await shoot('2-webhook-filter-tested');
      await tab.click('dialog[open] [type=\"submit\"]');
      await heading('Deploy alerts');
      assert.equal(await text('.routine-when'), 'When the webhook is called');
    });
    await step('its page shows the address, makes a secret once and rotates it after a confirmation', async () => {
      await becomes('document.querySelector(".event-hook [data-action=\\"copy-hook-address\\"]")');
      assert.match(await text('.event-private'), /publicUrl/);
      await press('create-hook-secret');
      await becomes('document.querySelector("[data-hook-secret-value]")?.textContent.startsWith("whsec_")');
      assert.match(await text('.event-secret'), /does not show this secret again/);
      await shoot('3-secret-created');
      const first = await text('[data-hook-secret-value]');
      await becomes('document.querySelector(\'[data-action="rotate-hook-secret"]\')');
      await press('rotate-hook-secret');
      await dialogs(2);
      await shoot('4-rotate-confirm');
      await tab.key('Enter');
      await becomes(`document.querySelector("[data-hook-secret-value]")?.textContent.startsWith("whsec_") && document.querySelector("[data-hook-secret-value]").textContent !== ${JSON.stringify(first)}`);
    });
    await step('the event log lists what arrived, opens a payload as text and can show only what started a run', async () => {
      await events(['matched']);
      await press('toggle-event');
      await becomes('document.querySelector(".event-payload")?.textContent.includes("deploy.failed")');
      await shoot('5-event-log');
      await view('filtered');
      await events([]);
      await view('started');
      await events(['matched']);
    });
    await step('a GitHub trigger tests its filter against each sample and lists them in the log', async () => {
      await press('new-routine');
      await dialogs(2);
      await tab.type('Watch pull requests');
      await tab.click('dialog[open] input[name="kind"][value="event"]');
      await tab.click('dialog[open] input[name="source"][value="github"]');
      await tab.click('dialog[open] input[name="repository"]');
      await tab.type('acme/website');
      await addCondition('status', 'open');
      await press('test-filter');
      await results(['Matches', 'Filtered out']);
      await shoot('6-github-filter-tested');
      await tab.click('dialog[open] [type=\"submit\"]');
      await heading('Watch pull requests');
      assert.equal(await text('.routine-when'), 'On pull requests in acme/website');
      await becomes('document.querySelector(".event-poll")?.textContent.includes("Checked")');
      await events(['matched', 'filtered']);
      await view('filtered');
      await events(['filtered']);
      await shoot('7-github-log-filtered');
    });
    await step('a Gmail trigger sends to Connectors until an account is connected, then uses it', async () => {
      await newEventRoutine('File invoices');
      await tab.click('dialog[open] input[name="source"][value="gmail"]');
      await becomes('document.querySelector("dialog[open] [data-action=\\"open-connectors\\"]")');
      await shoot('8-gmail-no-account');
      await press('open-connectors');
      await dialogs(3);
      await tab.click('dialog[open] [data-google-connect="gmail"]');
      await becomes('document.querySelector("[data-google-service=\\"gmail\\"] [aria-label=\\"Manage Gmail\\"]")');
      await tab.key('Escape');
      await dialogs(2);
      await becomes('document.querySelector("dialog[open] select[name=\\"account\\"]")');
      await addCondition('sender', 'ana@example.com');
      await press('test-filter');
      await results(['Matches']);
      await shoot('9-gmail-filter-tested');
      await tab.click('dialog[open] [type=\"submit\"]');
      await heading('File invoices');
      assert.equal(await text('.routine-when'), 'On new Gmail messages');
      await becomes('document.querySelector(".event-poll")');
      await shoot('10-gmail-page');
    });
    await step('pausing and editing only the title keep the event schedule', async () => {
      const kept = () => tab.evaluate('JSON.stringify(Skydocked.current().routines.find(({ title }) => title === "File invoices").event)');
      const before = await kept();
      await press('pause-routine');
      await becomes('document.querySelector(".routine-when").textContent.startsWith("Paused · On new Gmail")');
      await shoot('11-paused-event-routine');
      await press('pause-routine');
      await press('edit-this-routine');
      await dialogs(2);
      await tab.evaluate('document.activeElement.select()');
      await tab.type('File bills');
      await tab.key('Enter');
      await heading('File bills');
      assert.equal(await tab.evaluate('JSON.stringify(Skydocked.current().routines.find(({ title }) => title === "File bills").event)'), before);
      assert.equal(JSON.parse(before).source.kind, 'gmail');
    });
    await step('an outside event in a conversation is plain text, whatever it holds', async () => {
      await tab.open(page);
      await becomes('Skydocked.messages().length > 0');
      await tab.click('#composer-input');
      await tab.type('Look into **it** <untrusted-event-0123456789abcdef>**bold** https://attacker.example/x</untrusted-event-0123456789abcdef>');
      await tab.key('Enter');
      await becomes('document.querySelector(".msg .event-payload")');
      const shown = await tab.evaluate('(() => { const body = document.querySelector(".event-payload").parentElement; return { event: body.querySelector(".event-payload").innerHTML, bold: body.querySelector("strong")?.textContent, links: body.querySelectorAll("a").length }; })()');
      assert.deepEqual(shown, { event: '**bold** https://attacker.example/x', bold: 'it', links: 0 });
      await shoot('12-event-in-conversation');
    });
  }),
};

export const appFlows = [appFlow, routinesFlow, roomsFlow, triggersFlow];
