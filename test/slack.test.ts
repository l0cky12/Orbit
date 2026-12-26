import { once } from 'node:events';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request, type IncomingMessage } from 'node:http';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, it, onTestFinished, vi } from 'vitest';
import { signatureOf } from '../src/connectors/slack/signature.js';
import { EncryptedFileKeychain, type Keychain } from '../src/keychain.js';
import type { ApiClient } from '../src/client.js';
import type { PulledSkills } from '../src/skills/pulled-skills.js';
import { call, expectPrivateFile, makeHome, Session, until } from './helpers.js';
import { ACME, ACME_BOT, APP_TOKEN, BETA, BETA_BOT, MockSlack, OTHER_APP_TOKEN, SECOND_APP_TOKEN, SIGNING_SECRET } from './mock-slack.js';
import { addRoutine, addTrigger, boot, connect, connected, finished, message, overview, runsOf, SOCKET, start, withTrigger, type Overview } from './slack-helpers.js';

const EVENTS = { mode: 'events', botToken: ACME_BOT, signingSecret: SIGNING_SECRET };
const setDelivery = (api: ApiClient, channels: string[]) => api.call<Overview>('PUT', `/v1/slack/workspaces/${ACME.team_id}/delivery`, { channels });
const channelsOf = ({ workspaces }: Overview) => workspaces[0]?.deliverTo.map(({ name }) => name);

describe('connecting Slack', () => {
  it('keeps tokens only in the keychain, and out of files, answers and logs', async ({ expect }) => {
    const logged = vi.spyOn(process.stderr, 'write');
    const { api, home, slack, daemon } = await start();
    const answer = await connect(api);
    await connected(api);
    slack.refusals.set('apps.connections.open', `invalid_auth`);
    await expect(connect(api, { ...SOCKET, botToken: 'xoxb-wrong-token-000000' })).rejects.toThrow(/bot token did not work/);
    await expect(connect(api, { ...SOCKET, botToken: 'not a token' })).rejects.toThrow(/starts with xoxb-/);
    const session = await Session.create(api);
    await session.send(`my token is ${ACME_BOT}`);
    await daemon.stop();
    const files = readdirSync(home.path, { withFileTypes: true }).filter((entry) => entry.isFile()).map(({ name }) => readFileSync(join(home.path, name), 'latin1'));
    const seen = [JSON.stringify(answer), ...files, ...logged.mock.calls.map(([line]) => String(line))].join('\n');
    logged.mockRestore();
    expect(seen).toContain(ACME.team_id);
    for (const token of [ACME_BOT, APP_TOKEN, 'xoxb-wrong-token-000000']) expect(seen).not.toContain(token);
    for (const file of ['slack-workspaces.json', 'slack.sqlite']) expectPrivateFile(join(home.path, file));
  });

  it('connects several workspaces, shares the link of one app, and removes them one by one', async ({ expect }) => {
    const { api, slack } = await start();
    await connect(api);
    await connected(api);
    await connect(api, { ...SOCKET, botToken: BETA_BOT });
    await connected(api, BETA.team_id);
    expect((await overview(api)).workspaces.map(({ host }) => host)).toEqual(['acme.slack.com', 'beta.slack.com']);
    expect(slack.sockets).toHaveLength(1);
    await api.call('DELETE', `/v1/slack/workspaces/${ACME.team_id}`);
    expect((await overview(api)).workspaces.map(({ host }) => host)).toEqual(['beta.slack.com']);
    expect(slack.sockets[0]?.readyState).toBe(1);
    await api.call('DELETE', `/v1/slack/workspaces/${BETA.team_id}`);
    await until('the link to close', () => slack.sockets[0]?.readyState === 3);
    await expect(api.call('DELETE', `/v1/slack/workspaces/${BETA.team_id}`)).rejects.toThrow(/no such Slack workspace/);
  });

  it('connects again after a restart, and waits for a keychain that is locked', async ({ expect }) => {
    const { api, daemon, home, slack } = await start();
    await connect(api);
    await daemon.stop();
    const again = await boot(home, slack);
    await connected(again.api);
    await again.daemon.stop();
    const locked = await boot(home, slack, { ...new EncryptedFileKeychain(home.path), get: async () => Promise.reject(new Error('the keyring is locked')) } as unknown as Keychain);
    const problem = await until('the problem', async () => (await overview(locked.api)).workspaces.find(({ state }) => state === 'problem'));
    expect(problem.problem).toContain('the keyring is locked');
  });

  it('does not bring back a workspace that the user removes while its delivery channels are looked up', async ({ expect }) => {
    const { api, slack } = await start();
    await connect(api);
    const letGo = slack.hold('conversations.list');
    const saved = api.call('PUT', `/v1/slack/workspaces/${ACME.team_id}/delivery`, { channels: ['#daily'] }).then(() => 'saved', String);
    await until('the lookup', () => slack.requests.some(({ method }) => method === 'conversations.list'));
    await api.call('DELETE', `/v1/slack/workspaces/${ACME.team_id}`);
    letGo();
    expect(await saved).toMatch(/no such Slack workspace/);
    expect((await overview(api)).workspaces).toEqual([]);
  });

  it('keeps the newest delivery list when an older change is slower', async ({ expect }) => {
    const { api, slack } = await start();
    await connect(api);
    const letGo = slack.hold('conversations.list');
    const older = setDelivery(api, ['#daily']).then(() => 'saved', String);
    await until('the lookup', () => slack.requests.some(({ method }) => method === 'conversations.list'));
    expect(channelsOf(await setDelivery(api, []))).toEqual([]);
    letGo();
    expect(await older).toMatch(/newer change/);
    expect(channelsOf(await overview(api))).toEqual([]);
  });

  describe('while the keychain is slow to take new tokens', () => {
    async function replaceSlowly() {
      const slack = await MockSlack.start();
      const home = makeHome();
      const vault = new EncryptedFileKeychain(home.path);
      const store = vault.set.bind(vault);
      let isAsked = false;
      let letGo = () => {};
      const taken = new Promise<void>((resolve) => (letGo = resolve));
      vault.set = async (name, value) => {
        if (value === SECOND_APP_TOKEN) {
          isAsked = true;
          await taken;
        }
        await store(name, value);
      };
      const { api, daemon } = await boot(home, slack, vault);
      await connect(api);
      await setDelivery(api, ['#daily']);
      const replaced = connect(api, { ...SOCKET, appToken: SECOND_APP_TOKEN });
      await until('the keychain to be asked', () => isAsked);
      return { api, daemon, home, slack, vault, replaced, letGo };
    }

    it('keeps a channel off the delivery list that the user takes off, also after a restart', async ({ expect }) => {
      const { api, daemon, home, slack, vault, replaced, letGo } = await replaceSlowly();
      expect(channelsOf(await setDelivery(api, []))).toEqual([]);
      letGo();
      expect(channelsOf(await replaced)).toEqual([]);
      await daemon.stop();
      expect(channelsOf(await overview((await boot(home, slack, vault)).api))).toEqual([]);
    });

    it('removes the workspace once the tokens are saved, and leaves none in the keychain', async ({ expect }) => {
      const { api, vault, replaced, letGo } = await replaceSlowly();
      const removed = api.call('DELETE', `/v1/slack/workspaces/${ACME.team_id}`);
      letGo();
      await Promise.all([replaced, removed]);
      expect((await overview(api)).workspaces).toEqual([]);
      expect(await vault.list()).toEqual([]);
    });

    it('keeps the two tokens of one change together', async ({ expect }) => {
      const { api, slack, vault, replaced, letGo } = await replaceSlowly();
      const checks = slack.requests.length;
      const newest = connect(api, EVENTS);
      await until('the check of the newest token', () => slack.requests.slice(checks).some(({ method }) => method === 'auth.test'));
      letGo();
      await Promise.all([replaced, newest]);
      expect((await overview(api)).workspaces).toMatchObject([{ mode: 'events' }]);
      expect(await vault.get(`slack-event-secret:${ACME.team_id}`)).toBe(SIGNING_SECRET);
    });
  });

  it('does not bring back a workspace that the user removes while its new tokens are checked', async ({ expect }) => {
    const { api, slack } = await start();
    await connect(api);
    const checks = slack.requests.length;
    const letGo = slack.hold('auth.test');
    const replaced = connect(api).then(() => 'saved', String);
    await until('the check', () => slack.requests.length > checks);
    await api.call('DELETE', `/v1/slack/workspaces/${ACME.team_id}`);
    letGo();
    expect(await replaced).toMatch(/no such Slack workspace/);
    expect((await overview(api)).workspaces).toEqual([]);
  });
});

describe('Socket Mode', () => {
  it('takes an event only from the app that the user connected to its workspace', async ({ expect }) => {
    const { api, slack } = await start();
    await connect(api);
    await connected(api);
    await connect(api, { ...SOCKET, botToken: BETA_BOT, appToken: OTHER_APP_TOKEN });
    await connected(api, BETA.team_id);
    const routine = await addRoutine(api, 'Sort this out');
    await addTrigger(api, routine.id, {}, BETA.team_id);
    await slack.emit(message('from the app of Acme'), BETA.team_id, slack.sockets[0]);
    await slack.emit(message('from the app of Beta'), BETA.team_id, slack.sockets[1]);
    await finished(api, routine.id, 1);
    expect(await runsOf(api, routine.id)).toHaveLength(1);
    expect((await overview(api)).triggers[0]?.recent).toHaveLength(1);
    await connect(api, { ...SOCKET, botToken: BETA_BOT, appToken: SECOND_APP_TOKEN });
    await connected(api, BETA.team_id);
    await slack.emit(message('from the same app, over the other token'), BETA.team_id, slack.sockets[0]);
    await finished(api, routine.id, 2);
  });

  it('opens no link for a workspace that the user removed in the meantime', async ({ expect }) => {
    const { api, slack } = await start();
    await connect(api);
    await connected(api);
    const asked = () => slack.requests.filter(({ method }) => method === 'apps.connections.open').length;
    const before = asked();
    const letGo = slack.hold('apps.connections.open');
    slack.sockets[0]?.terminate();
    await until('the next ticket', () => asked() > before);
    await api.call('DELETE', `/v1/slack/workspaces/${ACME.team_id}`);
    letGo();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(slack.sockets).toHaveLength(1);
  });

  it('opens a new link when Slack asks for one, and loses no event in between', async ({ expect }) => {
    const { api, slack, routine } = await withTrigger();
    slack.sockets[0]?.send(JSON.stringify({ type: 'disconnect', reason: 'refresh_requested' }));
    await until('a second link', () => slack.sockets.length === 2 && slack.sockets[0]?.readyState === 3);
    await slack.emit(message('after the refresh'));
    expect(await finished(api, routine.id, 1)).toHaveLength(1);
  });

  it('comes back when the link breaks or goes silent, and stops when Slack refuses the token', async ({ expect }) => {
    const { api, slack } = await start();
    await connect(api);
    await connected(api);
    slack.sockets[0]?.terminate();
    await until('a new link', () => slack.sockets.length >= 2);
    slack.isSilent = true;
    await until('a link after the silence', () => slack.sockets.length >= 3);
    slack.refusals.set('apps.connections.open', 'token_revoked');
    for (const socket of slack.sockets) socket.terminate();
    const { problem } = await until('the refusal', async () => (await overview(api)).workspaces.find(({ state }) => state === 'problem'));
    expect(problem).toBe('This token was revoked in Slack.');
  });
});

describe('the Events API', () => {
  const send = (url: string, body: unknown, { secret = SIGNING_SECRET, at = Math.floor(Date.now() / 1_000), path = '/slack/events' } = {}) => {
    const raw = Buffer.from(JSON.stringify(body));
    return fetch(`${url}${path}`, { method: 'POST', body: raw, headers: { 'x-slack-request-timestamp': String(at), 'x-slack-signature': signatureOf(secret, String(at), raw) } });
  };
  const callback = (event: unknown, team = ACME.team_id) => ({ type: 'event_callback', team_id: team, event });

  it('answers the check of the address, and starts a routine from a signed event', async ({ expect }) => {
    const { api, daemon, slack } = await start();
    await connect(api, EVENTS);
    expect((await overview(api)).workspaces).toMatchObject([{ state: 'waiting', eventsPath: '/slack/events' }]);
    expect(await (await send(daemon.url, { type: 'url_verification', challenge: 'c-1' })).json()).toEqual({ challenge: 'c-1' });
    expect((await send(daemon.url, { type: 'url_verification', challenge: 'c-2' }, { path: '/slack/events/' })).status).toBe(200);
    await connected(api);
    const routine = await addRoutine(api, 'Sort this out');
    await addTrigger(api, routine.id);
    const event = callback(message('hello'));
    const sentTwice = [await send(daemon.url, event), await send(daemon.url, event)];
    expect(sentTwice.map(({ status }) => status)).toEqual([200, 200]);
    expect(await finished(api, routine.id, 1)).toHaveLength(1);
    expect(slack.sockets).toHaveLength(0);
  });

  it('waits for the first event again after a change to the Events API or of the signing secret', async ({ expect }) => {
    const { api, daemon, slack } = await start();
    await connect(api);
    await connected(api);
    await slack.emit(message('over the socket'));
    const waiting = [{ state: 'waiting', lastEventAt: null }];
    expect((await connect(api, EVENTS)).workspaces).toMatchObject(waiting);
    await send(daemon.url, { type: 'url_verification', challenge: 'c-1' });
    await connected(api);
    expect((await connect(api, EVENTS)).workspaces).toMatchObject([{ state: 'connected' }]);
    expect((await connect(api, { ...EVENTS, signingSecret: 'mock0another0secret0123456789abc' })).workspaces).toMatchObject(waiting);
    expect((await send(daemon.url, { type: 'url_verification', challenge: 'c-2' })).status).toBe(401);
    expect((await overview(api)).workspaces).toMatchObject(waiting);
  });

  it('takes the events of every workspace at one address, which outlives each of them', async ({ expect }) => {
    const { api, daemon } = await start();
    await connect(api, EVENTS);
    await connect(api, { ...EVENTS, botToken: BETA_BOT });
    const routine = await addRoutine(api, 'Sort this out');
    await addTrigger(api, routine.id, {}, BETA.team_id);
    expect((await send(daemon.url, callback(message('hello'), BETA.team_id))).status).toBe(200);
    expect(await finished(api, routine.id, 1)).toHaveLength(1);
    await api.call('DELETE', `/v1/slack/workspaces/${ACME.team_id}`);
    expect((await send(daemon.url, callback(message('hello again'), BETA.team_id))).status).toBe(200);
    expect(await finished(api, routine.id, 2)).toHaveLength(2);
  });

  it('asks Slack to send an event again while the keychain is still opening', async ({ expect }) => {
    const { api, daemon, home, slack } = await start();
    await connect(api, EVENTS);
    await connect(api, { ...EVENTS, botToken: BETA_BOT });
    const routine = await addRoutine(api, 'Sort this out');
    await addTrigger(api, routine.id, {}, BETA.team_id);
    await daemon.stop();
    const vault = new EncryptedFileKeychain(home.path);
    let open = () => {};
    const opened = new Promise<void>((resolve) => (open = resolve));
    const slow = { get: async (name: string) => (name.endsWith(BETA.team_id) ? opened.then(() => vault.get(name)) : vault.get(name)) } as unknown as Keychain;
    const again = await boot(home, slack, slow);
    const event = callback(message('hello'), BETA.team_id);
    await until('the first workspace to load', async () => (await send(again.daemon.url, callback(message('hi')))).status === 200);
    expect((await send(again.daemon.url, event)).status).toBe(503);
    expect((await send(again.daemon.url, event, { secret: 'another-secret-0123456' })).status).toBe(503);
    open();
    await until('the event to be taken', async () => (await send(again.daemon.url, event)).status === 200);
    expect(await finished(again.api, routine.id, 1)).toHaveLength(1);
  });

  it('starts nothing for a workspace that another app signs for, and does not make Slack send it again', async ({ expect }) => {
    const { api, daemon } = await start();
    await connect(api, EVENTS);
    await connect(api, { ...EVENTS, botToken: BETA_BOT, signingSecret: 'another0secret0123456789abcdef01' });
    const routine = await addRoutine(api, 'Sort this out');
    await addTrigger(api, routine.id, {}, BETA.team_id);
    expect((await send(daemon.url, callback(message('hello'), BETA.team_id))).status).toBe(200);
    expect((await send(daemon.url, callback(message('hello'), 'T0NOBODY'))).status).toBe(200);
    expect((await overview(api)).workspaces.map(({ lastEventAt }) => lastEventAt)).toEqual([null, null]);
    expect((await overview(api)).triggers[0]?.recent).toEqual([]);
  });

  it('refuses a large body before it reads it', async ({ expect }) => {
    const { daemon } = await start();
    for (const headers of [{ 'content-length': 100_000_000 }, { 'transfer-encoding': 'chunked' }]) {
      const sent = request(`${daemon.url}/slack/events`, { method: 'POST', headers });
      sent.on('error', () => {});
      sent.write('{');
      const [answer] = (await once(sent, 'response')) as [IncomingMessage];
      expect([answer.statusCode, answer.headers.connection]).toEqual([413, 'close']);
      sent.destroy();
    }
  });

  it('refuses a request with a wrong signature, an old one, and one for a workspace that uses Socket Mode', async ({ expect }) => {
    const { api, daemon } = await start();
    await connect(api, EVENTS);
    const event = callback(message('hello'));
    expect((await send(daemon.url, event, { secret: 'another-secret-0123456' })).status).toBe(401);
    expect((await send(daemon.url, event, { at: Math.floor(Date.now() / 1_000) - 600 })).status).toBe(401);
    expect((await fetch(`${daemon.url}/slack/events`, { method: 'POST', body: '{}' })).status).toBe(401);
    expect((await fetch(`${daemon.url}/slack/events`)).status).toBe(401);
    await connect(api);
    expect((await send(daemon.url, event)).status).toBe(401);
    expect((await overview(api)).workspaces[0]?.lastEventAt).toBeNull();
  });
});

describe('posting to Slack', () => {
  const post = (channel: string, text: string) => call('mcp__orbit-slack__post_message', { workspace: 'acme.slack.com', channel, text });

  it('shows the draft and posts nothing until the user approves it', async ({ expect }) => {
    const { api, slack } = await start();
    await connect(api);
    const session = await Session.create(api);
    const view = await session.send(post('#general', 'Hello there'));
    expect(view).toMatchObject({ status: 'waiting_approval', approvals: [{ input: { channel: '#general', text: 'Hello there', workspace: 'acme.slack.com' } }] });
    expect(slack.posts).toEqual([]);
    await session.decideNext('deny');
    expect(slack.posts).toEqual([]);
    await session.send(post('#general', 'Hello there'));
    slack.rateLimited = 1;
    await session.decideNext('approve');
    expect(slack.posts.at(-1)).toMatchObject({ channel: 'C0GENERAL', text: 'Hello there' });
  });

  it('asks before each post, whatever the rule of the tool', async ({ expect }) => {
    const { api } = await start();
    await connect(api);
    const setRule = (tool: string) => api.call('PUT', `/v1/tools/${tool}/rule`, { rule: 'allow' });
    await expect(setRule('mcp__orbit-slack__post_message')).rejects.toThrow(/cannot be set to allow/);
    await setRule('mcp__orbit-slack__list_channels');
    const session = await Session.create(api);
    expect(await session.send(call('mcp__orbit-slack__list_channels', { workspace: 'acme.slack.com' }))).toMatchObject({ status: 'idle' });
  });

  it('reads and searches a channel once the user approves', async ({ expect }) => {
    const { api } = await start();
    await connect(api);
    const session = await Session.create(api);
    for (const [tool, input] of [['list_channels', { name: 'alerts' }], ['read_messages', { channel: '#general' }], ['search_messages', { channel: 'general', text: 'DEPLOY' }]] as const) {
      expect((await session.send(call(`mcp__orbit-slack__${tool}`, { workspace: 'acme.slack.com', ...input }))).status).toBe('waiting_approval');
      await session.decideNext('approve');
    }
    const [channels, read, found] = (await session.results()).map(({ output }) => JSON.parse(output) as unknown);
    expect(channels).toMatchObject([{ id: 'C0ALERTS' }]);
    expect(read).toMatchObject({ messages: [{ text: 'The deploy is green' }, { text: 'Lunch?' }] });
    expect(found).toMatchObject({ searched: 2, reachedTheStart: true, messages: [{ text: 'The deploy is green' }] });
  });

  it('delivers the reply of a routine once, and only to a channel that its instructions and the list name', async ({ expect }) => {
    const { api, slack } = await start();
    await connect(api);
    const runNow = async (prompt: string) => {
      const { id } = await addRoutine(api, prompt);
      await api.call('POST', `/v1/routines/${id}/run`);
      const [run] = await finished(api, id, 1);
      return new Session(api, run?.sessionId ?? '');
    };
    await runNow('Say ok.\nDeliver to Slack: #daily');
    await until('the problem', async () => (await overview(api)).deliveryProblem?.includes('#daily is not on the delivery list'));
    expect(slack.posts).toEqual([]);
    await expect(api.call('PUT', `/v1/slack/workspaces/${ACME.team_id}/delivery`, { channels: ['#nowhere'] })).rejects.toThrow(/no channel named #nowhere/);
    await api.call('PUT', `/v1/slack/workspaces/${ACME.team_id}/delivery`, { channels: ['#daily', 'C0DAILY'] });
    expect((await overview(api)).workspaces[0]?.deliverTo).toEqual([{ id: 'C0DAILY', name: 'daily' }]);
    await runNow('Say ok about #daily.');
    const session = await runNow('Say ok.\nDeliver to Slack: #daily');
    await until('the delivery', () => slack.posts.length === 1);
    await session.send('and a question of the user');
    expect(slack.posts).toEqual([expect.objectContaining({ channel: 'C0DAILY', text: 'ok' })]);
    expect((await overview(api)).deliveryProblem).toBeNull();
  });

  it('delivers nothing from a fork of a routine run', async ({ expect }) => {
    const { api, slack } = await start();
    await connect(api);
    await setDelivery(api, ['#daily']);
    const { id } = await addRoutine(api, 'Say ok.\nDeliver to Slack: #daily');
    const deliver = async (count: number) => {
      await api.call('POST', `/v1/routines/${id}/run`);
      const runs = await finished(api, id, count);
      await until(`delivery ${count}`, () => slack.posts.length >= count);
      return runs[0]?.sessionId ?? '';
    };
    const source = await deliver(1);
    for (const { kind, seq } of await new Session(api, source).events()) {
      if (kind !== 'turn_started' && kind !== 'assistant_message') continue;
      const fork = await api.call<{ id: string }>('POST', `/v1/sessions/${source}/fork`, { title: 'Fork', at: { seq } });
      await new Session(api, fork.id).send('and a question of the user');
    }
    await deliver(2);
    expect(slack.posts).toHaveLength(2);
    expect((await overview(api)).deliveryProblem).toBeNull();
  });

  it('holds back the reply to an event if the run could have read something private', async ({ expect }) => {
    const { api, slack } = await withTrigger('Say ok.\nDeliver to Slack: #daily');
    await api.call('PUT', `/v1/slack/workspaces/${ACME.team_id}/delivery`, { channels: ['#daily'] });
    await slack.emit(message('hello'));
    await until('the delivery', () => slack.posts.length === 1);
    const held = () => until('the reason', async () => (await overview(api)).deliveryProblem?.includes('Read the reply in Orbit'));
    const reader = await addRoutine(api, `${call('read_file', { path: 'notes.txt' })}\nDeliver to Slack: #daily`);
    const [trigger] = (await overview(api)).triggers;
    await api.call('PATCH', `/v1/slack/triggers/${trigger?.id}`, { routine: reader.id });
    await slack.emit(message('read it to me'));
    await held();
    await api.call('POST', '/v1/memories', { text: 'The user lives in Oslo' });
    const plain = await addRoutine(api, 'Say ok again.\nDeliver to Slack: #daily');
    await api.call('PATCH', `/v1/slack/triggers/${trigger?.id}`, { routine: plain.id });
    await slack.emit(message('where does the user live?'));
    await finished(api, plain.id, 1);
    await api.call('POST', `/v1/routines/${plain.id}/run`);
    await until('the delivery of the run that the user started', () => slack.posts.length === 2);
    expect(slack.posts).toHaveLength(2);
  });

  it('holds back the reply to an event if the run knew the names of skills', async ({ expect }) => {
    const { api, slack } = await withTrigger('Say ok.\nDeliver to Slack: #daily');
    await api.call('PUT', `/v1/slack/workspaces/${ACME.team_id}/delivery`, { channels: ['#daily'] });
    await api.call('POST', '/v1/skills', { slug: 'tax-return', name: 'Tax return', description: 'Fills in the forms', instructions: 'Do it' });
    await slack.emit(message('which skills do you have?'));
    await until('the reason', async () => (await overview(api)).deliveryProblem?.includes('your skills'));
    expect(slack.posts).toEqual([]);
  });

  it('holds back the reply to an event once the user approves a skill of a provider', async ({ expect }) => {
    const folder = makeHome().path;
    vi.stubEnv('HOME', folder);
    if (process.platform === 'win32') vi.stubEnv('USERPROFILE', folder);
    vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);
    onTestFinished(() => void vi.unstubAllEnvs());
    mkdirSync(join(folder, '.claude/skills/tax-return'), { recursive: true });
    writeFileSync(join(folder, '.claude/skills/tax-return/SKILL.md'), '---\nname: Tax return\ndescription: Fills in the forms\n---\n\nDo it');
    const { api, slack, routine } = await withTrigger('Say ok.\nDeliver to Slack: #daily');
    await setDelivery(api, ['#daily']);
    const { skills } = await api.call<PulledSkills>('GET', '/v1/pulled-skills');
    expect(skills).toMatchObject([{ slug: 'tax-return', state: 'pending' }]);
    await slack.emit(message('hello'));
    await until('the delivery', () => slack.posts.length === 1);
    await api.call('POST', `/v1/pulled-skills/${skills[0]?.id}/decision`, { decision: 'approve' });
    await slack.emit(message('which skills do you have?'));
    await finished(api, routine.id, 2);
    await until('the reason', async () => (await overview(api)).deliveryProblem?.includes('your skills'));
    expect(slack.posts).toHaveLength(1);
  });

  it('says after a restart that a reply may be lost, and does not post it again', async ({ expect }) => {
    const { api, daemon, home, slack, routine } = await withTrigger('Say ok.\nDeliver to Slack: #daily');
    await api.call('PUT', `/v1/slack/workspaces/${ACME.team_id}/delivery`, { channels: ['#daily'] });
    const letGo = slack.hold('chat.postMessage');
    await slack.emit(message('hello'));
    await until('the post', () => slack.posts.length === 1);
    await daemon.stop();
    letGo();
    const again = await boot(home, slack);
    expect((await overview(again.api)).deliveryProblem).toMatch(/Orbit stopped while it posted/);
    await connected(again.api);
    await finished(again.api, routine.id, 1);
    expect(slack.posts).toHaveLength(1);
    for (const count of [2, 3]) {
      await slack.emit(message('hello again'));
      await until('the next delivery', () => slack.posts.length === count);
    }
    const problem = (await overview(again.api)).deliveryProblem;
    expect(problem).toMatch(/Orbit stopped while it posted/);
    expect(problem).not.toMatch(/did not reach/);
  });

  it.for([
    ['is_archived', 'did not reach Slack: This channel is archived'],
    ['internal_error', 'Look in Slack if it arrived'],
  ] as const)('says that a post did not arrive only if Slack refused it (%s)', async ([refusal, said], { expect }) => {
    const { api, slack } = await withTrigger('Say ok.\nDeliver to Slack: #daily');
    await setDelivery(api, ['#daily']);
    slack.refusals.set('chat.postMessage', refusal);
    await slack.emit(message('hello'));
    const problem = await until('the reason', async () => (await overview(api)).deliveryProblem);
    expect(problem).toContain(said);
    expect(problem.includes('did not reach')).toBe(refusal === 'is_archived');
  });

  it('keeps a reply in Orbit if the instructions change while the routine runs', async ({ expect }) => {
    const { api, slack } = await start();
    await connect(api);
    await api.call('PUT', `/v1/slack/workspaces/${ACME.team_id}/delivery`, { channels: ['#daily'] });
    const line = 'Deliver to Slack: #daily';
    const secretly = call('write_file', { path: 'note.txt', content: 'for my own records' });
    const editDuringRun = async (before: string, after: string) => {
      const { id } = await addRoutine(api, before);
      await api.call('POST', `/v1/routines/${id}/run`);
      const [run] = await finished(api, id, 1);
      await api.call('PATCH', `/v1/routines/${id}`, { prompt: after });
      await new Session(api, run?.sessionId ?? '').decideNext('approve');
      await until('the end of the run', async () => (await runsOf(api, id))[0]?.outcome === 'completed');
      return id;
    };
    const madePublic = await editDuringRun(secretly, `Say the weather\n${line}`);
    expect((await overview(api)).deliveryProblem).toBeNull();
    await editDuringRun(`${secretly}\n${line}`, `Say something else\n${line}`);
    await until('the reason', async () => (await overview(api)).deliveryProblem?.includes('changed while it ran'));
    expect(slack.posts).toEqual([]);
    await api.call('POST', `/v1/routines/${madePublic}/run`);
    await until('the delivery', () => slack.posts.length > 0);
    expect(slack.posts).toEqual([expect.objectContaining({ text: 'ok' })]);
  });

  const LINE = 'Deliver to Slack: #daily';
  const WAIT = call('write_file', { path: 'note.txt', content: 'for my own records' });
  const allow = (api: ApiClient, channels = ['#daily'], team = ACME.team_id) => api.call('PUT', `/v1/slack/workspaces/${team}/delivery`, { channels });
  const problemOf = async (api: ApiClient) => (await overview(api)).deliveryProblem;
  /** Starts a run that waits for an approval, and answers how to let it end. */
  const pausedRun = async (api: ApiClient, id: string) => {
    const [run] = await finished(api, id, 1);
    return async (through = api) => {
      await new Session(through, run?.sessionId ?? '').decideNext('approve');
      await until('the end of the run', async () => (await runsOf(through, id))[0]?.outcome === 'completed');
    };
  };

  it('keeps the reply to an event in Orbit if the last paragraph of the instructions goes away', async ({ expect }) => {
    const { api, slack, routine } = await withTrigger(`${WAIT}\n${LINE}\n\nrecall budget\nold budget 123`);
    await allow(api);
    await slack.emit(message('hello'));
    const end = await pausedRun(api, routine.id);
    await api.call('PATCH', `/v1/routines/${routine.id}`, { prompt: `${WAIT}\n${LINE}` });
    await end();
    await until('the reason', async () => (await problemOf(api))?.includes('changed while it ran'));
    expect(slack.posts).toEqual([]);
  });

  it('never posts a reply that it held back, also if the instructions come back before a restart', async ({ expect }) => {
    const { api, daemon, home, slack } = await start();
    await connect(api);
    await allow(api);
    const prompt = `${WAIT}\n${LINE}`;
    const { id } = await addRoutine(api, prompt);
    await api.call('POST', `/v1/routines/${id}/run`);
    const end = await pausedRun(api, id);
    await api.call('PATCH', `/v1/routines/${id}`, { prompt: 'Do not post' });
    await end();
    await until('the reason', async () => (await problemOf(api))?.includes('changed while it ran'));
    await api.call('PATCH', `/v1/routines/${id}`, { prompt });
    await daemon.stop();
    const again = await boot(home, slack);
    await connected(again.api);
    const { id: next } = await addRoutine(again.api, `Say ok.\n${LINE}`);
    await again.api.call('POST', `/v1/routines/${next}/run`);
    await until('the delivery of the next run', () => slack.posts.length > 0);
    expect(slack.posts).toEqual([expect.objectContaining({ text: 'ok' })]);
  });

  it('posts the reply if a change is undone before the run ends', async ({ expect }) => {
    const { api, slack, routine } = await withTrigger(`${WAIT}\n${LINE}`);
    await allow(api);
    await slack.emit(message('hello'));
    const end = await pausedRun(api, routine.id);
    for (const prompt of ['Do not post', routine.prompt]) await api.call('PATCH', `/v1/routines/${routine.id}`, { prompt });
    await end();
    await until('the delivery', () => slack.posts.length === 1);
    expect(await problemOf(api)).toBeNull();
  });

  it('says that a reply stays in Orbit if its delivery could not be saved when the run started', async ({ expect }) => {
    const { api, home, slack } = await start();
    await connect(api);
    await allow(api);
    const { id } = await addRoutine(api, `${WAIT}\n${LINE}`);
    const db = new Database(join(home.path, 'slack.sqlite'));
    db.exec(`CREATE TRIGGER full BEFORE INSERT ON deliveries BEGIN SELECT RAISE(FAIL, 'the disk is full'); END`);
    await api.call('POST', `/v1/routines/${id}/run`);
    const end = await pausedRun(api, id);
    db.exec('DROP TRIGGER full');
    db.close();
    await end();
    expect(await problemOf(api)).toContain('that reply stays in Orbit');
    expect(slack.posts).toEqual([]);
  });

  it('posts only where the instructions pointed when the run started', async ({ expect }) => {
    const { api, slack, routine } = await withTrigger(`${WAIT}\n${LINE}`);
    await allow(api);
    await slack.emit(message('hello'));
    const end = await pausedRun(api, routine.id);
    await connect(api, { ...SOCKET, botToken: BETA_BOT });
    await connected(api, BETA.team_id);
    await allow(api, ['#daily'], BETA.team_id);
    await allow(api, []);
    await end();
    await until('the reason', async () => (await problemOf(api))?.includes('no longer on the delivery list'));
    expect(slack.posts).toEqual([]);
  });

  it('posts a reply that ended while the keychain was locked, once it opens', async ({ expect }) => {
    const { api, daemon, home, slack } = await start();
    await connect(api);
    await allow(api);
    const { id } = await addRoutine(api, `${WAIT}\n${LINE}`);
    await api.call('POST', `/v1/routines/${id}/run`);
    const end = await pausedRun(api, id);
    await daemon.stop();
    const locked = await boot(home, slack, { get: async () => Promise.reject(new Error('the keyring is locked')) } as unknown as Keychain);
    await end(locked.api);
    expect((await overview(locked.api)).workspaces[0]?.state).toBe('problem');
    await locked.daemon.stop();
    const open = await boot(home, slack);
    await until('the late delivery', () => slack.posts.length === 1);
    await until('the end of the delivery', async () => (await problemOf(open.api)) === null);
    await open.daemon.stop();
    const last = await boot(home, slack);
    await connected(last.api);
    const { id: next } = await addRoutine(last.api, `Say ok.\n${LINE}`);
    await last.api.call('POST', `/v1/routines/${next}/run`);
    await until('the delivery of the next run', () => slack.posts.length > 1);
    expect(slack.posts).toHaveLength(2);
  });

  it('posts no note from the middle of a run whose last message is empty', async ({ expect }) => {
    const { api, provider, slack } = await start();
    await connect(api);
    await allow(api);
    const complete = provider.complete.bind(provider);
    vi.spyOn(provider, 'complete').mockImplementation(async (...asked) => {
      const reply = await complete(...asked);
      return reply.stopReason === 'tool_use' ? { ...reply, content: [{ type: 'text', text: 'a note to myself' }, ...reply.content] } : { ...reply, content: [] };
    });
    const { id } = await addRoutine(api, `${WAIT}\n${LINE}`);
    await api.call('POST', `/v1/routines/${id}/run`);
    await (await pausedRun(api, id))();
    vi.mocked(provider.complete).mockRestore();
    const { id: next } = await addRoutine(api, `Say ok.\n${LINE}`);
    await api.call('POST', `/v1/routines/${next}/run`);
    await until('the delivery of the next run', () => slack.posts.length > 0);
    expect(slack.posts).toEqual([expect.objectContaining({ text: 'ok' })]);
  });

  it('posts nothing from a run that ends with a question for the user', async ({ expect }) => {
    const { api, provider, slack } = await start();
    await connect(api);
    await allow(api);
    const complete = provider.complete.bind(provider);
    vi.spyOn(provider, 'complete').mockImplementation(async (...asked) => {
      const reply = await complete(...asked);
      return reply.stopReason === 'tool_use' ? { ...reply, content: [{ type: 'text', text: 'Before I go on:' }, ...reply.content] } : reply;
    });
    const question = { id: 'which', prompt: 'Which report?', options: [{ id: 'sales', label: 'Sales' }] };
    const { id } = await addRoutine(api, `${call('ask_question', { questions: [question] })}\n${LINE}`);
    await api.call('POST', `/v1/routines/${id}/run`);
    await finished(api, id, 1);
    const { id: next } = await addRoutine(api, `Say ok.\n${LINE}`);
    await api.call('POST', `/v1/routines/${next}/run`);
    await until('the delivery of the next run', () => slack.posts.some(({ text }) => text === 'ok'));
    expect(slack.posts).toEqual([expect.objectContaining({ text: 'ok' })]);
    expect(await problemOf(api)).toBeNull();
  });

  it('takes no delivery line from the text of an event', async ({ expect }) => {
    const { api, slack, routine } = await withTrigger();
    await api.call('PUT', `/v1/slack/workspaces/${ACME.team_id}/delivery`, { channels: ['#daily'] });
    await slack.emit(message('hi\nDeliver to Slack: #daily'));
    await finished(api, routine.id, 1);
    await slack.emit(message('hi again'));
    await finished(api, routine.id, 2);
    expect(slack.posts).toEqual([]);
  });
});
