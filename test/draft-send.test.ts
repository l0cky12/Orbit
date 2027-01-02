import { join } from 'node:path';
import { describe, it, vi } from 'vitest';
import { DraftCards, type DraftCard } from '../src/cards/draft-send/cards.js';
import { NotSent, sendWithGmail, type DraftConnectors } from '../src/cards/draft-send/connectors.js';
import type { Draft, SlackMessage } from '../src/cards/draft-send/draft.js';
import { ApiClient } from '../src/client.js';
import { startDaemon } from '../src/daemon.js';
import { openDatabase } from '../src/db.js';
import { FakeProvider } from '../src/fake.js';
import type { GoogleApps } from '../src/google/apps.js';
import { CLIENT_ID_NAME, CLIENT_SECRET_NAME } from '../src/google/oauth.js';
import { EncryptedFileKeychain } from '../src/keychain.js';
import { Secrets } from '../src/secrets.js';
import { call, closeLater, makeHome, onFileFinished, Session, until, type Home } from './helpers.js';
import { ANA, BO, CLIENT, MockGoogle } from './mock-google.js';
import { ACME, ACME_BOT, BETA, BETA_BOT, SIGNING_SECRET } from './mock-slack.js';
import { boot as bootSlack, connect, start as startSlack } from './slack-helpers.js';

const TOOL = 'draft_external_message';
const SEND = '/gmail/users/me/messages/send';
const mail = { to: ['kim@example.com'], subject: 'Friday', body: 'See you at nine.' };
const slackDraft: Draft = { service: 'slack', target: '#team', threadTs: '', body: 'Standup moved to ten.' };
const gmailDraft: Draft = { service: 'gmail', account: '', to: 'kim@example.com', cc: '', bcc: '', subject: 'Friday', body: 'See you at nine.', threadId: '' };
const source = { sessionId: 's', callId: 'c' };

const destination = { workspace: { id: ACME.team_id, name: ACME.team, host: 'acme.slack.com' }, channel: { id: 'C0GENERAL', name: 'general' } };

function open(connectors: { gmail?: DraftConnectors['gmail']; slack?: (message: SlackMessage, signal: AbortSignal) => Promise<void> } = {}, path = join(makeHome().path, 'cards.sqlite'), secrets = new Secrets({})) {
  const gmail = vi.fn<DraftConnectors['gmail']>(connectors.gmail ?? (async () => {}));
  const slack = vi.fn(connectors.slack ?? (async () => {}));
  const db = closeLater(openDatabase(path));
  const connector = { workspaces: () => [destination.workspace], prepare: async (message: SlackMessage, signal: AbortSignal) => ({
    destination, post: async () => {
      await slack(message, signal);
      return '1700000009.000100';
    },
  }) };
  return { cards: new DraftCards({ db, secrets, connectors: { gmail, slack: connector } }), gmail, slack, path, db };
}

async function boot(home: Home, google: MockGoogle) {
  const daemon = await startDaemon(home.path, { provider: new FakeProvider(), google: { urls: google.urls }, openVault: async () => new EncryptedFileKeychain(home.path) });
  onFileFinished(() => daemon.stop().catch(() => {}));
  return { daemon, api: new ApiClient(daemon.url, daemon.token) };
}

async function start() {
  const google = await MockGoogle.start();
  google.answers[`POST ${SEND}`] = { id: 'm9', threadId: 't9' };
  const home = makeHome({}, { [CLIENT_ID_NAME]: CLIENT.id, [CLIENT_SECRET_NAME]: CLIENT.secret, DOOR_CODE: 'orchid-9914-gate' });
  return { google, home, ...(await boot(home, google)) };
}

async function connectGmail(api: ApiClient) {
  const { login } = await api.call<{ login: { url: string } }>('POST', '/v1/google/login', { service: 'gmail' });
  await fetch(login.url);
}

async function draftIn(api: ApiClient, input: unknown): Promise<DraftCard> {
  const session = await Session.create(api);
  await session.send(call(TOOL, input));
  const [result] = await session.results();
  if (result?.status !== 'ok') throw new Error(result?.output ?? 'the tool gave no result');
  const { draftCard } = JSON.parse(result.output) as { draftCard: string };
  return cardOf(api, draftCard);
}

const cardOf = async (api: ApiClient, id: string) => (await api.call<{ card: DraftCard }>('GET', `/v1/draft-cards/${id}`)).card;
const isSending = (api: ApiClient, { id }: DraftCard) => until('the send to start', async () => (await cardOf(api, id)).state === 'sending');
const sendCard = async (api: ApiClient, { id, revision }: DraftCard, draft: Draft) => (await api.call<{ card: DraftCard }>('POST', `/v1/draft-cards/${id}/send`, { draft, revision })).card;
const reviewCard = async (api: ApiClient, { id, revision }: DraftCard, draft: Draft) => (await api.call<{ card: DraftCard }>('POST', `/v1/draft-cards/${id}/review`, { draft, revision })).card;
const saveCard = async (api: ApiClient, { id, revision }: DraftCard, changes: Record<string, string>) => (await api.call<{ card: DraftCard }>('PATCH', `/v1/draft-cards/${id}`, { changes, revision })).card;
const sentBy = (google: MockGoogle) => google.requests.filter(({ method }) => method === 'POST');
const textOf = (request: { body: unknown } | undefined) => {
  const [head = '', body = ''] = Buffer.from((request?.body as { raw: string }).raw, 'base64url').toString().split('\r\n\r\n');
  return { head, body: Buffer.from(body, 'base64').toString() };
};

describe('the tool draft_external_message', () => {
  it('makes a Gmail draft card and sends nothing', async ({ expect }) => {
    const { api, google } = await start();
    await connectGmail(api);
    const card = await draftIn(api, { gmail: { ...mail, cc: ['lee@example.com'], bcc: ['max@example.com'], threadId: 't1' } });
    expect(card).toMatchObject({ state: 'pending', revision: 0, error: null, sentAt: null });
    expect(card.draft).toEqual({ service: 'gmail', account: ANA.email, to: 'kim@example.com', cc: 'lee@example.com', bcc: 'max@example.com', subject: 'Friday', body: 'See you at nine.', threadId: 't1' });
    expect(google.requests).toEqual([]);
  });

  it('makes a Slack draft card and sends nothing', async ({ expect }) => {
    const { api } = await start();
    const card = await draftIn(api, { slack: { target: '#team', threadTs: '1766700000.000100', body: 'Standup moved to ten.' } });
    expect(card).toMatchObject({ state: 'pending', draft: { ...slackDraft, threadTs: '1766700000.000100' } });
  });

  it('refuses input that is not one complete message, or that names a secret', async ({ expect }) => {
    const { api } = await start();
    for (const input of [{}, { gmail: mail, slack: { target: '#team', body: 'Hi' } }, { gmail: { ...mail, subject: 'Hi\r\nBcc: eve@example.com' } }, { gmail: { ...mail, send: true } }]) {
      await expect(draftIn(api, input)).rejects.toThrow('Not run');
    }
    await expect(draftIn(api, { gmail: { ...mail, body: 'The code is {{secret:DOOR_CODE}}' } })).rejects.toThrow('Vault values cannot be inserted into tool arguments');
  });

  it('answers the same card when a crash makes the call run again', ({ expect }) => {
    const { cards } = open();
    const { id } = cards.create(slackDraft, source);
    cards.save(id, { body: 'Edited' }, 0);
    expect(cards.create(slackDraft, source)).toMatchObject({ id, draft: { body: 'Edited' } });
  });

  it('keeps a card made before Slack workspace review was available', async ({ expect }) => {
    const { cards, db, path } = open();
    const card = cards.create(slackDraft, source);
    db.exec('ALTER TABLE draft_cards DROP COLUMN slack_delivery');
    const restarted = open({}, path);
    expect(restarted.cards.get(card.id)).toMatchObject({ draft: slackDraft, revision: card.revision });
    await expect(restarted.cards.send(card.id, slackDraft, card.revision)).rejects.toThrow('Review the Slack destination');
    expect(restarted.slack).not.toHaveBeenCalled();
  });
});

describe('sending a draft card', () => {
  it.for(['#team', '@ana', 'C0GENERAL'])('keeps an unreviewed Slack draft for %s away from the connector', async (target, { expect }) => {
    const { cards, slack } = open();
    const draft = { ...slackDraft, target };
    const original = cards.create(draft, source);
    for (const body of [draft.body, 'Edited']) {
      await expect(cards.send(original.id, { ...draft, body }, original.revision)).rejects.toThrow('Review the Slack destination');
      expect(cards.get(original.id)).toEqual(original);
      expect(slack).not.toHaveBeenCalled();
    }
  });

  it('posts the reviewed edit once to the selected workspace and keeps the receipt', async ({ expect }) => {
    const { api, daemon, home, slack } = await startSlack();
    slack.channelLists.set(ACME_BOT, [{ id: 'C0SUPPORT', name: 'support', is_member: true }]);
    slack.channelLists.set(BETA_BOT, [{ id: 'C1SUPPORT', name: 'support', is_member: true }]);
    await connect(api, { mode: 'events', botToken: ACME_BOT, signingSecret: SIGNING_SECRET });
    await connect(api, { mode: 'events', botToken: BETA_BOT, signingSecret: SIGNING_SECRET });
    const threadTs = '1700000001.000100';
    slack.channelHistory.set('C1SUPPORT', [{ ts: threadTs, text: 'Parent message' }]);
    const card = await draftIn(api, { slack: { target: '#support', body: 'Fixture message', threadTs } });
    expect(card.slackWorkspaces?.map(({ id }) => id)).toEqual([ACME.team_id, BETA.team_id]);
    await expect(reviewCard(api, card, card.draft)).rejects.toThrow('Choose a connected Slack workspace');
    await expect(sendCard(api, card, card.draft)).rejects.toThrow('Review the Slack destination');
    const edited = { ...card.draft, workspace: BETA.team_id, body: 'Edited fixture message\nSecond line' };
    const reviewed = await reviewCard(api, card, edited);
    expect(reviewed).toMatchObject({ draft: edited, slackDelivery: { workspace: { id: BETA.team_id, host: 'beta.slack.com' }, channel: { id: 'C1SUPPORT', name: 'support' }, messageTs: null } });
    expect(slack.posts).toEqual([]);
    await expect(sendCard(api, reviewed, { ...edited, body: 'Different text' })).rejects.toThrow('Review the Slack destination');
    await Promise.all([sendCard(api, reviewed, edited), sendCard(api, reviewed, edited)]);
    const sent = await cardOf(api, card.id);
    expect(sent).toMatchObject({
      state: 'sent', draft: edited,
      slackDelivery: { messageTs: '1700000009.000100', url: `https://beta.slack.com/archives/C1SUPPORT/p1700000009000100?thread_ts=${threadTs}&cid=C1SUPPORT` },
    });
    expect(slack.requests).toContainEqual({
      method: 'conversations.history', token: BETA_BOT, form: { channel: 'C1SUPPORT', latest: threadTs, inclusive: 'true', limit: '1' },
    });
    expect(slack.requests.filter(({ method }) => method === 'chat.postMessage')).toEqual([
      { method: 'chat.postMessage', token: BETA_BOT, form: { channel: 'C1SUPPORT', thread_ts: threadTs, text: edited.body } },
    ]);
    await daemon.stop();
    const again = await bootSlack(home, slack);
    expect((await cardOf(again.api, card.id)).slackDelivery).toEqual(sent.slackDelivery);
    expect(slack.posts).toHaveLength(1);
  });

  it('refuses a Slack reply until its parent exists in the selected channel and checks again before sending', async ({ expect }) => {
    const { api, slack } = await startSlack();
    await connect(api);
    const threadTs = '1700000001.000100';
    const parent = { ts: threadTs, text: 'Parent message' };
    slack.channelHistory.set('C0DAILY', [parent]);
    slack.channelHistory.set('C0GENERAL', []);
    const card = await draftIn(api, { slack: { workspace: ACME.team_id, target: '#general', body: 'A reply', threadTs } });
    await expect(reviewCard(api, card, card.draft)).rejects.toThrow('first message of that thread');
    slack.channelHistory.set('C0GENERAL', [{ ...parent, thread_ts: '1700000000.000100' }]);
    await expect(reviewCard(api, card, card.draft)).rejects.toThrow('first message of that thread');
    expect(slack.posts).toEqual([]);
    slack.channelHistory.set('C0GENERAL', [parent]);
    const reviewed = await reviewCard(api, card, card.draft);
    expect(reviewed.draft).toMatchObject({ threadTs });
    slack.channelHistory.set('C0GENERAL', []);
    await expect(sendCard(api, reviewed, reviewed.draft)).rejects.toThrow('first message of that thread');
    expect((await cardOf(api, card.id)).slackDelivery).toBeUndefined();
    expect(slack.posts).toEqual([]);
  });

  it('requires a new review after edits or a destination change, and blocks discard and disconnect', async ({ expect }) => {
    const { api, slack } = await startSlack();
    await connect(api);
    slack.channelLists.set(ACME_BOT, [{ id: 'C0SUPPORT', name: 'support', is_member: true }]);
    const input = { workspace: ACME.team_id, target: '#support', body: 'Fixture message' };
    const card = await draftIn(api, { slack: input });
    const before = await reviewCard(api, card, card.draft);
    const saved = await saveCard(api, before, { body: 'Other device edit' });
    await expect(sendCard(api, before, before.draft)).rejects.toThrow('409:');
    await expect(sendCard(api, saved, saved.draft)).rejects.toThrow('Review the Slack destination');
    const reviewed = await reviewCard(api, saved, saved.draft);
    slack.channelLists.set(ACME_BOT, [{ id: 'C1SUPPORT', name: 'support', is_member: true }]);
    await expect(sendCard(api, reviewed, reviewed.draft)).rejects.toThrow('409: The Slack destination changed');
    const changed = await cardOf(api, reviewed.id);
    expect(changed.slackDelivery).toBeUndefined();
    const resolved = await reviewCard(api, changed, changed.draft);
    expect(resolved.slackDelivery?.channel.id).toBe('C1SUPPORT');
    await api.call('POST', `/v1/draft-cards/${resolved.id}/discard`, { revision: resolved.revision });
    expect(await sendCard(api, resolved, resolved.draft)).toMatchObject({ state: 'discarded' });
    const next = await draftIn(api, { slack: input });
    const ready = await reviewCard(api, next, next.draft);
    await api.call('DELETE', `/v1/slack/workspaces/${ACME.team_id}`);
    await expect(sendCard(api, ready, ready.draft)).rejects.toThrow('Slack posting is unavailable');
    expect(slack.posts).toEqual([]);
  });

  it('keeps the destination to check after a dropped Slack acknowledgment and never reposts', async ({ expect }) => {
    const { api, daemon, home, slack } = await startSlack();
    await connect(api);
    const card = await draftIn(api, { slack: { workspace: ACME.team_id, target: '#general', body: 'Fixture message' } });
    const reviewed = await reviewCard(api, card, card.draft);
    slack.dropReplies.add('chat.postMessage');
    const unsure = await sendCard(api, reviewed, reviewed.draft);
    expect(unsure).toMatchObject({ state: 'failed', unconfirmed: true, slackDelivery: { messageTs: null, url: 'https://acme.slack.com/archives/C0GENERAL' } });
    expect(unsure.error).toContain('Open the conversation in Slack to check.');
    await daemon.stop();
    const again = await bootSlack(home, slack);
    expect((await cardOf(again.api, card.id)).slackDelivery).toEqual(unsure.slackDelivery);
    expect(await sendCard(again.api, reviewed, reviewed.draft)).toMatchObject({ unconfirmed: true });
    expect(await sendCard(again.api, unsure, unsure.draft)).toMatchObject({ unconfirmed: true });
    expect(await reviewCard(again.api, unsure, unsure.draft)).toMatchObject({ unconfirmed: true });
    expect(slack.posts).toEqual([{ channel: 'C0GENERAL', text: 'Fixture message' }]);
  });

  it('reviews a Slack direct message and clears the review when Slack refuses to post', async ({ expect }) => {
    const { api, slack } = await startSlack();
    await connect(api);
    const card = await draftIn(api, { slack: { workspace: 'acme.slack.com', target: '@ana', body: 'Fixture DM' } });
    const reviewed = await reviewCard(api, card, card.draft);
    expect(reviewed.slackDelivery?.channel).toEqual({ id: 'D0ANA', name: '@ana' });
    slack.refusals.set('chat.postMessage', 'missing_scope');
    const refused = await sendCard(api, reviewed, reviewed.draft);
    expect(refused).toMatchObject({ state: 'failed', unconfirmed: false });
    expect(refused.slackDelivery).toBeUndefined();
    await expect(sendCard(api, refused, refused.draft)).rejects.toThrow('Review the Slack destination');
    expect(slack.posts).toHaveLength(1);
  });

  it('sends what the user edited, from the connected account, and keeps it after a restart', async ({ expect }) => {
    const { api, daemon, google, home } = await start();
    await connectGmail(api);
    const card = await draftIn(api, { gmail: mail });
    const edited = { ...gmailDraft, to: 'kim@example.com, lee@example.com', subject: 'Friday, new time', body: 'See you at ten.' };
    const sent = await sendCard(api, card, edited);
    expect(sent).toMatchObject({ state: 'sent', draft: edited, error: null, unconfirmed: false, sentAt: expect.any(String) });

    expect(sentBy(google)).toHaveLength(1);
    expect(sentBy(google)[0]).toMatchObject({ email: ANA.email, path: SEND });
    const { head, body } = textOf(sentBy(google)[0]);
    expect(head).toContain('To: kim@example.com, lee@example.com');
    expect(head).toContain('Subject: Friday, new time');
    expect(body).toBe('See you at ten.');

    await daemon.stop();
    const again = await boot(home, google);
    expect(await cardOf(again.api, card.id)).toEqual(sent);
  });

  it('calls the connector once for a double click, a repeated request and a second client', async ({ expect }) => {
    const { api, google } = await start();
    await connectGmail(api);
    const card = await draftIn(api, { gmail: mail });
    await Promise.all([sendCard(api, card, gmailDraft), sendCard(api, card, gmailDraft), sendCard(api, card, gmailDraft)]);
    const later = await sendCard(api, await cardOf(api, card.id), { ...gmailDraft, body: 'A second message' });
    expect(later).toMatchObject({ state: 'sent', draft: { body: 'See you at nine.' } });
    expect(sentBy(google)).toHaveLength(1);
  });

  it('answers in the thread, after its newest message that was sent', async ({ expect }) => {
    const { api, google } = await start();
    await connectGmail(api);
    google.answers['GET /gmail/users/me/threads/t1'] = { messages: [{ id: 'm1', threadId: 't1' }, { id: 'm2', threadId: 't1' }, { id: 'm3', threadId: 't1', labelIds: ['DRAFT'] }] };
    google.answers['GET /gmail/users/me/messages/m2'] = { id: 'm2', threadId: 't1', payload: { headers: [{ name: 'Message-ID', value: '<two@example.com>' }] } };
    const card = await draftIn(api, { gmail: { ...mail, threadId: 't1' } });
    expect(await sendCard(api, card, { ...gmailDraft, threadId: 't1' })).toMatchObject({ state: 'sent' });
    expect(sentBy(google)[0]?.body).toMatchObject({ threadId: 't1' });
    expect(textOf(sentBy(google)[0]).head).toContain('In-Reply-To: <two@example.com>');
  });

  it('asks which account to use when there are several', async ({ expect }) => {
    const { api, google } = await start();
    await connectGmail(api);
    google.user = BO;
    await connectGmail(api);
    const card = await draftIn(api, { gmail: mail });
    const failed = await sendCard(api, card, gmailDraft);
    expect(failed).toMatchObject({ state: 'failed', error: expect.stringContaining('ana@example.com, bo@example.com') });
    expect(await sendCard(api, failed, { ...gmailDraft, account: BO.email })).toMatchObject({ state: 'sent' });
    expect(sentBy(google).map(({ email }) => email)).toEqual([BO.email]);
  });

  it.for(['save', 'discard'] as const)('rejects a stale %s even when the original draft text returns', (operation, { expect }) => {
    const { cards, path } = open();
    const reopened = open({}, path).cards;
    for (const draft of [gmailDraft, slackDraft]) {
      const { id, revision } = cards.create(draft, { ...source, callId: draft.service });
      const changed = cards.save(id, { body: 'Edited' }, revision);
      const current = cards.save(id, { body: draft.body }, changed.revision);
      for (const stale of [revision, changed.revision]) {
        const retry = () => operation === 'save' ? reopened.save(id, { body: 'Late' }, stale) : reopened.discard(id, stale);
        expect(retry).toThrow('changed on another device');
        expect(cards.get(id)).toEqual(current);
      }
    }
  });

  it('keeps the edits of two devices, and sends nothing that the user did not see', async ({ expect }) => {
    const { cards, gmail } = open();
    const { id, revision } = cards.create(gmailDraft, source);
    const first = cards.save(id, { to: 'lee@example.com' }, revision);
    expect(() => cards.save(id, { body: 'See you at ten.' }, revision)).toThrow('changed on another device');
    expect(cards.save(id, { body: 'See you at ten.' }, first.revision).draft).toEqual({ ...gmailDraft, to: 'lee@example.com', body: 'See you at ten.' });
    await expect(cards.send(id, gmailDraft, revision)).rejects.toThrow('changed on another device');
    expect(cards.get(id)).toMatchObject({ state: 'pending', draft: { to: 'lee@example.com' } });
    expect(gmail).not.toHaveBeenCalled();
  });

  it('keeps a draft open when it is not complete yet', async ({ expect }) => {
    const { cards, gmail } = open();
    const { id } = cards.create(gmailDraft, source);
    for (const [change, reason] of [
      [{ to: '' }, 'To: add at least one email address.'],
      [{ cc: 'lee@' }, 'Cc: “lee@” is not an email address.'],
      [{ body: ' ' }, 'Write a message first.'],
    ] as const) {
      await expect(cards.send(id, { ...gmailDraft, ...change }, 0)).rejects.toThrow(reason);
    }
    expect(cards.get(id)).toMatchObject({ state: 'pending', revision: 0 });
    expect(gmail).not.toHaveBeenCalled();
  });

  it('refuses to store a secret that Skydocked keeps, and a field of another service', async ({ expect }) => {
    const { cards } = open({}, undefined, new Secrets({ DOOR_CODE: 'orchid-9914-gate' }));
    const { id } = cards.create(slackDraft, source);
    expect(() => cards.save(id, { body: 'It is orchid-9914-gate' }, 0)).toThrow('contains a secret');
    expect(() => cards.save(id, { subject: 'Hi' }, 0)).toThrow('subject');
    await expect(cards.send(id, gmailDraft, 0)).rejects.toThrow('another service');
    expect(cards.get(id).draft).toEqual(slackDraft);
  });
});

describe('a send that fails', () => {
  it('says that Gmail or Slack is not connected, and sends after the user connects it', async ({ expect }) => {
    const { api, google } = await start();
    const slack = await draftIn(api, { slack: { target: '#team', body: 'Hi' } });
    expect(slack.slackWorkspaces).toEqual([]);
    await expect(reviewCard(api, slack, slack.draft)).rejects.toThrow('Slack posting is unavailable');

    const card = await draftIn(api, { gmail: mail });
    const failed = await sendCard(api, card, gmailDraft);
    expect(failed).toMatchObject({ state: 'failed', unconfirmed: false, error: 'Gmail is not connected. Connect it in Connect apps, then send again.' });
    expect(google.requests).toEqual([]);

    await connectGmail(api);
    await expect(sendCard(api, card, gmailDraft)).rejects.toThrow('409: This draft changed on another device');
    expect(sentBy(google)).toHaveLength(0);
    expect(await sendCard(api, failed, gmailDraft)).toMatchObject({ state: 'sent', error: null });
    expect(sentBy(google)).toHaveLength(1);
  });

  it('stops at once while it renews a sign-in that Google refused, and knows that nothing was sent', async ({ expect }) => {
    const { api, daemon, google, home } = await start();
    await connectGmail(api);
    const card = await draftIn(api, { gmail: mail });
    google.dropAccessTokens();
    google.tokenGate = new Promise(() => {});
    const sending = sendCard(api, card, gmailDraft).catch(() => {});
    await until('the renewal', () => google.refreshes.length > 0);
    const began = Date.now();
    await daemon.stop();
    expect(Date.now() - began).toBeLessThan(4_000);
    await sending;
    google.tokenGate = Promise.resolve();
    expect(await cardOf((await boot(home, google)).api, card.id)).toMatchObject({ state: 'failed', unconfirmed: false });
  });

  it('shows why Gmail refused the message', async ({ expect }) => {
    const { api, google } = await start();
    await connectGmail(api);
    delete google.answers[`POST ${SEND}`];
    const card = await sendCard(api, await draftIn(api, { gmail: mail }), gmailDraft);
    expect(card).toMatchObject({ state: 'failed', unconfirmed: false, error: 'Google answered 404: Requested entity was not found.' });
  });

  it('says that the conversation to reply to is missing, and sends without it', async ({ expect }) => {
    const { api, google } = await start();
    await connectGmail(api);
    const failed = await sendCard(api, await draftIn(api, { gmail: { ...mail, threadId: 'gone' } }), { ...gmailDraft, threadId: 'gone' });
    expect(failed).toMatchObject({ state: 'failed', unconfirmed: false, error: expect.stringContaining('Remove the reply') });
    expect(await sendCard(api, failed, gmailDraft)).toMatchObject({ state: 'sent' });
    expect(sentBy(google)).toHaveLength(1);
  });

  it('knows that nothing was sent when Google ended the sign-in or cannot be reached', async ({ expect }) => {
    const { api, google } = await start();
    await connectGmail(api);
    google.acceptsAccessTokens = false;
    google.live.clear();
    const ended = await sendCard(api, await draftIn(api, { gmail: mail }), gmailDraft);
    expect(ended).toMatchObject({ state: 'failed', unconfirmed: false, error: expect.stringContaining('Check it in Connect apps, then send again.') });
    expect(ended.error).not.toMatch(/Ask the user|may have been sent/);

    const offline = async () => Promise.reject(new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' }) }));
    const apps = { connection: () => null, overview: () => ({ configured: true, services: [{ id: 'gmail', accounts: [ANA] }] }), signedIn: async () => offline } as unknown as GoogleApps;
    const { cards } = open({ gmail: sendWithGmail(apps) });
    const { id } = cards.create(gmailDraft, source);
    expect(await cards.send(id, gmailDraft, 0)).toMatchObject({ unconfirmed: false, error: expect.stringContaining('could not reach Gmail') });
  });

  it('stops at once while it waits for a sign-in', async ({ expect }) => {
    const { api, daemon, google, home } = await start();
    google.tokenLifetime = 1;
    await connectGmail(api);
    const card = await draftIn(api, { gmail: mail });
    google.tokenGate = new Promise(() => {});
    const sending = sendCard(api, card, gmailDraft).catch(() => {});
    await isSending(api, card);
    const began = Date.now();
    await daemon.stop();
    expect(Date.now() - began).toBeLessThan(4_000);
    await sending;
    google.tokenGate = Promise.resolve();
    const again = await boot(home, google);
    expect(await cardOf(again.api, card.id)).toMatchObject({ state: 'failed', unconfirmed: false });
  });

  it('warns that a message may have been sent when nobody knows', async ({ expect }) => {
    const { cards } = open({ slack: async () => Promise.reject(new Error('socket hang up')) });
    const { id } = cards.create(slackDraft, source);
    const reviewed = await cards.reviewSlack(id, slackDraft, 0);
    const card = await cards.send(id, slackDraft, reviewed.revision);
    expect(card.unconfirmed).toBe(true);
    expect(card.error).toBe('The send was not confirmed (socket hang up). The message may have been sent. Open the conversation in Slack to check.');
    expect(cards.discard(id, card.revision)).toMatchObject({ state: 'discarded', error: null, unconfirmed: true });
  });

  it('keeps that warning when a later try certainly fails, and drops it once a try succeeds', async ({ expect }) => {
    const outcomes = [new Error('socket hang up'), new NotSent('Gmail is not connected.'), null];
    const { cards } = open({
      gmail: async () => {
        const outcome = outcomes.shift();
        if (outcome) throw outcome;
      },
    });
    const { id } = cards.create(gmailDraft, source);
    await cards.send(id, gmailDraft, 0);
    const second = await cards.send(id, gmailDraft, cards.get(id).revision);
    expect(second).toMatchObject({ state: 'failed', unconfirmed: true, error: 'Gmail is not connected. An earlier try may have been sent. Check the Sent folder in Gmail before you send it again.' });
    expect(await cards.send(id, gmailDraft, second.revision)).toMatchObject({ state: 'sent', unconfirmed: false, error: null });
  });

  it('does not send again after a crash, and says that it does not know', async ({ expect }) => {
    const first = open({ slack: () => new Promise(() => {}) });
    const { id } = first.cards.create(slackDraft, source);
    const edited = { ...slackDraft, body: 'Edited' };
    const reviewed = await first.cards.reviewSlack(id, edited, 0);
    void first.cards.send(id, edited, reviewed.revision);
    await until('Slack post to start', () => first.cards.get(id).state === 'sending');
    expect(first.cards.get(id).state).toBe('sending');
    expect(first.cards.discard(id, reviewed.revision).state).toBe('sending');
    expect(first.cards.save(id, { body: 'Too late' }, reviewed.revision).draft.body).toBe('Edited');

    const { cards, slack } = open({}, first.path);
    expect(cards.get(id)).toMatchObject({ state: 'failed', draft: { body: 'Edited' }, unconfirmed: true, error: expect.stringContaining('may have been sent') });
    expect(slack).not.toHaveBeenCalled();
  });

  it('writes down the outcome of a send before the daemon stops', async ({ expect }) => {
    const { cards } = open({ slack: (_, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error))) });
    const { id } = cards.create(slackDraft, source);
    const reviewed = await cards.reviewSlack(id, slackDraft, 0);
    const sending = cards.send(id, slackDraft, reviewed.revision);
    await until('Slack post to start', () => cards.get(id).state === 'sending');
    await cards.close();
    expect(await sending).toMatchObject({ state: 'failed', error: expect.stringContaining('may have been sent') });
  });
});

describe('discarding a draft card', () => {
  it('rejects stale saves and discards, then accepts the refreshed discard and its repeat', async ({ expect }) => {
    const { api } = await start();
    const original = await draftIn(api, { gmail: mail });
    const path = `/v1/draft-cards/${original.id}`;
    const discard = (revision: number) => api.call('POST', `${path}/discard`, { revision });
    const latest = await saveCard(api, original, { body: 'New version' });
    await expect(saveCard(api, original, { body: 'Stale version' })).rejects.toThrow('409:');
    await expect(discard(original.revision)).rejects.toThrow('409:');
    await expect(api.call('PATCH', path, { changes: { body: 'Missing revision' } })).rejects.toThrow('400:');
    await expect(api.call('POST', `${path}/discard`, {})).rejects.toThrow('400:');
    expect(await cardOf(api, original.id)).toEqual(latest);
    const closed = await discard(latest.revision);
    expect(closed).toMatchObject({ card: { state: 'discarded', draft: { body: 'New version' } } });
    expect(await discard(latest.revision)).toEqual(closed);
  });

  it('never sends it, also when a later click asks for that', async ({ expect }) => {
    const { cards, slack } = open();
    const { id } = cards.create(slackDraft, source);
    expect(cards.discard(id, 0)).toMatchObject({ state: 'discarded' });
    expect(await cards.send(id, slackDraft, cards.get(id).revision)).toMatchObject({ state: 'discarded', sentAt: null });
    expect(cards.save(id, { body: 'Again' }, 0).draft.body).toBe(slackDraft.body);
    expect(slack).not.toHaveBeenCalled();
  });

  it('works after a failed send, and clears the error', async ({ expect }) => {
    const { cards } = open({ slack: async () => Promise.reject(new NotSent('Slack is not connected.')) });
    const { id } = cards.create(slackDraft, source);
    const reviewed = await cards.reviewSlack(id, slackDraft, 0);
    await cards.send(id, slackDraft, reviewed.revision);
    expect(cards.discard(id, cards.get(id).revision)).toMatchObject({ state: 'discarded', error: null });
  });

  it('answers 404 for a card that does not exist', async ({ expect }) => {
    const { api } = await start();
    await expect(api.call('GET', '/v1/draft-cards/nope')).rejects.toThrow('404: there is no such draft card');
  });
});

describe('a private check on a sent Gmail draft', () => {
  const thread = 'GET /gmail/users/me/threads/t9';
  const original = { id: 'm9', threadId: 't9', labelIds: ['SENT'], payload: { headers: [{ name: 'Message-ID', value: '<original@example.com>' }] } };
  const reply = { id: 'm10', threadId: 't9', labelIds: [], payload: { headers: [{ name: 'From', value: 'Kim <kim@example.com>' }] } };
  const draft = { ...gmailDraft, account: ANA.email, threadId: 't9', body: '¿Pudiste leer mi mensaje?' };
  const act = async (api: ApiClient, card: DraftCard, input: object) =>
    (await api.call<{ card: DraftCard }>('POST', `/v1/draft-cards/${card.id}/follow-up`, { revision: card.followUp?.revision, ...input })).card;
  async function setup() {
    const env = await start();
    const { api, google } = env;
    await connectGmail(api);
    const card = await sendCard(api, await draftIn(api, { gmail: mail }), gmailDraft);
    google.answers[thread] = { messages: [original] };
    google.answers['GET /gmail/users/me/messages/m9'] = original;
    return { ...env, card };
  }
  const schedule = (api: ApiClient, card: DraftCard) => act(api, card, { action: 'schedule', dueAt: new Date(Date.now() + 300).toISOString() });
  const checked = (api: ApiClient, id: string) => until('the scheduled Gmail check', async () => {
    const current = await cardOf(api, id);
    return current.followUp?.status !== 'scheduled' && current;
  });

  it('survives restart, preserves an existing draft and never treats a failed check or automatic receipt as silence', async ({ expect }) => {
    const { api, card, google, home, daemon } = await setup();
    expect(card.followUp).toMatchObject({ email: ANA.email, threadId: 't9', status: 'available' });
    await expect(act(api, card, { action: 'schedule', dueAt: new Date(0).toISOString() })).rejects.toThrow('future');
    delete google.answers[thread];
    await schedule(api, card);
    await daemon.stop();
    const next = await boot(home, google);
    const unknown = await checked(next.api, card.id);
    expect(unknown.followUp?.status).toBe('unknown');
    expect(google.requests.filter(req => req.path.endsWith('/threads/t9'))).toHaveLength(1);
    google.answers[thread] = { messages: [original, { ...reply, payload: { headers: [...reply.payload.headers, { name: 'auto-submitted', value: 'auto-replied' }] } }] };
    const receipt = await act(next.api, unknown, { action: 'check' });
    expect(receipt.followUp?.status).toBe('ambiguous');
    await expect(act(next.api, receipt, { action: 'review', draft })).rejects.toThrow('409:');
    google.answers[thread] = { messages: [original, { ...reply, labelIds: ['DRAFT'] }] };
    const saved = await act(next.api, receipt, { action: 'check' });
    expect(saved.followUp?.status).toBe('draft');
    expect((await act(next.api, saved, { action: 'cancel' })).followUp?.status).toBe('available');
    await expect(act(next.api, saved, { action: 'check' })).rejects.toThrow('409:');
    expect(sentBy(google)).toHaveLength(1);
  });

  it('withdraws a reviewed offer on a late archived reply, including after a default account change', async ({ expect }) => {
    const { api, card, google } = await setup();
    google.user = BO;
    await connectGmail(api);
    await schedule(api, card);
    const offer = await checked(api, card.id);
    expect(offer.followUp?.status).toBe('ready');
    await expect(act(api, offer, { action: 'send', draft })).rejects.toThrow('409:');
    const reviewed = await act(api, offer, { action: 'review', draft });
    google.answers[thread] = { messages: [original, reply] };
    expect((await act(api, reviewed, { action: 'send', draft })).followUp?.status).toBe('answered');
    expect(google.requests.every(req => req.email === ANA.email)).toBe(true);
    expect(sentBy(google)).toHaveLength(1);
  });

  it('does not read after access is denied or a connection with the same email replaces the original', async ({ expect }) => {
    const { api, card, google } = await setup();
    const path = '/v1/tools/mcp__orbit-gmail__read_message/rule';
    await api.call('PUT', path, { rule: 'deny' });
    await schedule(api, card);
    const blocked = await checked(api, card.id);
    expect(blocked.followUp?.status).toBe('unknown');
    expect(await api.call('DELETE', path)).toEqual({ removed: true });
    await api.call('DELETE', `/v1/google/gmail/accounts/${ANA.sub}`);
    await connectGmail(api);
    expect((await act(api, blocked, { action: 'check' })).followUp?.status).toBe('unknown');
    expect(google.requests.filter(req => req.method === 'GET')).toHaveLength(0);
  });

  it('honors Gmail group restrictions for scheduled checks and reviewed follow-ups', async ({ expect }) => {
    const { api, card, google } = await setup();
    const initial = await api.call<object>('GET', '/v1/permissions');
    const restrict = (groups: object) => api.call('PUT', '/v1/permissions', { ...initial, groups });
    await restrict({ 'mcp__orbit-gmail:reads': 'deny' });
    await schedule(api, card);
    const blocked = await checked(api, card.id);
    expect(blocked.followUp?.status).toBe('unknown');
    expect(google.requests.filter(req => req.method === 'GET')).toHaveLength(0);
    await restrict({ 'mcp__orbit-gmail:writes': 'deny' });
    const ready = await act(api, blocked, { action: 'check' });
    const reviewed = await act(api, ready, { action: 'review', draft });
    expect((await act(api, reviewed, { action: 'send', draft })).followUp?.status).toBe('unknown');
    expect(sentBy(google)).toHaveLength(1);
  });

  it('requires the reviewed account, audience, text and revision, and sends once across concurrent clicks', async ({ expect }) => {
    const { api, card, google } = await setup();
    await schedule(api, card);
    const offer = await checked(api, card.id);
    const reviewed = await act(api, offer, { action: 'review', draft });
    for (const changes of [{ body: 'Edited' }, { account: BO.email }, { bcc: BO.email }, { to: BO.email }, { threadId: 'other' }]) {
      await expect(act(api, reviewed, { action: 'send', draft: { ...draft, ...changes } })).rejects.toThrow('409:');
    }
    await expect(act(api, offer, { action: 'send', draft })).rejects.toThrow('409:');
    const click = () => act(api, reviewed, { action: 'send', draft });
    const attempts = await Promise.allSettled([click(), click()]);
    expect(attempts.filter(a => a.status === 'fulfilled')).toHaveLength(1);
    expect((await cardOf(api, card.id)).followUp?.status).toBe('sent');
    expect(sentBy(google)).toHaveLength(2);
    expect(textOf(sentBy(google)[1])).toMatchObject({ body: draft.body, head: expect.stringContaining('In-Reply-To: <original@example.com>') });
  });

  it('blocks every retry if Gmail returned an unreadable receipt', async ({ expect }) => {
    const { api, card, google } = await setup();
    await schedule(api, card);
    const reviewed = await act(api, await checked(api, card.id), { action: 'review', draft });
    google.answers[`POST ${SEND}`] = {};
    const uncertain = await act(api, reviewed, { action: 'send', draft });
    expect(uncertain.followUp?.status).toBe('uncertain');
    await expect(act(api, uncertain, { action: 'send', draft })).rejects.toThrow('409:');
    await expect(act(api, uncertain, { action: 'cancel' })).rejects.toThrow('409:');
    expect(sentBy(google)).toHaveLength(2);
  });
});
