import { join } from 'node:path';
import { describe, it, vi } from 'vitest';
import { DraftCards, type DraftCard } from '../src/cards/draft-send/cards.js';
import { NotSent, sendWithGmail, type DraftConnectors } from '../src/cards/draft-send/connectors.js';
import type { Draft } from '../src/cards/draft-send/draft.js';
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

const TOOL = 'draft_external_message';
const SEND = '/gmail/users/me/messages/send';
const mail = { to: ['kim@example.com'], subject: 'Friday', body: 'See you at nine.' };
const slackDraft: Draft = { service: 'slack', target: '#team', threadTs: '', body: 'Standup moved to ten.' };
const gmailDraft: Draft = { service: 'gmail', account: '', to: 'kim@example.com', cc: '', bcc: '', subject: 'Friday', body: 'See you at nine.', threadId: '' };
const source = { sessionId: 's', callId: 'c' };

function open(connectors: Partial<DraftConnectors> = {}, path = join(makeHome().path, 'cards.sqlite'), secrets = new Secrets({})) {
  const gmail = vi.fn<DraftConnectors['gmail']>(connectors.gmail ?? (async () => {}));
  const slack = vi.fn<DraftConnectors['slack']>(connectors.slack ?? (async () => {}));
  const db = closeLater(openDatabase(path));
  return { cards: new DraftCards({ db, secrets, connectors: { gmail, slack } }), gmail, slack, path, db };
}

async function boot(home: Home, google: MockGoogle) {
  const daemon = await startDaemon(home.path, { provider: new FakeProvider(), google: { urls: google.urls, openVault: async () => new EncryptedFileKeychain(home.path) } });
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
    expect(card.draft).toEqual({ service: 'gmail', account: '', to: 'kim@example.com', cc: 'lee@example.com', bcc: 'max@example.com', subject: 'Friday', body: 'See you at nine.', threadId: 't1' });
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
    await expect(draftIn(api, { gmail: { ...mail, body: 'The code is {{secret:DOOR_CODE}}' } })).rejects.toThrow('a draft cannot contain a secret');
  });

  it('answers the same card when a crash makes the call run again', ({ expect }) => {
    const { cards } = open();
    const { id } = cards.create(slackDraft, source);
    cards.save(id, { body: 'Edited' });
    expect(cards.create(slackDraft, source)).toMatchObject({ id, draft: { body: 'Edited' } });
  });
});

describe('sending a draft card', () => {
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

  it('keeps the edits of two devices, and sends nothing that the user did not see', async ({ expect }) => {
    const { cards, gmail } = open();
    const { id, revision } = cards.create(gmailDraft, source);
    cards.save(id, { to: 'lee@example.com' });
    expect(cards.save(id, { body: 'See you at ten.' }).draft).toEqual({ ...gmailDraft, to: 'lee@example.com', body: 'See you at ten.' });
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

  it('refuses to store a secret that Orbit keeps, and a field of another service', async ({ expect }) => {
    const { cards } = open({}, undefined, new Secrets({ DOOR_CODE: 'orchid-9914-gate' }));
    const { id } = cards.create(slackDraft, source);
    expect(() => cards.save(id, { body: 'It is orchid-9914-gate' })).toThrow('contains a secret');
    expect(() => cards.save(id, { subject: 'Hi' })).toThrow('subject');
    await expect(cards.send(id, gmailDraft, 0)).rejects.toThrow('another service');
    expect(cards.get(id).draft).toEqual(slackDraft);
  });
});

describe('a send that fails', () => {
  it('says that Gmail or Slack is not connected, and sends after the user connects it', async ({ expect }) => {
    const { api, google } = await start();
    const slack = await draftIn(api, { slack: { target: '#team', body: 'Hi' } });
    expect(await sendCard(api, slack, slackDraft)).toMatchObject({ state: 'failed', sentAt: null, unconfirmed: false, error: expect.stringContaining('Slack is not connected') });

    const card = await draftIn(api, { gmail: mail });
    const failed = await sendCard(api, card, gmailDraft);
    expect(failed).toMatchObject({ state: 'failed', unconfirmed: false, error: 'Gmail is not connected. Connect it in Settings > Connectors, then send again.' });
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
    expect(ended).toMatchObject({ state: 'failed', unconfirmed: false, error: expect.stringContaining('Check it in Settings > Connectors, then send again.') });
    expect(ended.error).not.toMatch(/Ask the user|may have been sent/);

    const offline = async () => Promise.reject(new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' }) }));
    const apps = { overview: () => ({ configured: true, services: [{ id: 'gmail', accounts: [ANA] }] }), signedIn: async () => offline } as unknown as GoogleApps;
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
    const card = await cards.send(id, slackDraft, 0);
    expect(card.unconfirmed).toBe(true);
    expect(card.error).toBe('The send was not confirmed (socket hang up). The message may have been sent. Check the conversation in Slack before you send it again.');
    expect(cards.discard(id)).toMatchObject({ state: 'discarded', error: null, unconfirmed: true });
  });

  it('keeps that warning when a later try certainly fails, and drops it once a try succeeds', async ({ expect }) => {
    const outcomes = [new Error('socket hang up'), new NotSent('Slack is not connected.'), null];
    const { cards } = open({
      slack: async () => {
        const outcome = outcomes.shift();
        if (outcome) throw outcome;
      },
    });
    const { id } = cards.create(slackDraft, source);
    await cards.send(id, slackDraft, 0);
    const second = await cards.send(id, slackDraft, cards.get(id).revision);
    expect(second).toMatchObject({ state: 'failed', unconfirmed: true, error: 'Slack is not connected. An earlier try may have been sent. Check the conversation in Slack before you send it again.' });
    expect(await cards.send(id, slackDraft, second.revision)).toMatchObject({ state: 'sent', unconfirmed: false, error: null });
  });

  it('does not send again after a crash, and says that it does not know', async ({ expect }) => {
    const first = open({ slack: () => new Promise(() => {}) });
    const { id } = first.cards.create(slackDraft, source);
    void first.cards.send(id, { ...slackDraft, body: 'Edited' }, 0);
    expect(first.cards.get(id).state).toBe('sending');
    expect(first.cards.discard(id).state).toBe('sending');
    expect(first.cards.save(id, { body: 'Too late' }).draft.body).toBe('Edited');

    const { cards, slack } = open({}, first.path);
    expect(cards.get(id)).toMatchObject({ state: 'failed', draft: { body: 'Edited' }, unconfirmed: true, error: expect.stringContaining('may have been sent') });
    expect(slack).not.toHaveBeenCalled();
  });

  it('writes down the outcome of a send before the daemon stops', async ({ expect }) => {
    const { cards } = open({ slack: (_, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error))) });
    const { id } = cards.create(slackDraft, source);
    const sending = cards.send(id, slackDraft, 0);
    await cards.close();
    expect(await sending).toMatchObject({ state: 'failed', error: expect.stringContaining('may have been sent') });
  });
});

describe('discarding a draft card', () => {
  it('never sends it, also when a later click asks for that', async ({ expect }) => {
    const { cards, slack } = open();
    const { id } = cards.create(slackDraft, source);
    expect(cards.discard(id)).toMatchObject({ state: 'discarded' });
    expect(await cards.send(id, slackDraft, cards.get(id).revision)).toMatchObject({ state: 'discarded', sentAt: null });
    expect(cards.save(id, { body: 'Again' }).draft.body).toBe(slackDraft.body);
    expect(slack).not.toHaveBeenCalled();
  });

  it('works after a failed send, and clears the error', async ({ expect }) => {
    const { cards } = open({ slack: async () => Promise.reject(new NotSent('Slack is not connected.')) });
    const { id } = cards.create(slackDraft, source);
    await cards.send(id, slackDraft, 0);
    expect(cards.discard(id)).toMatchObject({ state: 'discarded', error: null });
  });

  it('answers 404 for a card that does not exist', async ({ expect }) => {
    const { api } = await start();
    await expect(api.call('GET', '/v1/draft-cards/nope')).rejects.toThrow('404: there is no such draft card');
  });
});
