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
      await becomes('Orbit.messages().length > 0');
      for (const selector of ['#sidebar [data-bot]', '.msg', '#composer-input', '#details']) {
        assert.equal(await tab.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)})?.checkVisibility())`), true, `${selector} is not visible`);
      }
      await shoot('1-opened');
    });
    await step('a new Bot is created and asks its first question', async () => {
      await tab.click('[data-action="create-bot"]');
      await tab.click('dialog[open] input[name="name"]');
      await tab.type('Beacon');
      await tab.click('dialog[open] [type="submit"]');
      await becomes('Orbit.current().name === "Beacon"');
      await becomes('Orbit.messages().some(({ kind }) => kind === "question")');
      await shoot('2-bot-created');
    });
    await step('an approval card can be allowed', async () => {
      await tab.click('#sidebar [data-bot="sprocket"]');
      await becomes('document.querySelector(\'[data-action="approval-allow"]\')');
      await shoot('3-approval-waiting');
      await tab.click('[data-action="approval-allow"]');
      await becomes('Orbit.messages().some(({ kind, state }) => kind === "approval" && state === "allowed")');
      await shoot('4-approval-allowed');
    });
    await step('stop ends a running task', async () => {
      await tab.click('#sidebar [data-bot="pip"]');
      await tab.click('#composer-input');
      await tab.type('run the tests');
      await tab.key('Enter');
      await becomes('Orbit.messages().at(-1).kind === "tool"');
      await tab.click('[data-action="stop"]');
      await becomes('Orbit.messages().at(-1).took === "Stopped"');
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
      await becomes('Orbit.messages().length > 0');
      await tab.click('#sidebar [data-bot="pip"]');
      await tab.click('[data-action="open-routines"]');
      await becomes('document.querySelectorAll(".dialog-routines [data-page]").length === Orbit.current().routines.length');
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
      await becomes('Orbit.messages().length > 0');
      await tab.click('#sidebar [data-bot="pip"]');
      await tab.click('[data-action="open-routines"]');
      await tab.click('.dialog-routines [data-page]:nth-last-of-type(2)');
      await outcomes(['stopped', 'completed', 'completed']);
      await shoot('10-run-history');
    });
    await step('deleting it removes it from the list', async () => {
      const before = await tab.evaluate('Orbit.current().routines.length');
      await press('delete-routine');
      await becomes('document.querySelectorAll("dialog[open]").length === 2');
      await shoot('11-delete-routine');
      await tab.key('Enter');
      await becomes(`Orbit.current().routines.length === ${before - 1}`);
    });
  }),
};

export const appFlows = [appFlow, routinesFlow, roomsFlow];
