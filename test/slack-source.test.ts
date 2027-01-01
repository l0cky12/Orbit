import { describe, it } from 'vitest';
import { deliveryTarget, toSlackText } from '../src/connectors/slack/delivery.js';
import { isFromSlack, signatureOf } from '../src/connectors/slack/signature.js';
import { MAX_POST_LENGTH } from '../src/connectors/slack/tools.js';
import { matchesSlackFilter, readSlackEvent, SlackFilter, type SlackTriggerEvent } from '../src/triggers/slack-source.js';

const own = { users: new Set(['U0SKYDOCKED', 'U1SKYDOCKED']), bots: new Set(['B0SKYDOCKED', 'B1SKYDOCKED']) };
const callback = (event: Record<string, unknown>, team = 'T0ACME') => ({ type: 'event_callback', team_id: team, event });
const message = (more: Record<string, unknown> = {}) => callback({ type: 'message', channel: 'C0GENERAL', user: 'U0ANA', text: 'The deploy failed', ts: '1.1', ...more });
const reaction = (more: Record<string, unknown> = {}) => callback({ type: 'reaction_added', user: 'U0ANA', reaction: 'eyes', event_ts: '2.1', item: { type: 'message', channel: 'C0GENERAL', ts: '1.1' }, ...more });

describe('the signature of Slack', () => {
  const secret = '8f742231b10e8888abcd99yyyzzz85a5';
  const body = Buffer.from('{"type":"event_callback"}');
  const at = 1_531_420_618;
  const timestamp = String(at);
  const signature = signatureOf(secret, timestamp, body);
  const now = at * 1_000;

  it('matches the example that Slack documents', ({ expect }) => {
    const documented =
      'token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c';
    expect(signatureOf(secret, timestamp, Buffer.from(documented))).toBe('v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503');
  });

  it('is accepted only for the same body, secret and time', ({ expect }) => {
    expect(isFromSlack(secret, { signature, timestamp, body }, now)).toBe(true);
    expect(isFromSlack(secret, { signature, timestamp, body: Buffer.from('{"type":"other"}') }, now)).toBe(false);
    expect(isFromSlack('another-secret-0123456', { signature, timestamp, body }, now)).toBe(false);
    expect(isFromSlack(secret, { signature, timestamp: String(at + 1), body }, now)).toBe(false);
    for (const wrong of ['', 'v0=', signature.slice(0, -1), signature.replace('v0', 'v1')]) expect(isFromSlack(secret, { signature: wrong, timestamp, body }, now)).toBe(false);
  });

  it('is refused five minutes later, so a copied request cannot be sent again', ({ expect }) => {
    expect(isFromSlack(secret, { signature, timestamp, body }, now + 299_000)).toBe(true);
    for (const drift of [301_000, -301_000]) expect(isFromSlack(secret, { signature, timestamp, body }, now + drift)).toBe(false);
    for (const odd of ['', 'NaN', '1e9', '-1']) expect(isFromSlack(secret, { signature: signatureOf(secret, odd, body), timestamp: odd, body }, now)).toBe(false);
  });
});

describe('reading a Slack event', () => {
  it('never passes on what Skydocked itself posted, in any connected workspace', ({ expect }) => {
    expect(readSlackEvent(message(), own)).toMatchObject({ sender: 'U0ANA', isBot: null });
    expect(readSlackEvent(message({ user: 'USLACKBOT' }), own)).toMatchObject({ isBot: true });
    for (const self of [{ user: 'U0SKYDOCKED' }, { user: 'U1SKYDOCKED' }, { bot_id: 'B0SKYDOCKED' }, { user: undefined, bot_id: 'B1SKYDOCKED', subtype: 'bot_message' }]) {
      expect(readSlackEvent(message(self), own)).toBeNull();
      expect(readSlackEvent(message({ ...self, type: 'app_mention' }), own)).toBeNull();
    }
    expect(readSlackEvent(reaction({ user: 'U0SKYDOCKED' }), own)).toBeNull();
  });

  it('ignores edits, deletions and notices', ({ expect }) => {
    for (const subtype of ['message_changed', 'message_deleted', 'channel_join', 'channel_topic']) expect(readSlackEvent(message({ subtype }), own)).toBeNull();
    expect(readSlackEvent(message({ subtype: 'file_share' }), own)).not.toBeNull();
    for (const odd of [null, 'text', {}, callback({ type: 'team_join' }), reaction({ item: { type: 'file', file: 'F1' } })]) expect(readSlackEvent(odd, own)).toBeNull();
  });

  it('tells a direct message from a channel by what Slack says, and never guesses', ({ expect }) => {
    const kindOf = (raw: unknown) => readSlackEvent(raw, own)?.kind;
    expect(['channel', 'group', 'im', 'mpim', 'app_home'].map((type) => kindOf(message({ channel_type: type })))).toEqual(['channel', 'channel', 'dm', 'dm', null]);
    expect([kindOf(message({ type: 'app_mention' })), kindOf(reaction())]).toEqual([null, null]);
  });

  it('gives a mention and its message one key, and each reaction its own', ({ expect }) => {
    const keyOf = (raw: unknown) => readSlackEvent(raw, own)?.dedupeKey;
    expect(keyOf(message({ type: 'app_mention' }))).toBe(keyOf(message()));
    expect(new Set([keyOf(message()), keyOf(message({ ts: '1.2' })), keyOf(reaction()), keyOf(reaction({ reaction: 'tada' })), keyOf(reaction({ event_ts: '2.2' }))]).size).toBe(5);
  });
});

describe('the filter of a Slack trigger', () => {
  const event = (payload: Partial<SlackTriggerEvent['payload']> = {}, type: SlackTriggerEvent['type'] = 'message'): SlackTriggerEvent => ({
    source: 'slack',
    type,
    dedupeKey: 'k',
    receivedAt: '',
    payload: { workspace: { id: 'T0ACME', name: 'Acme' }, channel: { id: 'C0GENERAL', name: 'general', kind: 'channel' }, sender: { id: 'U0ANA', handle: 'ana', isBot: false }, text: 'The Deploy failed', ts: '1.1', thread: null, ...payload },
  });
  const matches = (filter: Record<string, unknown>, given = event()) => matchesSlackFilter(SlackFilter.parse({ events: ['message'], ...filter }), given);
  const dm = event({ channel: { id: 'D1', name: null, kind: 'dm' } });

  const unknown = event({ channel: { id: 'G1', name: null, kind: null } });

  it.for<[string, Record<string, unknown>, SlackTriggerEvent, boolean]>([
    ['every message without further conditions', {}, event(), true],
    ['only the chosen kinds of events', { events: ['app_mention'] }, event(), false],
    ['a channel by its name', { channels: ['#General'] }, event(), true],
    ['a channel by its ID', { channels: ['C0GENERAL'] }, event(), true],
    ['no other channel', { channels: ['random'] }, event(), false],
    ['a sender by handle', { senders: ['@ana'] }, event(), true],
    ['no other sender', { senders: ['U0BO'] }, event(), false],
    ['a keyword in any case', { keywords: ['rollback', 'deploy'] }, event(), true],
    ['no text without a keyword', { keywords: ['rollback'] }, event(), false],
    ['direct messages', { where: 'dms' }, dm, true],
    ['no channel when only direct messages count', { where: 'dms' }, event(), false],
    ['no direct message when only channels count', { where: 'channels' }, dm, false],
    ['no unknown place when only channels count', { where: 'channels' }, unknown, false],
    ['no unknown place when only direct messages count', { where: 'dms' }, unknown, false],
    ['an unknown place when every place counts', {}, unknown, true],
    ['no name that Slack did not give', { channels: ['general'] }, dm, false],
    ['no other bot', {}, event({ sender: { id: 'B9', handle: null, isBot: true } }), false],
    ['no sender that may be a bot', {}, event({ sender: { id: 'U9', handle: null, isBot: null } }), false],
    ['other bots when the user asks for them', { bots: true }, event({ sender: { id: 'B9', handle: null, isBot: true } }), true],
    ['an emoji as a keyword', { events: ['reaction_added'], keywords: ['eyes'] }, event({ text: 'eyes' }, 'reaction_added'), true],
  ])('takes %s', ([, filter, given, expected], { expect }) => {
    expect(matches(filter, given)).toBe(expected);
  });
});

describe('delivery to Slack', () => {
  const workspace = (host: string, channel: string) => ({ id: `T${host.toUpperCase()}`, name: host, host: `${host}.slack.com`, botUserId: 'U0', botId: null, mode: 'socket' as const, deliverTo: [{ id: `C${channel.toUpperCase()}`, name: channel }] });
  const acme = workspace('acme', 'daily');

  it('needs a line of its own that names a channel on the list', ({ expect }) => {
    expect(deliveryTarget('Sum up the news.\nDeliver to Slack: #daily', [acme])).toMatchObject({ channel: { name: 'daily' } });
    for (const prompt of ['Sum up #daily', 'Do not deliver to Slack: #daily, ever', 'Tell me how to deliver to Slack']) expect(deliveryTarget(prompt, [acme])).toBeNull();
    expect(deliveryTarget('Deliver to Slack: #general', [acme])).toHaveProperty('problem');
    expect(deliveryTarget('Deliver to Slack: #daily', [])).toHaveProperty('problem');
  });

  it('asks which workspace when two have the channel', ({ expect }) => {
    const both = [acme, workspace('beta', 'daily')];
    expect(deliveryTarget('Deliver to Slack: #daily', both)).toHaveProperty('problem');
    expect(deliveryTarget('Deliver to Slack: #daily in beta', both)).toMatchObject({ workspace: { name: 'beta' } });
  });

  it('cannot notify a channel or hide the address of a link, and stays within the limit of Slack', ({ expect }) => {
    expect(toSlackText('<!channel> **Done** <https://evil.example|here>')).toBe('&lt;!channel&gt; *Done* &lt;https://evil.example|here&gt;');
    expect(toSlackText('&'.repeat(MAX_POST_LENGTH)).length).toBeLessThanOrEqual(MAX_POST_LENGTH);
  });
});
