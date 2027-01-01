import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeGitHub, freshId, type GitHub, INSTALLATION_ID, newReport, send, TOKEN, useOwnHour, withId } from './harness';

useOwnHour();
afterEach(() => {
  vi.restoreAllMocks();
});

const issuePosts = (github: GitHub) => github.sent.filter(({ path }) => path.endsWith('/issues'));

describe('the GitHub App', () => {
  it('files the issue in the fixed repository with a token for issues only', async () => {
    const github = fakeGitHub();
    const response = await send({ ...newReport(), diagnostics: { version: '1.2.3', errors: 2 } });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ number: 100 });

    const [mint, issue, revoke] = github.sent;
    expect(mint).toMatchObject({
      method: 'POST',
      path: `/app/installations/${INSTALLATION_ID}/access_tokens`,
      body: { repositories: ['Skydocked'], permissions: { issues: 'write' } },
    });
    expect(issue).toMatchObject({ method: 'POST', path: '/repos/l0cky12/Skydocked/issues', authorization: `Bearer ${TOKEN}` });
    expect(Object.keys(issue?.body)).toEqual(['title', 'body']);
    expect(revoke).toMatchObject({ method: 'DELETE', path: '/installation/token', authorization: `Bearer ${TOKEN}` });
    expect(github.sent).toHaveLength(3);
    for (const sent of github.sent) {
      expect(sent.redirect).toBe('manual');
      expect(sent.headers.get('user-agent')).toBeTruthy();
    }
  });

  it('gives the client nothing from GitHub except the issue number', async () => {
    fakeGitHub();
    const response = await send(newReport());
    expect(await response.text()).toBe('{"number":100}');
    expect([...response.headers.keys()].sort()).toEqual(['cache-control', 'content-type', 'x-content-type-options']);
  });

  it('still answers when the token cannot be revoked', async () => {
    const github = fakeGitHub();
    github.loseRevoke = true;
    expect((await send(newReport())).status).toBe(201);
    expect(github.issues).toHaveLength(1);
  });
});

describe('the issue text', () => {
  const file = async (description: string, diagnostics?: object) => {
    const github = fakeGitHub();
    expect((await send({ ...withId(freshId()), description, ...(diagnostics && { diagnostics }) })).status).toBe(201);
    return github.issues[0]!;
  };

  it('keeps the text in a code block with every line marked', async () => {
    const { body } = await file('first line\n\n/assign @alice\n# heading');
    expect(body).toContain('```\n| first line\n| \n| /assign @alice\n| # heading\n```');
    expect(body.split('\n').filter((line) => line.startsWith('/') || line.startsWith('@') || line.startsWith('#'))).toEqual([]);
  });

  it('uses a longer fence than any backticks in the text', async () => {
    const { body } = await file('before ````` ``` after\n```\n@everyone');
    expect(body).toContain('``````\n| before ````` ``` after\n| ```\n| @everyone\n``````');
  });

  it('shows diagnostics and the id outside the code block', async () => {
    const { body } = await file('x', { version: '1.2.3', sandbox: false, errors: 0, platform: 'linux' });
    expect(body).toContain('## Diagnostics\n\n- Skydocked: 1.2.3\n- Platform: linux\n- Bubblewrap available: false\n- Recent errors: 0\n');
    expect(body.endsWith(`Report id: \`${body.match(/[0-9a-f-]{36}/)?.[0]}\``)).toBe(true);
  });

  it.each([
    ['a mention and a link', '@org/team [click](https://evil.example) #123', 'Bug report: org team click https evil.example 123'],
    ['a command', '/close now!', 'Bug report: close now'],
    ['markup', '<img src=x onerror=alert(1)> **bold**', 'Bug report: img src x onerror alert 1 bold'],
    ['a non-English report', '画面が消えます', 'Bug report: 画面が消えます'],
    ['nothing usable', '@@@ ###', 'Bug report: no summary'],
    ['a long first line', `${'word '.repeat(30)}`, `Bug report: ${'word '.repeat(12).trim()}`],
    ['a later line', '\n\nsecond', 'Bug report: second'],
  ])('writes a safe title for %s', async (_name, description, title) => {
    expect((await file(description)).title).toBe(title);
  });
});

describe('deduplication', () => {
  it('answers a retry with the same issue number and files nothing new', async () => {
    const github = fakeGitHub();
    const body = withId(freshId(), { diagnostics: { errors: 1, version: '1.0.0' } });
    expect((await send(body)).status).toBe(201);
    const retry = await send({ ...body, diagnostics: { version: '1.0.0', errors: 1 } });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ number: 100 });
    expect(issuePosts(github)).toHaveLength(1);
  });

  it('treats the same id in another case as the same report', async () => {
    const github = fakeGitHub();
    const id = freshId();
    const upper = id.toUpperCase();
    expect(upper).not.toBe(id);
    const first = await send(withId(id));
    const retry = await send(withId(upper));
    expect([first.status, retry.status]).toEqual([201, 200]);
    expect(await first.json()).toEqual({ number: 100 });
    expect(await retry.json()).toEqual({ number: 100 });
    expect(issuePosts(github)).toHaveLength(1);
    expect(github.issues).toHaveLength(1);
  });

  it.each<[string, object]>([
    ['other text', { description: 'something else' }],
    ['text with other space inside', { description: 'The daemon stops  when I close the lid.' }],
    ['added diagnostics', { diagnostics: { errors: 1 } }],
  ])('answers 409 when the id comes back with %s', async (_name, change) => {
    const github = fakeGitHub();
    const id = freshId();
    expect((await send(withId(id))).status).toBe(201);
    const response = await send(withId(id, change));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'id_conflict' });
    expect(issuePosts(github)).toHaveLength(1);
  });

  it('files one issue for concurrent requests and answers the other with 409', async () => {
    const github = fakeGitHub();
    let release = () => {};
    const gate = new Promise<void>((resolve) => void (release = resolve));
    github.onIssue(async () => {
      await gate;
      return 'create' as const;
    });
    const body = withId(freshId());
    const first = send(body);
    await vi.waitFor(() => expect(issuePosts(github)).toHaveLength(1));
    const second = await send(body);
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: 'report_pending' });
    expect(second.headers.get('retry-after')).toBe('60');
    release();
    expect((await first).status).toBe(201);
    expect((await send(body)).status).toBe(200);
    expect(issuePosts(github)).toHaveLength(1);
  });

  it('files one issue when many identical requests arrive together', async () => {
    const github = fakeGitHub();
    const body = withId(freshId());
    const statuses = (await Promise.all(Array.from({ length: 6 }, () => send(body)))).map((response) => response.status);
    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    expect(statuses.filter((status) => status === 409)).toHaveLength(5);
    expect(github.issues).toHaveLength(1);
  });

  it('keeps different ids apart', async () => {
    const github = fakeGitHub();
    expect((await send(withId(freshId()))).status).toBe(201);
    expect((await send(withId(freshId()))).status).toBe(201);
    expect(github.issues).toHaveLength(2);
  });
});

describe('when GitHub does not answer cleanly', () => {
  async function uncertain(arrange: (github: GitHub) => void) {
    const github = fakeGitHub();
    arrange(github);
    const body = withId(freshId());
    const first = await send(body);
    expect(first.status).toBe(409);
    expect(await first.json()).toEqual({ error: 'report_uncertain' });
    return { github, body };
  }

  it.each<[string, (github: GitHub) => void]>([
    ['a lost reply after the issue was filed', (github) => github.onIssue(() => 'lose')],
    ['a server error', (github) => github.onIssue(() => new Response(null, { status: 502 }))],
    ['a redirect', (github) => github.onIssue(() => new Response(null, { status: 307, headers: { location: 'https://evil.example/' } }))],
    ['a created reply without a number', (github) => github.onIssue(() => Response.json({ id: 1 }, { status: 201 }))],
    ['a created reply that is not JSON', (github) => github.onIssue(() => new Response('created', { status: 201 }))],
  ])('never files a second issue after %s', async (_name, arrange) => {
    const { github, body } = await uncertain(arrange);
    const retry = await send(body);
    expect(retry.status).toBe(409);
    expect(await retry.json()).toEqual({ error: 'report_pending' });
    expect(issuePosts(github)).toHaveLength(1);
  });

  it('finds the original issue by id after a lost reply and saves the number for later retries', async () => {
    const { github, body } = await uncertain((fake) => fake.onIssue(() => 'lose'));
    vi.setSystemTime(Date.now() + 60_000);
    const retry = await send(body);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ number: 100 });
    const search = github.sent.at(-1)!;
    expect(search.method).toBe('GET');
    expect(search.authorization).toBe('');
    expect(decodeURIComponent(search.path)).toBe(`/search/issues?q=repo:l0cky12/Skydocked is:issue in:body "${body.id}"&per_page=5`);
    expect((await send(body)).status).toBe(200);
    expect(github.sent.at(-1)).toBe(search);
    expect(issuePosts(github)).toHaveLength(1);
  });

  it('never reposts or links an unrelated search result when GitHub cannot confirm delivery', async () => {
    const { github, body } = await uncertain((fake) => fake.onIssue(() => new Response(null, { status: 502 })));
    github.issues.push({ number: 101, title: 'Another issue', body: body.id });
    vi.setSystemTime(Date.now() + 60_000);
    expect((await send(body)).status).toBe(409);
    expect((await send(body)).status).toBe(409);
    expect(github.sent.filter(({ method }) => method === 'GET')).toHaveLength(1);
    expect(issuePosts(github)).toHaveLength(1);
  });

  it('revokes the token even when the issue reply is lost', async () => {
    const { github } = await uncertain((fake) => fake.onIssue(() => 'lose'));
    expect(github.sent.at(-1)).toMatchObject({ method: 'DELETE', path: '/installation/token' });
  });

  it.each([400, 401, 403, 404, 422, 429])('lets the client retry after GitHub refuses with %i', async (status) => {
    const github = fakeGitHub();
    github.onIssue(() => new Response(null, { status }));
    const body = withId(freshId());
    const refused = await send(body);
    expect(refused.status).toBe(503);
    expect(await refused.json()).toEqual({ error: 'github_unavailable' });

    github.onIssue(() => 'create');
    expect((await send(body)).status).toBe(201);
    expect(github.issues).toHaveLength(1);
  });

  it.each<[string, (github: GitHub) => void]>([
    ['refuses a token', (github) => github.onToken(() => new Response(null, { status: 403 }))],
    ['answers a token without the token', (github) => github.onToken(() => Response.json({}, { status: 201 }))],
    ['fails a token with a server error', (github) => github.onToken(() => new Response(null, { status: 500 }))],
  ])('lets the client retry when GitHub %s', async (_name, arrange) => {
    const github = fakeGitHub();
    arrange(github);
    const body = withId(freshId());
    const response = await send(body);
    expect(response.status).toBe(503);
    expect(issuePosts(github)).toEqual([]);
    expect(github.sent.some(({ method }) => method === 'DELETE')).toBe(false);

    github.onToken(() => Response.json({ token: TOKEN }, { status: 201 }));
    expect((await send(body)).status).toBe(201);
  });

  it('answers 503 for a private key that cannot sign', async () => {
    const github = fakeGitHub();
    const response = await send(newReport(), {}, { GITHUB_APP_PRIVATE_KEY: '-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----' });
    expect(response.status).toBe(503);
    expect(github.sent).toEqual([]);
  });
});

describe('limits', () => {
  it('allows a retry if the budget check failed before GitHub was contacted', async () => {
    const github = fakeGitHub();
    const body = newReport();
    const unavailable = { getByName: () => ({ take: async () => { throw new Error('budget unavailable'); } }) };
    const failed = await send(body, {}, { REPORT_BUDGET: unavailable as never });
    expect(failed.status).toBe(503);
    expect(github.sent).toEqual([]);
    expect((await send(body)).status).toBe(201);
    expect(github.issues).toHaveLength(1);
  });

  it('answers 429 when one address sends too many reports', async () => {
    fakeGitHub();
    const headers = { 'cf-connecting-ip': '203.0.113.9' };
    const statuses = [];
    for (let i = 0; i < 7; i++) statuses.push((await send(withId(freshId()), headers)).status);
    expect(statuses).toEqual([201, 201, 201, 201, 201, 429, 429]);
    const limited = await send(withId(freshId()), headers);
    expect(limited.headers.get('retry-after')).toBe('60');
    expect(await limited.json()).toEqual({ error: 'rate_limited' });
  });

  it('counts one IPv6 network once', async () => {
    fakeGitHub();
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await send(withId(freshId()), { 'cf-connecting-ip': `2001:db8:1:2:${i}::1` })).status);
    expect(statuses.at(-1)).toBe(429);
  });

  it('answers 429 once all clients together have filed the limit', async () => {
    const github = fakeGitHub();
    const overrides = { GLOBAL_LIMIT_PER_HOUR: '2' };
    const filed = withId(freshId());
    expect((await send(filed, {}, overrides)).status).toBe(201);
    expect((await send(withId(freshId()), {}, overrides)).status).toBe(201);

    const blocked = withId(freshId());
    const refused = await send(blocked, {}, overrides);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(Number(refused.headers.get('retry-after'))).toBeLessThanOrEqual(3600);
    expect(github.issues).toHaveLength(2);

    expect((await send(filed, {}, overrides)).status).toBe(200);
    expect((await send(blocked, {}, overrides)).status).toBe(429);
    expect((await send(blocked, {}, { GLOBAL_LIMIT_PER_HOUR: '3' })).status).toBe(201);
  });

  it('does not spend the global budget on invalid reports', async () => {
    fakeGitHub();
    const overrides = { GLOBAL_LIMIT_PER_HOUR: '1' };
    expect((await send({ ...newReport(), extra: 1 }, {}, overrides)).status).toBe(400);
    expect((await send({ ...newReport(), description: 'ghp_0123456789abcdefghijklmnopqrstuvwxyz' }, {}, overrides)).status).toBe(422);
    expect((await send(withId(freshId()), {}, overrides)).status).toBe(201);
  });
});

describe('private data', () => {
  it('writes nothing about a report to the logs', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
    const github = fakeGitHub();
    const id = freshId();
    const description = 'PRIVATE-NOTE alice@example.com';
    const body = withId(id, { description });

    github.onIssue(() => 'lose');
    await send(body);
    await send(body);
    github.onIssue(() => new Response('PRIVATE-REPLY', { status: 403 }));
    await send(withId(freshId(), { description }));
    github.onToken(() => new Response('PRIVATE-REPLY', { status: 403 }));
    await send(withId(freshId(), { description }));
    await send({ ...body, extra: 1 });
    await send(withId(freshId(), { description: 'ghp_0123456789abcdefghijklmnopqrstuvwxyz' }));

    const logged = JSON.stringify(logs.flatMap((spy) => spy.mock.calls));
    expect(logged).not.toMatch(/PRIVATE|alice|ghp_|ghs_|BEGIN/);
    expect(logged).not.toContain(id);
    expect(logged).toContain('github_issue_failed');
  });
});
