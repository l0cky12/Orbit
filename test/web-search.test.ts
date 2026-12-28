import { it } from 'vitest';
import { Secrets } from '../src/secrets.js';
import { webSearch } from '../src/web-search.js';
import { call, makeHome, Session, startInProcess } from './helpers.js';

it('renders public results without following links or accepting alternate destinations', async ({ expect }) => {
  const tool = webSearch(new Secrets({}), 2000, undefined, async () => '<rss><item><title>A &amp; B</title><link>https://example.org</link><description>News</description></item></rss>');
  expect(tool.access).toBe('safe');
  expect(() => tool.check({ query: 'test', url: 'http://localhost' }, null)).toThrow();
  expect(() => tool.check({ query: '{{secret:TOKEN}}' }, null)).toThrow();
  const result = await tool.run({ query: 'test' }, { sessionId: 'test', callId: 'search', scope: null, signal: new AbortController().signal });
  expect(result.output).toContain('A & B\nhttps://example.org\nNews');
});

it('rejects searches that contain a saved secret before contacting the service', async ({ expect }) => {
  const { api } = await startInProcess(makeHome());
  const session = await Session.create(api);
  const state = await session.send(call('web_search', { query: '{{secret:UNKNOWN}}' }));
  expect(state.approvals).toEqual([]);
  expect(await session.results()).toMatchObject([{ status: 'error' }]);
});
