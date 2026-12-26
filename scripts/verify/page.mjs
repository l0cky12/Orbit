import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { until } from './harness.mjs';

export function watching(tab, folder) {
  const becomes = (expression) => until(expression, () => tab.evaluate(`Boolean(${expression})`));
  const shows = (selector) => becomes(`document.querySelector(${JSON.stringify(selector)})`);
  const hides = (selector) => becomes(`!document.querySelector(${JSON.stringify(selector)})`);
  const says = (selector, text) => becomes(`document.querySelector(${JSON.stringify(selector)})?.textContent.includes(${JSON.stringify(text)})`);
  const shoot = async (name) => {
    await tab.wait(400);
    writeFileSync(join(folder, `${name}.png`), await tab.screenshot());
  };
  return { becomes, shows, hides, says, shoot };
}
