import { it, vi } from 'vitest';
import { openInBrowser } from '../src/open-in-browser.js';
import { Secrets } from '../src/secrets.js';

const context = { sessionId: 'test', callId: 'open', scope: null, signal: new AbortController().signal };

it('opens the requested page once and does not claim to have seen it', async ({ expect }) => {
  const open = vi.fn(async () => {});
  const tool = openInBrowser(new Secrets({}), true, open);
  tool.check({ url: 'https://x.com' }, null);
  const { output } = await tool.run({ url: 'https://x.com' }, context);
  expect(open.mock.calls).toEqual([['https://x.com/']]);
  expect(output).toContain('You have not seen the page');
});

it('runs only for a message from the user, and shows a card once the chat holds outside text', ({ expect }) => {
  expect(openInBrowser(new Secrets({}), true)).toMatchObject({ userOnly: true, card: 'after_outside_text', isOffered: true });
  expect(openInBrowser(new Secrets({}), false).isOffered).toBe(false);
});

it('refuses anything but a plain web address', ({ expect }) => {
  const tool = openInBrowser(new Secrets({}), true, async () => {});
  for (const url of ['file:///C:/Windows/win.ini', 'javascript:alert(1)', 'ms-settings:', 'https://user:pass@x.com/', 'https://x.com/?k={{secret:TOKEN}}', 'x.com']) {
    expect(() => tool.check({ url }, null), url).toThrow();
  }
});
