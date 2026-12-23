import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch } from '../../tools/visual/browser.mjs';
import { root, until } from './harness.mjs';

const page = `${pathToFileURL(join(root, 'app/dist/index.html'))}?theme=dark`;

const finishAnimations = `Promise.allSettled(document.getAnimations()
  .filter((animation) => animation.effect.getComputedTiming().endTime < Infinity)
  .map((animation) => animation.finished)).then(() => true)`;

export const appFlow = {
  name: 'app',
  async run({ step, folder }) {
    const browser = await launch();
    try {
      const tab = await browser.page({ width: 1536, height: 912 });
      const becomes = (expression) => until(expression, () => tab.evaluate(`Boolean(${expression})`));
      const shoot = async (name) => {
        await tab.evaluate(finishAnimations);
        await tab.settle();
        writeFileSync(join(folder, `${name}.png`), await tab.screenshot());
      };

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
      await step('the page reported no error', () => assert.deepEqual(tab.errors, []));
    } finally {
      await browser.close();
    }
  },
};
