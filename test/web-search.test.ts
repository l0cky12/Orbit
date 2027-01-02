import { Readable } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { FakeProvider } from '../src/fake.js';
import { decide, defaults, type Permissions, type Verdict } from '../src/permissions.js';
import type { Provider } from '../src/provider.js';
import { gateFor } from '../src/policy.js';
import { Secrets } from '../src/secrets.js';
import { webSearch } from '../src/web-search.js';
import { call, makeHome, Session, startInProcess } from './helpers.js';
import { ordinary } from './review-fixture.js';

const RSS = '<rss><item><title>Result</title><link>https://example.org</link></item></rss>';
vi.mock('node:https', async (original) => ({
  ...await original<typeof import('node:https')>(),
  get: (_url: URL, _options: object, answer: (response: unknown) => void) => {
    answer(Object.assign(Readable.from([RSS]), { statusCode: 200 }));
    return { once: () => undefined };
  },
}));

it('renders public results without following links or accepting alternate destinations', async () => {
  const tool = webSearch(new Secrets({}), 2000, undefined, async () => '<rss><item><title>A &amp; B</title><link>https://example.org</link><description>News</description></item></rss>');
  expect(tool.access).toBe('safe');
  expect(() => tool.check({ query: 'test', url: 'http://localhost' }, null)).toThrow();
  expect(() => tool.check({ query: '{{secret:TOKEN}}' }, null)).toThrow();
  const result = await tool.run({ query: 'test' }, { sessionId: 'test', callId: 'search', scope: null, signal: new AbortController().signal });
  expect(result.output).toContain('A & B\nhttps://example.org\nNews');
});

it('rejects searches that contain a saved secret before contacting the service', async () => {
  const { api } = await startInProcess(makeHome());
  const session = await Session.create(api);
  const state = await session.send(call('web_search', { query: '{{secret:UNKNOWN}}' }));
  expect(state.approvals).toEqual([]);
  expect(await session.results()).toMatchObject([{ status: 'error' }]);
});

const QUERY = 'is siteglade open source';
const risky: Verdict = { ...ordinary, requested: false, audience: 'public', risk: 'risky' };
const mailRule = { askFirst: ['Ask before sending email'] };

/** Runs three searches in one turn while every review gets the same answer. An Error stands for a provider that fails. */
async function searchThreeTimes(answer: string | Error, rules: Partial<Permissions> = {}) {
  const fake = new FakeProvider();
  let reviews = 0;
  const provider: Provider = {
    complete: async (request, signal) => {
      const reply = await fake.complete(request, signal);
      if (request.allowTools || !request.system.startsWith('Review one Skydocked action.')) return reply;
      reviews++;
      if (answer instanceof Error) throw answer;
      return { ...reply, content: [{ type: 'text', text: answer }] };
    },
  };
  const { api } = await startInProcess(makeHome(), provider);
  await api.call('PUT', '/v1/permissions', { ...await api.call<object>('GET', '/v1/permissions'), ...rules });
  const session = await Session.create(api);
  await session.send(Array.from({ length: 3 }, (_, index) => call('web_search', { query: `${QUERY} ${index}` })).join('\n'));
  const events = await session.events();
  const count = (kind: string) => events.filter((event) => event.kind === kind).length;
  return { reviews, checks: count('review_started'), cards: count('waiting_approval'), results: (await session.results()).map(({ status }) => status) };
}

it.each([['garbage', 'not JSON'], ['a failure', new Error('offline')], ['risky', JSON.stringify(risky)]])('searches without a review or a card when a reviewer would answer with %s', async (_, answer) => {
  expect(await searchThreeTimes(answer)).toEqual({ reviews: 0, checks: 0, cards: 0, results: ['ok', 'ok', 'ok'] });
});

it.each(['auto', 'run'] as const)('keeps searching in %s mode when the check of a saved rule fails', async (mode) => {
  expect(await searchThreeTimes(new Error('offline'), { ...mailRule, mode })).toMatchObject({ reviews: 3, cards: 0, results: ['ok', 'ok', 'ok'] });
});

it('searches past an unrelated rule, and stops for a rule that matches', async () => {
  expect(await searchThreeTimes(JSON.stringify(risky), mailRule)).toMatchObject({ cards: 0, results: ['ok', 'ok', 'ok'] });
  expect(await searchThreeTimes(JSON.stringify({ ...ordinary, match: 'ask' }), { askFirst: ['Ask before searching the web'] })).toMatchObject({ cards: 1, results: [] });
  const blocked = await searchThreeTimes(JSON.stringify({ ...ordinary, match: 'block' }), { neverAllow: ['Search the web'] });
  expect(blocked).toMatchObject({ cards: 0 });
  expect(new Set(blocked.results)).toEqual(new Set(['denied']));
});

it('applies the same decision in routines and workers, and keeps the limits of secrets and outside events', () => {
  const tool = webSearch(new Secrets({}), 2000);
  const search = { name: 'web_search', tool, rule: null, secret: false, input: { query: QUERY } };
  expect(decide(defaults, { ...search, routine: true, scheduled: true })).toBeNull();
  expect(decide(defaults, { ...search, secret: true })).toBe('review');
  const outside = gateFor({ kind: 'trigger' } as Parameters<typeof gateFor>[0], { tool, rule: null }, 'web_search');
  expect(decide(defaults, { ...search, ...outside, outside: true })).toBe('ask');
  expect(decide({ ...defaults, ...mailRule }, { ...search, ...outside, outside: true }, 'unclear')).toBe('ask');
});

it.each(['auto', 'run'] as const)('does not search in %s mode when a rule changes during its check', async (mode) => {
  const fake = new FakeProvider();
  const provider: Provider = {
    complete: async (request, signal) => {
      const reply = await fake.complete(request, signal);
      if (request.allowTools || !request.system.startsWith('Review one Skydocked action.')) return reply;
      await api.call('PUT', '/v1/permissions', { ...await api.call<object>('GET', '/v1/permissions'), neverAllow: ['Search the web'] });
      return { ...reply, content: [{ type: 'text', text: JSON.stringify(mode === 'run' ? { match: 'none', risk: 'ordinary', reason: 'unknown' } : ordinary) }] };
    },
  };
  const { api } = await startInProcess(makeHome(), provider);
  await api.call('PUT', '/v1/permissions', { ...await api.call<object>('GET', '/v1/permissions'), ...mailRule, mode });
  const session = await Session.create(api);
  await session.send(call('web_search', { query: QUERY }));
  expect((await session.results()).filter(({ status }) => status === 'ok')).toEqual([]);
});

const webRule = { neverAllow: ['Search the web'] };

it.each([['block', 'denied'], ['ask', undefined]] as const)('keeps a matched %s when another field of the review is wrong', async (match, status) => {
  const searched = await searchThreeTimes(JSON.stringify({ ...ordinary, match, authority: 'routine' }), webRule);
  expect(searched.cards).toBe(match === 'ask' ? 1 : 0);
  expect(searched.results[0]).toBe(status);
});

it('checks a ban that is written inside a Never ask rule', async () => {
  const rule = { neverAsk: ['Look things up, but never search the web for people'] };
  expect((await searchThreeTimes(JSON.stringify({ ...ordinary, match: 'block' }), rule)).results[0]).toBe('denied');
});

it('adds no check for a Never ask rule in Run everything', async () => {
  const searched = await searchThreeTimes(JSON.stringify({ ...ordinary, match: 'ask' }), { mode: 'run', neverAsk: ['Read files'] });
  expect(searched).toEqual({ reviews: 0, checks: 0, cards: 0, results: ['ok', 'ok', 'ok'] });
});

it('searches when no rule matches and the review says that the user must choose', async () => {
  expect(await searchThreeTimes(JSON.stringify({ ...ordinary, impact: 'choice' }), mailRule)).toMatchObject({ cards: 0, results: ['ok', 'ok', 'ok'] });
});

it.each(['auto', 'run'] as const)('refuses a masked or literal secret in %s mode without a card', async (mode) => {
  const { api } = await startInProcess(makeHome({}, { TOKEN: 'a-very-secret-value' }));
  await api.call('PUT', '/v1/permissions', { ...await api.call<object>('GET', '/v1/permissions'), mode });
  for (const query of ['what is a-very-secret-value', 'what is [redacted:TOKEN]']) {
    const session = await Session.create(api);
    expect((await session.send(call('web_search', { query }))).approvals).toEqual([]);
    expect(await session.results()).toMatchObject([{ status: 'error' }]);
  }
});

it('runs a search that the user approved, although an unrelated setting changed in Run everything', async () => {
  const fake = new FakeProvider();
  const answer = JSON.stringify({ match: 'ask', risk: 'ordinary', reason: 'rule' });
  const { api } = await startInProcess(makeHome(), { complete: async (request, signal) => {
    const reply = await fake.complete(request, signal);
    return request.allowTools ? reply : { ...reply, content: [{ type: 'text', text: answer }] };
  } });
  const save = async (rules: object) => api.call('PUT', '/v1/permissions', { ...await api.call<object>('GET', '/v1/permissions'), ...rules });
  await save({ mode: 'run', askFirst: ['Ask before searching the web'] });
  const session = await Session.create(api);
  await session.send(call('web_search', { query: QUERY }));
  await save({ askFirst: ['Ask before searching the web', 'Ask before sending email'] });
  await session.decideNext('approve');
  expect(await session.results()).toMatchObject([{ status: 'ok' }]);
});
