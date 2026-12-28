import { afterEach, expect, test, vi } from 'vitest';
import { DaemonClient, isUnsupported, problemText, type Fetch } from '../src/api/client';
import type { AgentEvent } from '../src/api/schema';
import { eventStream, fakeFetch, frame, json, randomBytes } from './helpers';

const clientWith = (fetch: Fetch) => new DaemonClient({ url: 'http://box:7718', token: 'secret', fetch, randomBytes });
const at = '2026-01-01T00:00:00.000Z';

async function collect(stream: AsyncGenerator<AgentEvent[]>) {
  const events: AgentEvent[] = [];
  for await (const batch of stream) events.push(...batch);
  return events;
}

afterEach(() => vi.useRealTimers());

test('sends the token and the body, and never follows a redirect', async () => {
  const seen = vi.fn();
  const { fetch, sent } = fakeFetch(() => json({ result: 'started' }, 202));
  await clientWith((url, init) => (seen(init), fetch(url, init))).post('a/b', { text: 'hi', turnId: 't1', selection: { provider: 'claude-cli', model: 'opus' } });
  expect(sent).toEqual([
    {
      url: 'http://box:7718/v1/sessions/a%2Fb/messages?concurrent=1',
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer secret' },
      body: { text: 'hi', turnId: 't1', selection: { provider: 'claude-cli', model: 'opus' } },
    },
  ]);
  expect(seen).toHaveBeenCalledWith(expect.objectContaining({ redirect: 'error', credentials: 'omit' }));
});

test.each([
  ['a missing endpoint', json({ error: 'there is no such endpoint' }, 404), { problem: 'unsupported' }],
  ['a missing session', json({ error: 'there is no such session' }, 404), { problem: 'rejected', message: 'there is no such session' }],
  ['a refused token', json({ error: 'x' }, 401), { problem: 'refused', message: expect.stringContaining('refused the token') }],
  ['an error without a reason', new Response('<html>', { status: 500 }), { problem: 'rejected', message: expect.stringContaining('500') }],
  ['a page from another program', new Response('<html>'), { problem: 'malformed' }],
])('explains %s', async (_, reply, expected) => {
  await expect(clientWith(fakeFetch(() => reply).fetch).memories()).rejects.toMatchObject(expected);
});

test('sends the values of a Vault form to it, or dismisses it', async () => {
  const { fetch, sent } = fakeFetch(() => json({ result: 'saved' }));
  await clientWith(fetch).answerVaultForm('s1', 'call/1', { key: 'sk-dummy-0123456789' });
  await clientWith(fetch).answerVaultForm('s1', 'call/1', null);
  expect(sent.map(({ method, url, body }) => [method, url, body])).toEqual([
    ['POST', 'http://box:7718/v1/sessions/s1/vault-forms/call%2F1', { values: { key: 'sk-dummy-0123456789' } }],
    ['POST', 'http://box:7718/v1/sessions/s1/vault-forms/call%2F1/dismiss', {}],
  ]);
});

test('lists, reads and changes skills', async () => {
  const text = { name: 'Weekly report', description: 'For Friday', instructions: '# Steps' };
  const skill = { slug: 'weekly-report', ...text, files: ['template.md'] };
  const list = { skills: [{ slug: 'weekly-report', name: 'Weekly report', description: 'For Friday' }], broken: [{ folder: 'old', problem: 'there is no SKILL.md' }] };
  const { fetch, sent } = fakeFetch((request) => json(request.method === 'DELETE' ? { removed: 'weekly-report' } : request.url.endsWith('/skills') && request.method === 'GET' ? list : skill));
  const client = clientWith(fetch);
  expect(await client.skills()).toEqual(list);
  expect(await client.skill('weekly-report')).toEqual(skill);
  expect(await client.createSkill({ slug: 'weekly-report', ...text })).toEqual(skill);
  expect(await client.saveSkill('weekly-report', text)).toEqual(skill);
  await client.removeSkill('weekly-report');
  expect(sent.map(({ method, url, body }) => [method, url.replace('http://box:7718', ''), body])).toEqual([
    ['GET', '/v1/skills', undefined],
    ['GET', '/v1/skills/weekly-report', undefined],
    ['POST', '/v1/skills', { slug: 'weekly-report', ...text }],
    ['PUT', '/v1/skills/weekly-report', text],
    ['DELETE', '/v1/skills/weekly-report', undefined],
  ]);
});

test('tells a computer without skills from a skill that is missing or refused', async () => {
  const failure = (reply: Response) => clientWith(fakeFetch(() => reply).fetch).skills().catch((error: unknown) => error);
  expect(isUnsupported(await failure(json({ error: 'there is no such endpoint' }, 404)))).toBe(true);
  expect(isUnsupported(await failure(json({ error: 'there is no such skill' }, 404)))).toBe(false);
  const refused = await failure(json({ error: 'there is already a skill named weekly-report' }, 409));
  expect(isUnsupported(refused)).toBe(false);
  expect(problemText(refused)).toBe('there is already a skill named weekly-report');
  expect(isUnsupported(new Error('there is no such endpoint'))).toBe(false);
});

test.each([
  ['knows another token', fakeFetch(() => json({}), 'other').fetch, /does not match/],
  ['is not the relay', async () => json({ error: 'no' }, 401), /does not go through the Skydocked relay/],
  ['repeats the nonce', async (url: string) => new Response(new URL(url).searchParams.get('nonce')), /does not match/],
] as [string, Fetch, RegExp][])('never sends the token to a program that %s', async (_, fetch, message) => {
  const sent: string[] = [];
  const client = clientWith((url, init) => (sent.push(JSON.stringify([url, init.headers])), fetch(url, init)));
  await expect(client.sessions()).rejects.toMatchObject({ problem: 'unproven', message: expect.stringMatching(message) });
  await expect(client.post('s', { text: 'private', turnId: 't' })).rejects.toMatchObject({ problem: 'unproven' });
  expect(sent).toHaveLength(2);
  expect(sent.join()).not.toMatch(/secret|private|authorization/);
});

test('checks the other side again before every request', async () => {
  let isHome = true;
  const home = fakeFetch(() => json({ status: 'ok' }));
  const hostile = fakeFetch(() => json({ status: 'ok' }), 'other');
  const client = clientWith((url, init) => (isHome ? home : hostile).fetch(url, init));
  await client.health();
  isHome = false;
  await expect(client.health()).rejects.toMatchObject({ problem: 'unproven' });
  expect(hostile.sent).toEqual([]);
});

test('explains a computer that cannot be reached', async () => {
  const client = clientWith(() => Promise.reject(new TypeError('Network request failed')));
  await expect(client.health()).rejects.toMatchObject({ problem: 'unreachable', message: expect.stringContaining('Tailscale') });
});

test('gives up on a computer that never answers', async () => {
  vi.useFakeTimers();
  const client = clientWith((_, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))));
  const health = expect(client.health()).rejects.toMatchObject({ problem: 'unreachable' });
  await vi.advanceTimersByTimeAsync(8_000);
  await health;
});

test('streams events from the cursor, across cuts inside a character', async () => {
  const text = 'Grüße 👋';
  const bytes = new TextEncoder().encode(frame({ seq: 8, kind: 'turn_started', at, turnId: 't', text } as { seq: number }));
  const { fetch, sent } = fakeFetch(() => eventStream([': ping\n\n', ...Array.from(bytes, (byte) => Uint8Array.of(byte))]));
  const events = await collect(clientWith(fetch).stream('s', 7, new AbortController().signal));
  expect(events).toMatchObject([{ kind: 'turn_started', seq: 8, text }]);
  expect(sent[0]).toMatchObject({ url: 'http://box:7718/v1/sessions/s/stream', headers: { 'last-event-id': '7' } });
});

test('keeps the cursor moving past a kind of event it does not know', async () => {
  const { fetch } = fakeFetch(() => eventStream([frame({ seq: 9, kind: 'hologram_started', at } as { seq: number })]));
  expect(await collect(clientWith(fetch).stream('s', 0, new AbortController().signal))).toEqual([{ kind: 'other', seq: 9, at }]);
});

test('drops a stream that goes silent', async () => {
  vi.useFakeTimers();
  const { fetch } = fakeFetch((_, signal) => {
    const body = new ReadableStream<Uint8Array>({ start: (controller) => signal.addEventListener('abort', () => controller.error(new Error('aborted'))) });
    return new Response(body);
  });
  const client = clientWith(fetch);
  const ended = expect(collect(client.stream('s', 0, new AbortController().signal))).rejects.toMatchObject({ problem: 'unreachable' });
  await vi.advanceTimersByTimeAsync(40_000);
  await ended;
});

test('creates, changes and deletes a routine', async () => {
  const made = { title: 'Plan', prompt: 'Plan the day', schedule: { kind: 'interval' as const, everySeconds: 3_600 } };
  const routine = { id: 'r/1', ...made, paused: false, nextRunAt: at, createdAt: at };
  const { fetch, sent } = fakeFetch(({ method }) => json(method === 'DELETE' ? { removed: 'r/1' } : routine));
  const client = clientWith(fetch);
  expect(await client.createRoutine(made)).toMatchObject(made);
  expect(await client.updateRoutine('r/1', { title: 'Plan' })).toMatchObject({ id: 'r/1' });
  await client.removeRoutine('r/1');
  expect(sent.map(({ method, url, body }) => [method, url, body])).toEqual([
    ['POST', 'http://box:7718/v1/routines', made],
    ['PATCH', 'http://box:7718/v1/routines/r%2F1', { title: 'Plan' }],
    ['DELETE', 'http://box:7718/v1/routines/r%2F1', undefined],
  ]);
});

const report = { path: 'reports/a b.md', type: 'text/markdown', size: 9, modifiedAt: at };

test('lists, previews and deletes workspace files', async () => {
  const preview = { file: report, preview: { kind: 'text', text: '# Report\n', truncated: false } };
  const { fetch, sent } = fakeFetch(({ method, url }) => json(method === 'DELETE' ? { removed: true } : url.includes('/preview') ? preview : { files: [report], truncated: true }));
  const client = clientWith(fetch);
  expect(await client.library()).toEqual({ files: [report], truncated: true });
  expect(await client.previewFile(report.path)).toEqual(preview);
  await client.removeFile(report.path);
  expect(sent.map(({ method, url }) => [method, url.replace('http://box:7718', '')])).toEqual([
    ['GET', '/v1/library'],
    ['GET', '/v1/library/preview?path=reports%2Fa%20b.md'],
    ['DELETE', '/v1/library?path=reports%2Fa%20b.md'],
  ]);
});

test('tells a computer without the Library from a file that is missing or refused', async () => {
  const failure = (reply: Response) => clientWith(fakeFetch(() => reply).fetch).library().catch((error: unknown) => error);
  expect(isUnsupported(await failure(json({ error: 'there is no such endpoint' }, 404)))).toBe(true);
  const missing = await failure(json({ error: 'there is no such file' }, 404));
  expect(isUnsupported(missing)).toBe(false);
  expect(missing).toMatchObject({ message: 'there is no such file' });
});

const download = async (reply: Response) => {
  const chunks: Uint8Array[] = [];
  for await (const chunk of clientWith(fakeFetch(() => reply).fetch).fileContent('a.bin')) chunks.push(chunk);
  return Buffer.concat(chunks);
};

test('downloads the exact bytes of a file', async () => {
  const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
  expect(new Uint8Array(await download(new Response(bytes, { headers: { 'content-length': '256' } })))).toEqual(bytes);
  expect(await download(new Response(new Uint8Array(), { headers: { 'content-length': '0' } }))).toHaveLength(0);
});

test('refuses a download that stops early, and shows what the daemon refused', async () => {
  await expect(download(new Response('half', { headers: { 'content-length': '8' } }))).rejects.toMatchObject({ problem: 'malformed', message: expect.stringContaining('only a part') });
  await expect(download(json({ error: 'there is no such file' }, 404))).rejects.toMatchObject({ problem: 'rejected', message: 'there is no such file' });
});

test('asks for the events after the last one it has', async () => {
  const event = { kind: 'turn_started', seq: 201, at, turnId: 't1', text: 'hi' };
  const { fetch, sent } = fakeFetch(() => json({ events: [event] }));
  expect(await clientWith(fetch).events('s/1', 200)).toEqual([event]);
  expect(sent[0]?.url).toBe('http://box:7718/v1/sessions/s%2F1/events?after=200');
});

test('reopens a goal and addresses its original Page version and draft', async () => {
  const draft = { outcome: 'Keep the workshop roster current', nextStep: 'Compare seats', trigger: 'The roster changes', source: { kind: 'routine' as const, id: 'routine-1' } };
  const goal = { ...draft, id: 'goal-1', owner: 'local', closedAt: null };
  const card = {
    id: 'draft-1', revision: 0, state: 'pending', error: null, unconfirmed: false, sentAt: null,
    draft: { service: 'slack', target: '#workshop', threadTs: '', body: '19 seats' },
  };
  const decision = { id: 'draft:draft-1', kind: 'decision', at, title: 'Message draft', reference: { kind: 'draft', source: { draftId: card.id, callId: 'draft-call', sessionId: 'run-2' } } };
  const evidence = { id: 'page:roster:2', kind: 'evidence', at, title: 'Workshop roster', reference: { kind: 'page', id: 'roster', version: 2, stale: false } };
  const detail = { goal, sourceTitle: 'Workshop check', unavailableSources: 0, schedule: null, lastChange: evidence, evidence, timeline: [evidence, decision], pending: [decision], suggestion: null };
  const { fetch, sent } = fakeFetch(({ url, method }) => {
    const { pathname, search } = new URL(url);
    if (pathname === '/v1/goals') return json(method === 'POST' ? goal : { goals: [goal] });
    if (pathname === '/v1/goals/goal-1') return json(detail);
    if (pathname === '/v1/goals/goal-1/close') return json({ ...goal, closedAt: at });
    if (pathname === '/v1/pages/roster' && search === '?theme=dark&version=2') return json({
      id: 'roster', title: 'Workshop roster', version: 2, latest: 2, updatedAt: at, html: '<p>19 seats</p>', revisions: [], share: null,
    });
    if (pathname === '/v1/draft-cards/draft-1') return json({ card });
    return json({ error: 'Unexpected fixture request' }, 404);
  });
  const client = clientWith(fetch);
  expect(await client.trackGoal(draft)).toEqual(goal);
  expect(await client.goals()).toEqual([goal]);
  const reopened = await clientWith(fetch).goal(goal.id);
  const page = reopened.evidence?.reference;
  const pending = reopened.pending[0]?.reference;
  if (page?.kind !== 'page' || pending?.kind !== 'draft') throw new Error('Expected versioned evidence and the original draft');
  expect(await client.page(page.id, page.version, 'dark')).toMatchObject({ html: '<p>19 seats</p>' });
  expect(await client.draftCard(pending.source.draftId)).toMatchObject({ id: card.id, draft: { body: '19 seats' } });
  expect(await client.closeGoal(goal.id, true)).toMatchObject({ closedAt: at });
  expect(sent.at(-1)?.body).toEqual({ pauseSchedule: true });
});
