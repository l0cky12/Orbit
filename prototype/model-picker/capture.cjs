const { chromium } = require('playwright');
const { mkdirSync } = require('node:fs');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const dir = '/tmp/orbit-m4-mockup-proof';
mkdirSync(dir, { recursive: true });

async function capture(browser) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 1000 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.setDefaultTimeout(3500);
  for (const variant of ['compact', 'glass', 'tile']) {
    for (const screen of ['picker', 'settings']) {
      const name = variant + '-' + screen;
      await page.goto(pathToFileURL(__dirname + '/index.html') + '?variant=' + variant + '&screen=' + screen);
      await page.evaluate(() => document.fonts.ready);
      await page.locator('#' + screen).waitFor();
      assert.equal(await page.getAttribute('body', 'data-variant'), variant);
      await page.screenshot({ path: dir + '/' + name + '.png' });
      const clipping = await page.evaluate(() =>
        [
          ...document.querySelectorAll(
            'body,main,section,aside,button,div,label,span:not(.logo),b,kbd,small,img',
          ),
        ]
          .filter((el) => {
            const rect = el.getBoundingClientRect();
            return (
              rect.width &&
              (rect.left < 0 ||
                rect.right > innerWidth ||
                rect.bottom > innerHeight ||
                el.scrollWidth > el.clientWidth + 1 ||
                el.scrollHeight > el.clientHeight + 1 ||
                (el.tagName === 'IMG' && !el.naturalWidth))
            );
          })
          .map((el) => el.id || el.outerHTML.slice(0, 65)),
      );
      console.log(name, 'clipping', clipping);
      assert.deepEqual(clipping, []);
    }
    await page.click('button[data-screen=picker]');
    await page.fill('#search', 'sonnet');
    assert.equal(await page.locator('#rows button').count(), 1);
    await page.keyboard.press('Enter');
    assert.equal(await page.textContent('#active'), 'Sonnet 5.5');
    await page.click('[title="xAI"]');
    await page.click('#rows button');
    await page.getByText('Max', { exact: true }).first().click();
    assert.match(await page.textContent('#trigger'), /Grok 4.6 · Max/);
    await page.keyboard.press('Control+1');
    assert.equal(await page.textContent('#active'), 'Astra');
    await page.click('[title="Manage providers"]');
    await page.getByText('Sign in', { exact: true }).click();
    await page.click('#confirm');
    assert.equal(await page.locator('#subscriptions .online').count(), 3);
    await page.locator('#keys button').first().click();
    await page.click('#confirm');
    await page.click('#confirm');
    assert.equal(await page.locator('#keys .online').count(), 2);
    await page.click('button[data-variant="' + (variant === 'glass' ? 'tile' : 'glass') + '"]');
    assert.notEqual(await page.getAttribute('body', 'data-variant'), variant);
  }
  console.log('Browser errors', errors.length, errors);
  assert.deepEqual(errors, []);
}
chromium.launch().then(async (browser) => {
  try {
    await capture(browser);
  } finally {
    await browser.close();
  }
});
