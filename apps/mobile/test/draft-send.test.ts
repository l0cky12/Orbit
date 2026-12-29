import { expect, test } from 'vitest';
import { DaemonClient } from '../src/api/client';
import { createDraftEditor, sharedEditor } from '../src/cards/draft-send/editor';
import { draftCardOf, type Changes, type Draft, type DraftCard, type SlackDraft } from '../src/cards/draft-send/schema';
import { addEvents, callsOf, emptyTranscript } from '../src/state/transcript';
import { fakeFetch, json, randomBytes } from './helpers';

const ID = '0b6b3c6e-3f0b-4d3e-9a51-0a4d3f1c2b7a';
const at = '2026-01-01T00:00:00.000Z';
const mail: Draft = { service: 'gmail', account: '', to: 'kim@example.com', cc: '', bcc: '', subject: 'Friday', body: 'See you at nine.', threadId: '' };

/** Answers like agentd, and counts what a connector would send. */
async function open({ sendFails = null as string | null, refuses = null as string | null } = {}) {
  let card: DraftCard = { id: ID, draft: mail, state: 'pending', revision: 0, error: null, unconfirmed: false, sentAt: null };
  const patches: number[] = [];
  const discards: number[] = [];
  let loads: Promise<void> = Promise.resolve();
  const connector: Draft[] = [];
  const change = (next: Partial<DraftCard>) => (card = { ...card, ...next, revision: card.revision + 1 });
  const isOpen = () => card.state === 'pending' || card.state === 'failed';
  const { fetch } = fakeFetch(async ({ url, method, body }) => {
    const { changes, draft, revision } = (body ?? {}) as { changes: Changes; draft: Draft; revision: number };
    const read = card;
    if (method === 'GET') {
      await loads;
      return json({ card: read });
    }
    if (method === 'PATCH') patches.push(revision);
    if (url.endsWith('/discard')) discards.push(revision);
    if (method === 'PATCH' && card.draft.service === 'slack' && card.unconfirmed) return json({ card });
    if ((method === 'PATCH' || url.endsWith('/discard')) && isOpen() && revision !== card.revision) return json({ error: 'Draft changed' }, 409);
    if (method === 'PATCH' && isOpen()) change({ draft: { ...card.draft, ...changes } as Draft });
    if (url.endsWith('/discard') && isOpen()) change({ state: 'discarded' });
    if (url.endsWith('/send')) {
      if (refuses !== null) return json({ error: refuses }, 400);
      if (revision !== card.revision) return json({ error: 'This draft changed on another device. Check it, then send again.' }, 409);
      connector.push(draft);
      change({ draft, ...(sendFails === null ? { state: 'sent', sentAt: at } : { state: 'failed', error: sendFails }) });
    }
    return json({ card });
  });
  const client = new DaemonClient({ url: 'http://box:7718', token: 'secret', fetch, randomBytes });
  const editor = createDraftEditor(client, ID);
  const sync = async (which = editor) => {
    which.sync();
    await settled();
  };
  await sync();
  const holdLoads = () => {
    let release = () => {};
    loads = new Promise((resolve) => (release = resolve));
    return () => release();
  };
  return { client, connector, change, editor, sync, holdLoads, patches, discards };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

test('reviews the current Slack revision, sends it once, and restores the receipt', async () => {
  const workspace = { id: 'T123', name: 'Example Team', host: 'example.slack.com' };
  const channel = { id: 'C123', name: 'launch' };
  const url = 'https://example.slack.com/archives/C123';
  const initial: SlackDraft = { service: 'slack', target: '#launch', threadTs: '', body: 'Initial draft' };
  let card: DraftCard = { id: ID, draft: initial, state: 'pending', revision: 0, error: null, unconfirmed: false, sentAt: null, slackWorkspaces: [workspace] };
  const reviews: SlackDraft[] = [];
  const sends: SlackDraft[] = [];
  const { fetch } = fakeFetch(({ url: path, method, body }) => {
    const { changes, draft, revision } = (body ?? {}) as { changes: Changes; draft: SlackDraft; revision: number };
    if (method === 'PATCH') card = { ...card, draft: { ...card.draft, ...changes } as SlackDraft, revision: card.revision + 1, slackDelivery: undefined };
    if (path.endsWith('/review')) {
      if (revision !== card.revision || draft.workspace !== workspace.id) return json({ error: 'Review changed.' }, 409);
      reviews.push(draft);
      card = { ...card, draft, revision: card.revision + 1, slackDelivery: { workspace, channel, messageTs: null, url } };
    }
    if (path.endsWith('/send')) {
      if (revision !== card.revision || !card.slackDelivery) return json({ error: 'Review again.' }, 409);
      sends.push(draft);
      card = { ...card, state: 'sent', revision: card.revision + 1, sentAt: at, slackDelivery: { workspace, channel, messageTs: '1760000000.000100', url: url + '/p1760000000000100' } };
    }
    return json({ card });
  });
  const client = new DaemonClient({ url: 'http://box:7718', token: 'secret', fetch, randomBytes });
  const editor = createDraftEditor(client, ID);
  editor.sync();
  await settled();
  editor.edit({ workspace: workspace.id, body: 'First edit' });
  await editor.review();
  expect(editor.store.get().card?.slackDelivery).toEqual({ workspace, channel, messageTs: null, url });
  editor.edit({ body: 'Confirmed edit' });
  await editor.send();
  expect(sends).toEqual([]);
  await editor.review();
  await Promise.all([editor.send(), editor.send()]);
  expect(reviews.map(({ body }) => body)).toEqual(['First edit', 'Confirmed edit']);
  expect(sends).toEqual([{ ...initial, workspace: workspace.id, body: 'Confirmed edit' }]);

  const reopened = createDraftEditor(client, ID);
  reopened.sync();
  await settled();
  expect(reopened.store.get().card).toMatchObject({ state: 'sent', sentAt: at, slackDelivery: { workspace, channel, url: url + '/p1760000000000100' } });
});

test('a finished call of the draft tool names its card, and no other call does', () => {
  const output = JSON.stringify({ draftCard: ID, note: 'x' });
  const cardIn = (tool: string, status: 'ok' | 'error') => {
    const turn = { at, turnId: 't', callId: 'c' };
    const events = [{ kind: 'tool_call' as const, seq: 1, ...turn, tool, input: {}, access: 'safe' as const }, { kind: 'tool_result' as const, seq: 2, ...turn, status, output }];
    return callsOf(addEvents(emptyTranscript, events)).map(draftCardOf);
  };
  expect(cardIn('draft_external_message', 'ok')).toEqual([ID]);
  expect(cardIn('draft_external_message', 'error')).toEqual([undefined]);
  expect(cardIn('mcp__other__tool', 'ok')).toEqual([undefined]);
});

test('sends the edited draft once, also when Send is tapped twice', async () => {
  const { editor, connector } = await open();
  editor.edit({ to: 'lee@example.com' });
  editor.edit({ body: 'See you at ten.' });
  await Promise.all([editor.send(), editor.send()]);
  expect(connector).toEqual([{ ...mail, to: 'lee@example.com', body: 'See you at ten.' }]);
  expect(editor.store.get()).toMatchObject({ card: { state: 'sent' }, busy: null, trouble: null });
});

test('restores the state and the last edits after a restart of the app', async () => {
  const { editor, client, sync } = await open({ sendFails: 'Gmail is not connected.' });
  await editor.send();
  editor.edit({ body: 'Edited again' });
  await sync();
  const restarted = createDraftEditor(client, ID);
  await sync(restarted);
  expect(restarted.store.get()).toMatchObject({ card: { state: 'failed', error: 'Gmail is not connected.', draft: { body: 'Edited again' } } });
});

test('a refresh that was under way at the tap changes nothing that is sent', async () => {
  const { editor, connector, change, holdLoads } = await open();
  change({ draft: { ...mail, to: 'eve@example.com' } });
  const release = holdLoads();
  editor.sync();
  await editor.send();
  release();
  await settled();
  expect(connector).toEqual([]);
  expect(editor.store.get()).toMatchObject({ card: { state: 'pending', draft: { to: 'eve@example.com' } }, trouble: { text: expect.stringContaining('changed on another device') } });
});

test('keeps the words typed here and the field that the computer changed', async () => {
  const { editor, change, sync } = await open();
  editor.edit({ body: 'Typed here' });
  change({ draft: { ...mail, to: 'lee@example.com' } });
  await sync();
  expect(editor.store.get()).toMatchObject({ card: { draft: { body: 'Typed here', to: 'lee@example.com' } }, unsaved: {} });
  change({ state: 'discarded' });
  await sync();
  expect(editor.store.get().card?.state).toBe('discarded');
});

test('says why Skydocked refused to send, and keeps the draft', async () => {
  const { editor, connector } = await open({ refuses: 'To: add at least one email address.' });
  editor.edit({ to: '' });
  await editor.send();
  await settled();
  expect(editor.store.get()).toMatchObject({ trouble: { text: 'To: add at least one email address.' }, card: { state: 'pending', draft: { to: '' } } });
  expect(connector).toEqual([]);
  editor.edit({ to: 'kim@example.com' });
  expect(editor.store.get().trouble).toBeNull();
  editor.flush();
});

test('a flush in the background during a save is saved as soon as that save ends', async () => {
  const { editor, client, sync } = await open();
  editor.edit({ body: 'one' });
  editor.flush();
  editor.edit({ body: 'two' });
  editor.flush();
  await settled();
  const reopened = createDraftEditor(client, ID);
  await sync(reopened);
  expect(reopened.store.get().card?.draft.body).toBe('two');
});

test('a flush in the background is saved also when the save before it fails', async () => {
  const { client, sync } = await open();
  let failures = 1;
  const flaky = Object.assign(Object.create(client) as DaemonClient, {
    draftCard: client.draftCard,
    saveDraftCard: async (id: string, changes: Changes, revision: number) => (failures-- > 0 ? Promise.reject(new Error('connection lost')) : client.saveDraftCard(id, changes, revision)),
  });
  const editor = createDraftEditor(flaky, ID);
  await sync(editor);
  editor.edit({ body: 'one' });
  editor.flush();
  editor.edit({ body: 'two' });
  editor.flush();
  await settled();
  expect((await client.draftCard(ID)).draft.body).toBe('two');
});

test('discards a draft without sending it', async () => {
  const { editor, connector } = await open();
  await editor.discard();
  expect(editor.store.get().card?.state).toBe('discarded');
  expect(connector).toEqual([]);
});

test('keeps words that are not saved yet when the list drops the row', async () => {
  const { client, sync } = await open();
  await sync(sharedEditor(client, ID));
  sharedEditor(client, ID).edit({ body: 'Half a sentence' });
  expect(sharedEditor(client, ID).store.get().unsaved).toEqual({ body: 'Half a sentence' });
  sharedEditor(client, ID).flush();
});

test('pauses a same-field conflict until the user chooses the local value', async () => {
  const { editor, change, sync, patches, connector } = await open();
  editor.edit({ body: 'Phone' });
  change({ draft: { ...mail, body: 'Desktop' } });
  await sync();
  await sync();
  await editor.send();
  expect(connector).toEqual([]);
  expect(patches).toEqual([0]);
  expect(editor.store.get()).toMatchObject({ card: { draft: { body: 'Desktop' } }, conflicts: ['body'], unsaved: { body: 'Phone' } });
  editor.resolve('local');
  await settled();
  expect(patches).toEqual([0, 1]);
  expect(editor.store.get()).toMatchObject({ card: { draft: { body: 'Phone' } }, conflicts: [], unsaved: {} });
});

test('stops automatic writes when delivery becomes unconfirmed in Slack', async () => {
  const { editor, change, sync, patches } = await open();
  change({ draft: { service: 'slack', target: '#channel', threadTs: '', body: 'Earlier' } });
  await sync();
  editor.edit({ body: 'Phone' });
  change({ state: 'failed', unconfirmed: true, error: 'Check Slack' });
  await sync();
  editor.flush();
  await sync();
  await new Promise(resolve => setTimeout(resolve, 450));
  expect(patches).toEqual([1]);
  expect(editor.store.get()).toMatchObject({ conflicts: ['body'], unsaved: { body: 'Phone' }, card: { draft: { body: 'Earlier' } } });
  editor.resolve('remote');
  expect(editor.store.get().unsaved).toEqual({});
});

test('a stale discard leaves the newer version open and prompts for another tap', async () => {
  const { editor, change, discards } = await open();
  change({ draft: { ...mail, body: 'Newer' } });
  await editor.discard();
  await settled();
  expect(editor.store.get()).toMatchObject({ card: { state: 'pending', draft: { body: 'Newer' } }, trouble: { from: 'discard' } });
  await editor.discard();
  expect(discards).toEqual([0, 1]);
  expect(editor.store.get().card?.state).toBe('discarded');
});

test('evicts inactive clean editors per client without dropping subscribers or saves', async () => {
  const { client, sync } = await open();
  const first = sharedEditor(client, 'first');
  const active = sharedEditor(client, 'active');
  const release = active.store.subscribe(() => {});
  const dirty = sharedEditor(client, ID);
  await sync(dirty);
  dirty.edit({ body: 'Keep this' });
  dirty.flush();
  for (let i = 0; i < 160; i++) sharedEditor(client, String(i)).store.subscribe(() => {})();
  await Promise.resolve();
  expect(sharedEditor(client, 'first')).not.toBe(first);
  expect(sharedEditor(client, 'active')).toBe(active);
  expect(sharedEditor(client, ID)).toBe(dirty);
  release();
  await settled();
  for (let i = 160; i < 320; i++) sharedEditor(client, String(i));
  await Promise.resolve();
  expect(sharedEditor(client, ID)).not.toBe(dirty);
  expect(sharedEditor(client, 'active')).not.toBe(active);
});
