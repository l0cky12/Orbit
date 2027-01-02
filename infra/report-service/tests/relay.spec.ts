import { afterEach, describe, expect, it, vi } from 'vitest';
import { call, fakeGitHub, freshId, type GitHub, INSTALLATION_ID, newReport, send, TOKEN, upstash, useOwnHour, withId } from './harness';

useOwnHour();
afterEach(() => {
  vi.restoreAllMocks();
});

const issuePosts = (github: GitHub) => github.sent.filter(({ method, path }) => method === 'POST' && path.endsWith('/issues'));

describe('the GitHub App', () => {
  it('files the issue in the fixed repository with a token for issues only', async () => {
    const github = fakeGitHub();
    const response = await send({ ...newReport(), diagnostics: { version: '1.2.3', home: true } });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ number: 100 });

    const [mint, issue, revoke] = github.sent;
    expect(mint).toMatchObject({
      method: 'POST',
      path: `/app/installations/${INSTALLATION_ID}/access_tokens`,
      body: { repositories: ['Skydocked-reports'], permissions: { issues: 'write' } },
    });
    expect(issue).toMatchObject({ method: 'POST', path: '/repos/l0cky12/Skydocked-reports/issues', authorization: `Bearer ${TOKEN}` });
    expect(Object.keys(issue?.body)).toEqual(['title', 'body', 'labels']);
    expect(issue?.body.labels).toEqual(['needs-triage']);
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

  it('shows the facts, the steps and the id outside the description', async () => {
    const { body } = await file('x', { version: '0.2.2-nightly.20261231.115', package: 'appimage', system: 'Ubuntu 26.04 LTS', desktop: 'GNOME', session: 'wayland', home: false, provider: 'claude-cli', sandbox: 'fails' });
    expect(body).toContain(
      '## Facts\n\n- Skydocked: 0.2.2-nightly.20261231.115, AppImage\n- System: Ubuntu 26.04 LTS\n- Desktop: GNOME, Wayland\n- Uses Skydocked Home: no\n' +
        '- Default model service: claude-cli\n- Service: not available\n- Settings: not available\n- Sandbox: fails\n',
    );
    expect(body.endsWith(`Report id: \`${body.match(/[0-9a-f-]{36}/)?.[0]}\``)).toBe(true);
    const github = fakeGitHub();
    await send(withId(freshId(), { steps: 'open\n/close' }));
    expect(github.issues[0]?.body).toContain('## Steps\n\n```\n| open\n| /close\n```');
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
    const body = withId(freshId(), { diagnostics: { home: true, version: '1.0.0' } });
    expect((await send(body)).status).toBe(201);
    const retry = await send({ ...body, diagnostics: { version: '1.0.0', home: true } });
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
    ['added diagnostics', { diagnostics: { home: true } }],
    ['added steps', { steps: 'open it' }],
    ['an added email', { email: 'a@example.com' }],
    ['an added log', { log: 'line' }],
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
    const requests = github.sent.length;
    expect((await send(body)).status).toBe(200);
    expect(github.sent).toHaveLength(requests);
    expect(issuePosts(github)).toHaveLength(1);
  });

  it('files the report after a minute when the first attempt made no issue, and links no other report', async () => {
    const { github, body } = await uncertain((fake) => fake.onIssue(() => new Response(null, { status: 502 })));
    github.issues.push({ number: 7, title: 'Another report', body: `\`\`\`\n| Report id: \`${body.id}\`\n\`\`\`` });
    github.onIssue(() => 'create');
    vi.setSystemTime(Date.now() + 60_000);
    const retry = await send(body);
    expect([retry.status, await retry.json()]).toEqual([201, { number: 101 }]);
  });

  it('files nothing while GitHub cannot say whether the issue exists', async () => {
    const { github, body } = await uncertain((fake) => fake.onIssue(() => 'lose'));
    github.refuseList = true;
    vi.setSystemTime(Date.now() + 60_000);
    expect(await (await send(body)).json()).toEqual({ error: 'report_uncertain' });
    expect(await (await send(body)).json()).toEqual({ error: 'report_pending' });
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
    upstash.refuse = (commands) => JSON.stringify(commands).includes('count:issues');
    const failed = await send(body);
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({ error: 'storage_unavailable' });
    upstash.refuse = () => false;
    expect(github.sent).toEqual([]);
    expect((await send(body)).status).toBe(201);
    expect(github.issues).toHaveLength(1);
  });

  it('answers 429 when one address sends too many reports', async () => {
    fakeGitHub();
    const headers = { 'x-real-ip': '203.0.113.9' };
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
    for (let i = 0; i < 6; i++) statuses.push((await send(withId(freshId()), { 'x-real-ip': `2001:db8:1:2:${i}::1` })).status);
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
    vi.setSystemTime(Date.now() + 3_600_000);
    expect((await send(blocked, {}, overrides)).status).toBe(201);
  });

  it('does not spend the global budget on invalid reports', async () => {
    fakeGitHub();
    const overrides = { GLOBAL_LIMIT_PER_HOUR: '1' };
    expect((await send({ ...newReport(), extra: 1 }, {}, overrides)).status).toBe(400);
    expect((await send({ ...newReport(), description: 'ghp_0123456789abcdefghijklmnopqrstuvwxyz' }, {}, overrides)).status).toBe(422);
    expect((await send(withId(freshId()), {}, overrides)).status).toBe(201);
  });
});

describe('the status', () => {
  const ask = (id: string, headers = {}) => call(`/v1/reports/${id}`, { headers });

  it('tells the sender the number and the progress, and nothing else', async () => {
    const github = fakeGitHub();
    const { id } = await filed();
    const issue = github.issues[0]!;
    expect(await (await ask(id)).json()).toEqual({ number: 100, progress: 'received' });
    issue.labels = [{ name: 'accepted' }];
    expect(await (await ask(id.toUpperCase())).json()).toEqual({ number: 100, progress: 'accepted' });
    Object.assign(issue, { state: 'closed', state_reason: 'completed' });
    expect(await (await ask(id)).json()).toEqual({ number: 100, progress: 'fixed' });
    issue.state_reason = 'not_planned';
    expect(await (await ask(id)).json()).toEqual({ number: 100, progress: 'closed' });
  });

  it('gives nothing for an issue number or a guessed id', async () => {
    fakeGitHub();
    await filed();
    for (const id of ['100', crypto.randomUUID(), '../private/x', '']) expect((await ask(id)).status).toBe(404);
  });

  it('has its own limit, so that checks cannot block a report', async () => {
    fakeGitHub();
    const headers = { 'x-real-ip': '203.0.113.77' };
    const body = withId(freshId());
    for (let i = 0; i < 31; i++) await ask(body.id, headers);
    expect((await ask(body.id, headers)).status).toBe(429);
    expect((await send(body, headers)).status).toBe(201);
  });

  async function filed() {
    const body = withId(freshId());
    await send(body);
    return body;
  }
});

describe('the log and the email', () => {
  const privatePart = { email: 'sam@example.com', log: 'Log, 1 lines\nmeeting failed step=opening' };
  const linkIn = (body = '') => new URL(/\((https:[^)]+)\)/.exec(body)?.[1] ?? 'https://none.example/');

  it('stay out of GitHub, and only the link in the issue opens them', async () => {
    const github = fakeGitHub();
    const body = withId(freshId(), privatePart);
    const response = await send(body);
    expect(await response.text()).toBe('{"number":100}');
    expect(JSON.stringify(github.sent.map((sent) => sent.body))).not.toMatch(/sam@|step=opening/);

    const link = linkIn(github.issues[0]?.body);
    expect(link.origin).toBe('https://report.example.com');
    const page = await call(link.pathname);
    expect(await page.text()).toBe('Reply to: sam@example.com\n\nLog, 1 lines\nmeeting failed step=opening');
    expect(page.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(page.headers.get('content-security-policy')).toContain('sandbox');
    for (const path of ['/v1/private/', `/v1/private/${body.id}`, `/v1/private/${'0'.repeat(64)}`]) expect((await call(path)).status).toBe(404);
  });

  it('leave after 90 days, and the record after a year', async () => {
    const github = fakeGitHub();
    const body = withId(freshId(), privatePart);
    await send(body);
    const token = linkIn(github.issues[0]?.body).pathname.split('/').at(-1)!;
    const open = async () => [(await call(`/v1/private/${token}`)).status, (await call(`/v1/reports/${body.id}`)).status];
    const start = Date.now();
    const after = (days: number) => vi.setSystemTime(start + days * 86_400_000);
    after(89);
    expect(await open()).toEqual([200, 200]);
    after(91);
    expect(await open()).toEqual([404, 200]);
    after(364);
    expect(await open()).toEqual([404, 200]);
    after(366);
    expect(await open()).toEqual([404, 404]);
  });

  it('files one issue when the number could not be saved', async () => {
    const github = fakeGitHub();
    const body = withId(freshId(), privatePart);
    upstash.refuse = (commands) => JSON.stringify(commands).includes('KEEPTTL');
    expect((await send(body)).status).toBe(503);
    upstash.refuse = () => false;
    vi.setSystemTime(Date.now() + 60_000);
    const retry = await send(body);
    expect([retry.status, await retry.json()]).toEqual([200, { number: 100 }]);
    expect(issuePosts(github)).toHaveLength(1);
  });

  it('keep the link that the issue has when a reply was lost', async () => {
    const github = fakeGitHub();
    github.onIssue(() => 'lose');
    const body = withId(freshId(), privatePart);
    await send(body);
    vi.setSystemTime(Date.now() + 60_000);
    expect((await send(body)).status).toBe(200);
    expect((await call(linkIn(github.issues[0]?.body).pathname)).status).toBe(200);
  });

  it('go when GitHub refuses the report', async () => {
    const github = fakeGitHub();
    github.onIssue(() => new Response(null, { status: 403 }));
    await send(withId(freshId(), privatePart));
    expect((await call(linkIn(issuePosts(github)[0]?.body.body).pathname)).status).toBe(404);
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
    upstash.refuse = (commands) => JSON.stringify(commands).includes('PRIVATE-LOG');
    await send(withId(freshId(), { log: 'PRIVATE-LOG' }));
    await send(withId(freshId(), { description: 'ghp_0123456789abcdefghijklmnopqrstuvwxyz' }));

    const logged = JSON.stringify(logs.flatMap((spy) => spy.mock.calls));
    expect(logged).not.toMatch(/PRIVATE|alice|ghp_|ghs_|BEGIN/);
    expect(logged).not.toContain(id);
    expect(logged).toContain('github_issue_failed');
  });
});
