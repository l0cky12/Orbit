import { expect, test } from 'vitest';
import { DaemonClient } from '../src/api/client';
import { enqueueDraftFollowUp } from '../src/state/chat-follow-ups';
import { createDrafts } from '../src/state/connection';
import { fakeFetch, json, memoryVault, randomBytes } from './helpers';

test('keeps a Send next attempt through a lost response and waits for an explicit retry after reopening', async () => {
  const vault = memoryVault();
  const drafts = createDrafts(vault, 'account-a', 0);
  const host = { sessionId: 'chat-a', paused: true, messages: [] as { id: string; text: string }[] };
  const { fetch, sent } = fakeFetch(({ url, body }) => {
    if (!url.endsWith('/v1/sessions/chat-a/follow-ups')) throw new Error('wrong endpoint');
    const message = body as { id: string; text: string };
    if (!host.messages.some(({ id }) => id === message.id)) {
      host.messages.push(message);
      throw new Error('response lost after enqueue');
    }
    return json(host, 202);
  });
  const client = new DaemonClient({ url: 'https://skydocked.example.net', token: 'test-token', fetch, randomBytes });
  drafts.keep(host.sessionId, { text: 'A queued follow-up' });
  await expect(enqueueDraftFollowUp(client, drafts, host.sessionId, null, () => 'stable-id')).rejects.toThrow();
  const reopened = createDrafts(vault, 'account-a', 0);
  await reopened.restore();
  expect(sent).toHaveLength(1);
  expect(reopened.store.get().byChat[host.sessionId]).toEqual({ text: 'A queued follow-up', followUpId: 'stable-id' });
  expect(await enqueueDraftFollowUp(client, reopened, host.sessionId, null, () => 'different-id')).toEqual(host);
  expect(sent.map(({ method, body }) => [method, body])).toEqual([
    ['POST', { id: 'stable-id', text: 'A queued follow-up' }],
    ['POST', { id: 'stable-id', text: 'A queued follow-up' }],
  ]);
  expect(reopened.store.get().byChat[host.sessionId]).toBeUndefined();
});

test('sends the revision seen when the edit began and surfaces a conflicting save', async () => {
  const message = { id: 'item', text: 'before', revision: 'first' };
  const { fetch, sent } = fakeFetch(({ method }) => method === 'GET'
    ? json({ sessionId: 'chat', paused: true, messages: [message] })
    : json({ error: 'This message changed.' }, 409));
  const client = new DaemonClient({ url: 'https://skydocked.example.net', token: 'test-token', fetch, randomBytes });
  const [seen] = (await client.followUps('chat')).messages;
  expect(seen).toEqual(message);
  await expect(client.editFollowUp('chat', seen!.id, 'my edit', seen!.revision!)).rejects.toMatchObject({ status: 409 });
  expect(sent[1]).toMatchObject({ method: 'PATCH', body: { text: 'my edit', revision: 'first' } });
});
