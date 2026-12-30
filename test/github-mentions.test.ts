import { it } from 'vitest';
import type { SourceOf } from '../src/triggers/event.js';
import { GitHubApi, pollGitHub } from '../src/triggers/github.js';
import { Triggers } from '../src/triggers/triggers.js';
import { makeClockRig } from './clock-rig.js';

it('delivers late GitHub mentions once across overlapping polls and keeps excerpts bounded', async ({ expect }) => {
  const { db, routines, secrets } = makeClockRig();
  const triggers = new Triggers({ db, routines, secrets });
  const source: SourceOf<'github'> = { kind: 'github', repository: 'ana/site', topics: ['issue', 'mention'] };
  const floor = '2030-01-01T10:00:00Z';
  const { id } = routines.create({ title: 'Watch', prompt: 'Summarize', schedule: { kind: 'event', source, filter: [], cooldownSeconds: 0, maxRunsPerHour: 60 } }, new Date(floor));
  const body = 'x'.repeat(4100) + ' @Ana please review ' + 'y'.repeat(5000);
  const item = { user: { login: 'bo' }, body, created_at: '2030-01-01T10:01:00Z', updated_at: '2030-01-01T10:01:00Z' };
  const answers: Record<string, unknown> = {
    '/user': { login: 'ana' },
    '/repos/ana/site/issues': [{ ...item, number: 1, title: 'Report', html_url: 'issue' }],
    '/repos/ana/site/issues/comments': [{ ...item, id: 2, html_url: 'self', user: { login: 'Ana' } }, { ...item, id: 3, html_url: 'other', body: body.replace('@Ana', '@ana-else') }],
    '/repos/ana/site/pulls/comments': [{ ...item, id: 4, html_url: 'review' }],
  };
  const api = new GitHubApi({ url: 'https://github.example', current: () => true, send: async (url) => Response.json(answers[new URL(String(url)).pathname]) });
  for (const readAt of [floor, '2030-01-01T10:02:00Z']) {
    const found = await pollGitHub(source, { floor, readAt }, api, new AbortController().signal);
    const outcomes = found.map((event) => triggers.ingest(id, { ...event, source: 'github' }, new Date('2030-01-01T10:03:00Z')));
    expect(outcomes).toEqual(Array(3).fill(readAt === floor ? 'matched' : 'duplicate'));
  }
  const events = triggers.events(id).reverse();
  expect(events).toMatchObject([
    { type: 'issue.opened', payload: { body: body.slice(0, 4000) } },
    { type: 'mention', outcome: 'matched', payload: { url: 'issue', body: expect.stringContaining('@Ana') } },
    { type: 'mention', outcome: 'matched', payload: { url: 'review', body: expect.stringContaining('@Ana') } },
  ]);
  for (const event of events) expect((event.payload as { body: string }).body.length).toBeLessThanOrEqual(4000);
});

it('matches the full GitHub login on either side of the excerpt limit', async ({ expect }) => {
  const floor = '2030-01-01T10:00:00Z';
  const comments = [];
  const expected: string[] = [];
  for (const end of [3999, 4000, 4001]) for (const suffix of ['', 'x', '-else']) {
    const body = ' '.repeat(end - 4) + '@ana' + suffix;
    const url = String(end) + suffix;
    comments.push({ id: comments.length, html_url: url, user: { login: 'bo' }, body, created_at: floor, updated_at: floor });
    if (!suffix) expected.push('mention:' + url);
  }
  const answers: Record<string, unknown> = { '/user': { login: 'ana' }, '/repos/ana/site/issues/comments': comments };
  const api = new GitHubApi({ url: 'https://github.example', current: () => true,
    send: async url => Response.json(answers[new URL(String(url)).pathname] ?? []) });
  const found = await pollGitHub({ kind: 'github', repository: 'ana/site', topics: ['mention'] }, { floor, readAt: floor }, api, new AbortController().signal);
  expect(found.map(event => event.dedupeKey)).toEqual(expected);
});
