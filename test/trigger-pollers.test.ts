import { describe, it } from 'vitest';
import { GrantEnded } from '../src/google/oauth.js';
import { GoogleRequestFailed, GoogleSignInFailed } from '../src/google/apps.js';
import type { Google } from '../src/google/tools.js';
import { withHeader } from '../src/mcp/fetch.js';
import type { Source } from '../src/triggers/event.js';
import { GitHubApi } from '../src/triggers/github.js';
import { Pollers } from '../src/triggers/pollers.js';
import { Triggers, type LoggedEvent } from '../src/triggers/triggers.js';
import { makeClockRig } from './clock-rig.js';
import { GITHUB_TOKEN, MockGitHub } from './mock-github.js';

const at = (minutes: number) => new Date(Date.UTC(2030, 0, 1, 10) + minutes * 60_000);
const time = (minutes: number) => at(minutes).toISOString();
const NO_GOOGLE = { watchedRequestsFor: (): { google: Google; current: () => boolean } => { throw new Error('this account is not connected to Gmail; add it in Settings > Connectors'); } };

async function makeRig(source: Source, { google = NO_GOOGLE, token = GITHUB_TOKEN, current = (): boolean => true, cooldownSeconds = 0, ready = async (): Promise<void> => {} } = {}) {
  const rig = makeClockRig();
  const { db, routines, secrets } = rig;
  const github = await MockGitHub.start();
  const triggers = new Triggers({ db, routines, secrets });
  const logger = { info: () => {}, error: () => {} };
  let clock = at(0);
  const wait = (minutes: number) => void (clock = new Date(clock.getTime() + minutes * 60_000));
  const open = () => {
    const api = new GitHubApi({ url: github.url, current, send: (url, init) => fetch(url, withHeader(init, 'Authorization', 'Bearer ' + token)) });
    return new Pollers({ db, routines, triggers, google, github: () => api, secrets, logger, ready, clock: () => clock });
  };
  const pollers = open();
  const { id } = routines.create({ title: 'Watch', prompt: 'say it', schedule: { kind: 'event', source, filter: [], cooldownSeconds, maxRunsPerHour: 60 } }, at(0));
  const poll = async (minutes: number, by = pollers) => {
    clock = at(minutes);
    by.tick();
    await by.settled();
  };
  const events = () => triggers.events(id, 1_000).reverse();
  return { ...rig, github, pollers, open, id, poll, wait, events };
}

const typesOf = (events: LoggedEvent[]) => events.map(({ type }) => type);
const pull = (number: number, change: Record<string, unknown> = {}) => ({ number, title: `Pull ${number}`, html_url: `https://github.com/ana/site/pull/${number}`, user: { login: 'bo' }, body: 'text', created_at: time(1), updated_at: time(1), closed_at: null, merged_at: null, head: { ref: 'fix' }, ...change });
const issue = (number: number, change: Record<string, unknown> = {}) => ({ number, title: `Issue ${number}`, html_url: `https://github.com/ana/site/issues/${number}`, user: { login: 'bo' }, body: null, created_at: time(1), updated_at: time(1), ...change });
const watch = (...topics: Extract<Source, { kind: 'github' }>['topics']): Source => ({ kind: 'github', repository: 'ana/site', topics });

describe('the GitHub poller', () => {
  it('does not publish events or move the cursor after a GitHub account switch', async ({ expect }) => {
    let connected = true;
    const { github, poll, events, db } = await makeRig(watch('issue'), { current: () => connected });
    github.set('/issues', [issue(1)]);
    connected = false;
    await poll(2);
    expect(events()).toEqual([]);
    expect(db.prepare('SELECT cursor FROM trigger_polls').pluck().all()).toEqual([JSON.stringify({ floor: time(0), readAt: time(0) })]);
    connected = true;
    await poll(3);
    expect(typesOf(events())).toEqual(['issue.opened']);
  });

  it('leaves the cursor and events untouched until Vault redaction is ready', async ({ expect }) => {
    let locked = true;
    const ready = async () => {
      if (locked) throw new Error('locked');
    };
    const { github, poll, events, db } = await makeRig(watch('pull_request'), { ready });
    github.set('/pulls', [pull(2)]);
    await poll(2);
    expect(events()).toEqual([]);
    expect(db.prepare('SELECT cursor FROM trigger_polls').pluck().all()).toEqual([JSON.stringify({ floor: time(0), readAt: time(0) })]);
    locked = false;
    await poll(5);
    expect(typesOf(events())).toEqual(['pull_request.opened']);
  });

  it('starts from now, and reports a pull request once when it opens and once when it is merged', async ({ expect }) => {
    const { github, poll, events } = await makeRig(watch('pull_request'));
    github.set('/pulls', [pull(1, { created_at: time(-60), updated_at: time(-60) })]);
    await poll(0);
    expect(events()).toEqual([]);

    github.set('/pulls', [pull(2), pull(1, { created_at: time(-60), updated_at: time(-60) })]);
    await poll(2);
    await poll(3);
    expect(events()).toMatchObject([{ type: 'pull_request.opened', outcome: 'matched', payload: { repository: 'ana/site', sender: 'bo', branch: 'fix', status: 'open', number: 2 } }]);

    github.set('/pulls', [pull(2, { updated_at: time(4), closed_at: time(4), merged_at: time(4) }), pull(3, { updated_at: time(4), closed_at: time(4) })]);
    await poll(5);
    expect(typesOf(events()).sort()).toEqual(['pull_request.closed', 'pull_request.merged', 'pull_request.opened', 'pull_request.opened']);
  });

  it('takes what GitHub dates to the second in which the trigger was resumed', async ({ expect }) => {
    const { github, poll, events, routines, id } = await makeRig(watch('issue'));
    const second = (value: number) => new Date(at(10).getTime() + value * 1_000).toISOString().replace('.000Z', 'Z');
    routines.update(id, { paused: true }, at(5));
    routines.update(id, { paused: false }, new Date(at(10).getTime() + 100));
    github.set('/issues', [issue(2, { created_at: second(0), updated_at: second(0) }), issue(1, { created_at: second(-1), updated_at: second(-1) })]);
    await poll(11);
    await poll(12);
    expect(events()).toMatchObject([{ type: 'issue.opened', payload: { number: 2 } }]);
  });

  it('reports each failed attempt of a CI run', async ({ expect }) => {
    const { github, poll, events } = await makeRig(watch('ci_failure'));
    await poll(0);
    const run = { id: 9, run_attempt: 1, run_number: 41, name: 'CI', html_url: 'https://github.com/ana/site/actions/runs/9', head_branch: 'main', conclusion: 'failure', actor: { login: 'bo' }, created_at: time(1), updated_at: time(1) };
    github.set('/actions/runs', [run]);
    await poll(2);
    await poll(3);
    github.set('/actions/runs', [{ ...run, run_attempt: 2, updated_at: time(4) }]);
    await poll(5);
    expect(events()).toMatchObject([{ type: 'ci_failure', payload: { branch: 'main', status: 'failure', number: 41 } }, { type: 'ci_failure' }]);
    expect(github.requests[0]?.path).toContain('status=failure');
  });

  it('reports new issues, and mentions by others but not by the user', async ({ expect }) => {
    const { github, poll, events } = await makeRig(watch('issue', 'mention'));
    await poll(0);
    const comment = (id: number, login: string, body: string) => ({ id, html_url: `https://github.com/ana/site/issues/1#issuecomment-${id}`, user: { login }, body, created_at: time(1), updated_at: time(1) });
    github.set('/issues', [issue(1, { body: 'cc @ana' }), issue(2, { pull_request: {} }), issue(3)]);
    github.set('/issues/comments', [comment(1, 'bo', 'hi @Ana!'), comment(2, 'ana', 'I am @ana'), comment(3, 'bo', '@ana-other and me@ana.example')]);
    await poll(2);
    const found = events().map(({ type, payload }) => `${type} ${(payload as { url: string }).url.split('/issues/')[1]}`);
    expect(found).toEqual(['issue.opened 1', 'issue.opened 3', 'mention 1', 'mention 1#issuecomment-1']);
  });

  it('reads on until it reaches what it knows, and costs nothing when nothing changed', async ({ expect }) => {
    const { github, poll, events, pollers, id } = await makeRig(watch('pull_request'));
    await poll(0);
    github.set('/pulls', Array.from({ length: 70 }, (_, index) => pull(100 - index)));
    await poll(2);
    expect(events()).toHaveLength(70);
    await poll(20);
    github.requests.length = 0;
    await poll(21);
    expect(pollers.state(id)).toEqual({ checkedAt: time(21), problem: null });
    expect(github.requests).toEqual([{ path: '/repos/ana/site/pulls?state=all&sort=updated&direction=desc&per_page=50', status: 304 }]);
  });

  it('goes on after a restart, and skips what happened while it was paused', async ({ expect }) => {
    const { github, poll, open, events, routines, id } = await makeRig(watch('pull_request'));
    await poll(0);
    github.set('/pulls', [pull(2, { created_at: time(30), updated_at: time(30) })]);
    await poll(60, open());
    expect(typesOf(events())).toEqual(['pull_request.opened']);

    routines.update(id, { paused: true }, at(60));
    await poll(61);
    github.requests.length = 0;
    github.set('/pulls', [pull(3, { created_at: time(70), updated_at: time(70) })]);
    await poll(80);
    expect(github.requests).toEqual([]);
    routines.update(id, { paused: false }, at(80));
    await poll(90);
    await poll(92);
    expect(events()).toHaveLength(1);
  });

  it('skips what happened during a pause that no tick saw', async ({ expect }) => {
    const { github, poll, events, routines, id } = await makeRig(watch('pull_request'));
    await poll(0);
    routines.update(id, { paused: true }, at(10));
    github.set('/pulls', [pull(3, { created_at: time(30), updated_at: time(30) })]);
    routines.update(id, { paused: false }, at(40));
    await poll(60);
    await poll(62);
    expect(events()).toEqual([]);
  });

  it('forgets a read that a pause overtook', async ({ expect }) => {
    const { github, poll, pollers, events, routines, id } = await makeRig(watch('pull_request'));
    await poll(0);
    github.set('/pulls', [pull(3)]);
    const reading = poll(2);
    routines.update(id, { paused: true }, at(2));
    routines.update(id, { paused: false }, at(2));
    await reading;
    expect(events()).toEqual([]);
    expect(pollers.state(id).checkedAt).toBe(time(0));
    await poll(3);
    await poll(5);
    expect(events()).toEqual([]);
  });

  it('counts a cooldown from when the run starts, also after a slow read', async ({ expect }) => {
    const { github, poll, pollers, wait, events } = await makeRig(watch('pull_request'), { cooldownSeconds: 45 });
    await poll(0);
    github.set('/pulls', [pull(1)]);
    const reading = poll(10);
    wait(2);
    await reading;
    expect(events()).toMatchObject([{ outcome: 'matched', receivedAt: time(12) }]);
    pollers.tick();
    await pollers.settled();
    github.set('/pulls', [pull(2, { created_at: time(12), updated_at: time(12) }), pull(1)]);
    const before = github.requests.length;
    const delivered = events();
    expect(at(12.5).getTime() - at(12).getTime()).toBe(30_000);
    await poll(12.5);
    expect(github.requests).toHaveLength(before);
    expect(events()).toEqual(delivered);
    await poll(13);
    expect(github.requests.length).toBeGreaterThan(before);
    expect(events().map(({ receivedAt, outcome }) => [receivedAt, outcome])).toEqual([[time(12), 'matched'], [time(13), 'matched']]);
  });

  it('reads every failed run after a long outage', async ({ expect }) => {
    const { github, poll, events } = await makeRig(watch('ci_failure'));
    await poll(0);
    const run = (id: number) => ({ id, run_number: id, html_url: `https://github.com/ana/site/actions/runs/${id}`, head_branch: 'main', conclusion: 'failure', created_at: time(1), updated_at: time(1) });
    github.set('/actions/runs', Array.from({ length: 120 }, (_, index) => run(index)));
    await poll(60);
    expect(events()).toHaveLength(120);
  });

  it('finds a new failure of an old run behind many older failures, and stops where no run can still fail', async ({ expect }) => {
    const { github, poll, events } = await makeRig(watch('ci_failure'));
    const DAY = 24 * 60;
    const run = (id: number, createdAt: number, failedAt = createdAt) => ({ id, run_number: id, html_url: `https://github.com/ana/site/actions/runs/${id}`, head_branch: 'main', conclusion: 'failure', created_at: time(createdAt), updated_at: time(failedAt) });
    const old = Array.from({ length: 100 }, (_, index) => run(500 - index, -60 - index));
    const before = (days: number, first: number, count: number) => Array.from({ length: count }, (_, index) => run(first - index, -days * DAY - index));
    github.set('/actions/runs', [...old, run(300, -30 * DAY - 60, 1), ...before(40, 299, 49), run(250, -64 * DAY, 1), ...before(66, 249, 200)]);
    await poll(2);
    expect(events()).toMatchObject([{ type: 'ci_failure', payload: { number: 300 } }, { type: 'ci_failure', payload: { number: 250 } }]);
    expect(github.requests).toHaveLength(4);
  });

  it('keeps its place when only the topics change', async ({ expect }) => {
    const { github, poll, events, routines, id } = await makeRig(watch('pull_request'));
    await poll(0);
    github.isDown = true;
    await poll(30);
    routines.update(id, { schedule: { kind: 'event', source: watch('pull_request', 'issue'), filter: [], cooldownSeconds: 0, maxRunsPerHour: 60 } }, at(31));
    github.isDown = false;
    github.set('/pulls', [pull(2)]);
    await poll(60);
    expect(typesOf(events())).toEqual(['pull_request.opened']);
  });

  it('names the service that it cannot reach', async ({ expect }) => {
    const { github, poll, pollers, id } = await makeRig(watch('pull_request'));
    github.isDown = true;
    await poll(0);
    expect(pollers.state(id)).toEqual({ checkedAt: null, problem: expect.stringMatching(/^Skydocked cannot reach GitHub \([A-Z_]+\)$/) });
  });

  it('keeps one outage across restart and flapping, clears after two reads and ignores a pause', async ({ expect }) => {
    const { github, routines, poll, open, id } = await makeRig(watch('issue'));
    const incident = () => routines.get(id)?.health?.incident;
    await poll(0);
    github.isDown = true;
    await poll(1);
    expect(incident()).toBeUndefined();
    const again = open();
    expect(again.state(id).checkedAt).toBe(time(0));
    await poll(2, again);
    expect(routines.list()[0]?.health).toMatchObject({ incident: 'failing', checkedAt: time(0) });
    github.isDown = false;
    await poll(3, again);
    expect(incident()).toBe('recovering');
    github.isDown = true;
    await poll(4, again);
    expect(incident()).toBe('failing');
    github.isDown = false;
    await poll(5, again);
    await poll(6, again);
    expect(incident()).toBeUndefined();
    github.isDown = true;
    await poll(7, again);
    await poll(8, again);
    routines.update(id, { paused: true }, at(9));
    expect(incident()).toBeUndefined();
    expect(again.state(id).problem).toBeNull();
  });

  it('offers immediate repair for an ended grant without storing the account in health', async ({ expect }) => {
    const google = { watchedRequestsFor: () => { throw new GoogleSignInFailed(new GrantEnded('invalid_grant'), 'private@example.test'); } };
    const { routines, poll, id } = await makeRig({ kind: 'gmail', account: 'a' }, { google });
    await poll(1);
    const health = routines.get(id)?.health;
    expect(health?.incident).toBe('reconnect');
    expect(JSON.stringify(health)).not.toContain('private@');
  });

  it('shows why it cannot read, waits longer each time, and recovers', async ({ expect }) => {
    const { github, poll, pollers, id, events } = await makeRig(watch('pull_request'));
    await poll(0);
    github.refusal = { status: 403, message: 'API rate limit exceeded' };
    await poll(1);
    expect(pollers.state(id)).toEqual({ checkedAt: time(0), problem: 'GitHub answered 403: API rate limit exceeded' });
    await poll(2);
    github.requests.length = 0;
    await poll(3);
    expect(github.requests).toEqual([]);
    github.refusal = null;
    github.set('/pulls', [pull(2)]);
    await poll(4);
    expect(pollers.state(id)).toEqual({ checkedAt: time(4), problem: null });
    expect(events()).toHaveLength(1);
  });
});

function makeMailbox() {
  const answers: Record<string, unknown> = { '/users/me/profile': { historyId: '100' }, '/users/me/history': { historyId: '100' }, '/users/me/messages': {} };
  const asked: { path: string; query: Record<string, unknown> }[] = [];
  const google: Google = async ({ path, query = {} }) => {
    asked.push({ path, query });
    const answer = answers[query.pageToken === undefined ? path : `${path} ${String(query.pageToken)}`];
    if (answer === undefined) throw new GoogleRequestFailed(404, 'Requested entity was not found.');
    return answer;
  };
  const receive = (id: string, from: string, arrivedAt = at(1)) => {
    answers[`/users/me/messages/${id}`] = { id, internalDate: String(arrivedAt.getTime()), threadId: `t-${id}`, snippet: 'Please pay', labelIds: ['INBOX'], payload: { headers: [{ name: 'From', value: from }, { name: 'Subject', value: 'Invoice' }] } };
  };
  return { answers, asked, receive, google: { watchedRequestsFor: () => ({ google, current: () => true }) } };
}
const added = (id: string) => ({ id: `1${id}`, messagesAdded: [{ message: { id } }] });
const GMAIL: Source = { kind: 'gmail', account: '1001' };

describe('the Gmail poller', () => {
  it('reads only the mail that arrived since the last time, once', async ({ expect }) => {
    const mailbox = makeMailbox();
    const { poll, events } = await makeRig(GMAIL, mailbox);
    await poll(0);
    expect(events()).toEqual([]);

    mailbox.receive('01', 'Ana B. <Ana@Example.com>');
    mailbox.answers['/users/me/history'] = { historyId: '105', history: [added('01'), added('01'), added('gone')] };
    await poll(1);
    await poll(2);
    expect(events()).toMatchObject([{ type: 'message', outcome: 'matched', payload: { sender: 'ana@example.com', from: 'Ana B. <Ana@Example.com>', subject: 'Invoice', snippet: 'Please pay' } }]);
    const read = mailbox.asked.filter(({ path }) => path.endsWith('/history')).map(({ query }) => query.startHistoryId);
    expect(read).toEqual(['100', '105']);
    expect(mailbox.asked.find(({ path }) => path.endsWith('/01'))?.query.format).toBe('metadata');
  });

  it('takes the mail that came between saving the trigger and its first read', async ({ expect }) => {
    const mailbox = makeMailbox();
    const { poll, events } = await makeRig(GMAIL, mailbox);
    mailbox.receive('01', 'ana@example.com');
    mailbox.answers['/users/me/messages'] = { messages: [{ id: '01' }] };
    await poll(5);
    expect(events()).toHaveLength(1);
    expect(mailbox.asked.find(({ path }) => path === '/users/me/messages')?.query.q).toBe(`in:inbox after:${at(0).getTime() / 1000 - 1}`);
  });

  it('skips the mail from the same second before a resume, and takes the mail after it', async ({ expect }) => {
    const mailbox = makeMailbox();
    const { poll, events, routines, id } = await makeRig(GMAIL, mailbox);
    const ms = (value: number) => new Date(at(10).getTime() + value);
    routines.update(id, { paused: true }, at(5));
    routines.update(id, { paused: false }, ms(900));
    mailbox.receive('early', 'early@example.com', ms(100));
    mailbox.receive('late', 'late@example.com', ms(950));
    mailbox.receive('whole', 'whole@example.com', ms(0));
    mailbox.answers['/users/me/messages'] = { messages: [{ id: 'late' }, { id: 'early' }, { id: 'whole' }] };
    await poll(11);
    delete mailbox.answers['/users/me/history'];
    await poll(20);
    expect(events().map(({ payload }) => (payload as { sender: string }).sender)).toEqual(['whole@example.com', 'late@example.com']);
  });

  it.for([['no time', undefined], ['a time that is no number', 'soon'], ['an empty time', ''], ['a part of a millisecond', at(1).getTime() + 0.5], ['a time past any date', '9'.repeat(400)]] as const)('waits, and says so, when Google gives a message %s', async ([, internalDate], { expect }) => {
    const mailbox = makeMailbox();
    const { poll, pollers, id, events } = await makeRig(GMAIL, mailbox);
    mailbox.receive('01', 'ana@example.com');
    const whole = mailbox.answers['/users/me/messages/01'] as object;
    mailbox.answers['/users/me/messages/01'] = { ...whole, internalDate };
    mailbox.answers['/users/me/messages'] = { messages: [{ id: '01' }] };
    await poll(2);
    expect(events()).toEqual([]);
    expect(pollers.state(id)).toEqual({ checkedAt: null, problem: 'Google answered in a form that Skydocked does not know' });
    mailbox.answers['/users/me/messages/01'] = whole;
    await poll(4);
    expect(events()).toHaveLength(1);
  });

  it('skips a mail that is dated before 1970, and reads the mail after it', async ({ expect }) => {
    const mailbox = makeMailbox();
    const { poll, events } = await makeRig(GMAIL, mailbox);
    mailbox.receive('01', 'old@example.com', new Date(-86_400_000));
    mailbox.receive('02', 'ana@example.com');
    mailbox.answers['/users/me/messages'] = { messages: [{ id: '02' }, { id: '01' }] };
    await poll(2);
    expect(events()).toMatchObject([{ payload: { sender: 'ana@example.com' } }]);
  });

  it('takes a time that Google gives as a number', async ({ expect }) => {
    const mailbox = makeMailbox();
    const { poll, events } = await makeRig(GMAIL, mailbox);
    mailbox.receive('01', 'ana@example.com');
    mailbox.answers['/users/me/messages/01'] = { ...(mailbox.answers['/users/me/messages/01'] as object), internalDate: at(1).getTime() };
    mailbox.answers['/users/me/messages'] = { messages: [{ id: '01' }] };
    await poll(2);
    expect(events()).toHaveLength(1);
  });

  it('looks back to the last whole read when Google drops the history between two parts', async ({ expect }) => {
    const mailbox = makeMailbox();
    const { poll } = await makeRig(GMAIL, mailbox);
    await poll(0);
    mailbox.answers['/users/me/history'] = { historyId: '900', nextPageToken: 'more', history: [added('01')] };
    await poll(10);
    delete mailbox.answers['/users/me/history'];
    await poll(20);
    expect(mailbox.asked.findLast(({ path }) => path === '/users/me/messages')?.query.q).toBe(`in:inbox after:${at(0).getTime() / 1000 - 1}`);
  });

  it('reads past a page of history that has nothing in it', async ({ expect }) => {
    const mailbox = makeMailbox();
    const { poll, events } = await makeRig(GMAIL, mailbox);
    await poll(0);
    mailbox.receive('01', 'ana@example.com');
    mailbox.answers['/users/me/history'] = { historyId: '900', nextPageToken: 'more' };
    mailbox.answers['/users/me/history more'] = { historyId: '900', history: [added('01')] };
    await poll(1);
    expect(events()).toHaveLength(1);
  });

  it('takes a long history in parts', async ({ expect }) => {
    const mailbox = makeMailbox();
    const { poll } = await makeRig(GMAIL, mailbox);
    await poll(0);
    mailbox.answers['/users/me/history'] = { historyId: '900', nextPageToken: 'more', history: [added('01'), added('02')] };
    await poll(1);
    await poll(2);
    expect(mailbox.asked.flatMap(({ query }) => query.startHistoryId ?? [])).toEqual(['100', '102']);
  });

  it('finds the mail by its time when Google no longer has the history', async ({ expect }) => {
    const mailbox = makeMailbox();
    const { poll, events } = await makeRig(GMAIL, mailbox);
    await poll(0);
    delete mailbox.answers['/users/me/history'];
    mailbox.receive('01', 'bo@example.com');
    mailbox.answers['/users/me/profile'] = { historyId: '9000' };
    mailbox.receive('02', 'cy@example.com');
    mailbox.answers['/users/me/messages'] = { messages: [{ id: '02' }], nextPageToken: 'older' };
    mailbox.answers['/users/me/messages older'] = { messages: [{ id: '01' }] };
    await poll(20);
    expect(events()).toMatchObject([{ payload: { sender: 'bo@example.com' } }, { payload: { sender: 'cy@example.com' } }]);
    expect(mailbox.asked.findLast(({ path }) => path === '/users/me/messages')?.query.q).toBe(`in:inbox after:${at(0).getTime() / 1000 - 1}`);
  });

  it('says what to do when the account is not connected', async ({ expect }) => {
    const { poll, pollers, id } = await makeRig(GMAIL);
    await poll(0);
    expect(pollers.state(id)).toEqual({ checkedAt: null, problem: 'this account is not connected to Gmail; add it in Settings > Connectors' });
  });
});

it('retries an interrupted first Gmail read from activation after a rename, even across restart', async ({ expect }) => {
  const mailbox = makeMailbox();
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const { google } = mailbox.google.watchedRequestsFor();
  const slow: Google = async request => {
    if (request.path === '/users/me/profile') await blocked;
    return google(request);
  };
  const { poll, events, routines, id, open } = await makeRig(GMAIL, { google: { watchedRequestsFor: () => ({ google: slow, current: () => true }) } });
  const reading = poll(0);
  await Promise.resolve();
  mailbox.receive('before', 'early@example.com', at(-1));
  mailbox.receive('after', 'new@example.com', at(1));
  mailbox.answers['/users/me/messages'] = { messages: [{ id: 'after' }, { id: 'before' }] };
  routines.update(id, { title: 'Renamed' }, at(5));
  release();
  await reading;
  expect(events()).toEqual([]);
  const restarted = open();
  await poll(6, restarted);
  await poll(7, restarted);
  expect(events()).toMatchObject([{ outcome: 'matched', payload: { id: 'after' } }]);
  expect(routines.runs(id)).toHaveLength(1);
});

it('keeps GitHub activation separate from edits after creation, resume and a repository change', async ({ expect }) => {
  const { github, poll, events, routines, id } = await makeRig(watch('issue'));
  for (const start of [0, 10, 20]) {
    if (start === 10) {
      routines.update(id, { paused: true }, at(8));
      routines.update(id, { paused: false }, at(start));
    }
    if (start === 20) routines.update(id, { schedule: {
      kind: 'event', source: { kind: 'github', repository: 'ana/other', topics: ['issue'] }, filter: [], cooldownSeconds: 0, maxRunsPerHour: 60,
    } }, at(start));
    const repository = start === 20 ? 'ana/other' : 'ana/site';
    github.answers['/repos/' + repository + '/issues'] = [
      issue(start + 1, { created_at: time(start + 1), updated_at: time(start + 1) }),
      issue(start - 1, { created_at: time(start - 1), updated_at: time(start - 1) }),
    ];
    const reading = poll(start + 2);
    routines.update(id, { title: 'Renamed ' + start }, at(start + 3));
    await reading;
    await poll(start + 4);
    await poll(start + 5);
  }
  expect(events().map(event => (event.payload as { number: number }).number)).toEqual([1, 11, 21]);
  expect(routines.runs(id)).toHaveLength(3);
});
