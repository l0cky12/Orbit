import { randomUUID } from 'node:crypto';
import { describe, it } from 'vitest';
import { call, makeHome, Session, startInProcess } from './helpers.js';

const retire = '/v1/desktop/retire-queues';
const restore = '/v1/desktop/restore-queues';
const path = (chat: Session) => `/v1/sessions/${chat.id}/follow-ups`;
const queued = { id: 'next', text: 'Count the remaining seats.' };
const write = call('write_file', { path: 'never.txt', content: 'synthetic' });

describe('removing a Bot or starting over', () => {
  it.for(['remove', 'reset'])('refuses a stale roster update on %s until the owner clears the queue', async (action, { expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    const chat = await Session.create(api);
    const replacement = await Session.create(api);
    const bot = { id: 'pip', name: 'Pip', instructions: '' };
    const sync = (session?: Session) => api.call('PUT', '/v1/agents', { agents: session ? [{ ...bot, sessionId: session.id }] : [] });
    const change = () => sync(action === 'reset' ? replacement : undefined);
    await sync(chat);
    expect((await chat.send(write)).status).toBe('waiting_approval');
    await api.call('POST', path(chat), queued);
    await expect(change()).rejects.toThrow(/409.*queued/);
    expect(await api.call('GET', '/v1/agents')).toMatchObject({ agents: [{ id: bot.id, sessionId: chat.id }] });
    expect(await chat.view()).toMatchObject({ status: 'waiting_approval' });
    expect(await api.call('GET', path(chat))).toMatchObject({ messages: [queued], paused: false });
    await api.call('DELETE', path(chat) + '/next');
    await change();
    await expect(api.call('POST', path(chat), queued)).rejects.toThrow(/409/);
    expect(home.read('never.txt')).toBeNull();
  });

  it('checks every queue together, survives restart and refuses late messages on retired chats', async ({ expect }) => {
    const home = makeHome();
    const first = await startInProcess(home);
    const empty = await Session.create(first.api);
    const busy = await Session.create(first.api);
    const other = await Session.create(first.api);
    const sessionIds = [empty.id, busy.id];
    for (const chat of [busy, other]) {
      expect((await chat.send(write)).status).toBe('waiting_approval');
      await first.api.call('POST', path(chat), queued);
    }
    await first.daemon.stop();
    const { api } = await startInProcess(home);
    const reset = () => api.call('POST', retire, { sessionIds, operationId: randomUUID() });
    expect(await reset()).toEqual({ status: 'blocked', sessionId: busy.id });
    expect(await api.call('GET', path(busy))).toMatchObject({ paused: true, messages: [queued] });
    expect((await new Session(api, busy.id).view()).status).toBe('waiting_approval');
    // A failed reset must also leave the first, empty chat usable.
    const stillOpen = new Session(api, empty.id);
    await stillOpen.send(write);
    await api.call('POST', path(empty), queued);
    await api.call('DELETE', path(empty) + '/next');
    await api.call('DELETE', path(busy) + '/next');
    expect(await reset()).toEqual({ status: 'retired' });
    expect(await reset()).toEqual({ status: 'retired' });
    await expect(api.call('POST', path(empty), { ...queued, id: 'late' })).rejects.toThrow(/409/);
    expect(await api.call('GET', path(other))).toMatchObject({ paused: true, messages: [queued] });
    expect(home.read('never.txt')).toBeNull();
  });

  it('undoes only the interrupted desktop removal, including after a host restart', async ({ expect }) => {
    const home = makeHome();
    const first = await startInProcess(home);
    const kept = await Session.create(first.api);
    const removed = await Session.create(first.api);
    for (const chat of [kept, removed]) await chat.send(write);
    const operationId = randomUUID();
    for (const chat of [kept, removed]) {
      await first.api.call('POST', retire, { sessionIds: [chat.id], operationId: chat === kept ? operationId : randomUUID() });
    }
    await first.daemon.stop();
    const { api } = await startInProcess(home);
    await api.call('POST', restore, { operationId: randomUUID() });
    await expect(api.call('POST', path(kept), queued)).rejects.toThrow(/409/);
    for (let i = 0; i < 2; ++i) await api.call('POST', restore, { operationId });
    await api.call('POST', path(kept), queued);
    expect(await api.call('GET', path(kept))).toMatchObject({ messages: [queued] });
    await expect(api.call('POST', path(removed), queued)).rejects.toThrow(/409/);
    expect(home.read('never.txt')).toBeNull();
  });

  it('does not reopen a chat that the roster has since removed', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const chat = await Session.create(api);
    const bot = { id: 'pip', name: 'Pip', instructions: '', sessionId: chat.id };
    await api.call('PUT', '/v1/agents', { agents: [bot] });
    const operationId = randomUUID();
    await api.call('POST', retire, { sessionIds: [chat.id], operationId });
    await api.call('PUT', '/v1/agents', { agents: [] });
    await api.call('POST', restore, { operationId });
    await expect(api.call('POST', path(chat), queued)).rejects.toThrow(/409/);
  });

  it('either accepts the concurrent enqueue and blocks removal, or rejects the enqueue', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const chat = await Session.create(api);
    await chat.send(write);
    const [enqueue, remove] = await Promise.allSettled([
      api.call('POST', path(chat), queued),
      api.call('POST', retire, { sessionIds: [chat.id], operationId: randomUUID() }),
    ]);
    if (enqueue.status === 'fulfilled') {
      expect(remove).toMatchObject({ status: 'fulfilled', value: { status: 'blocked', sessionId: chat.id } });
      expect(await api.call('GET', path(chat))).toMatchObject({ messages: [queued] });
    } else {
      expect(String(enqueue.reason)).toContain('409');
      expect(remove).toMatchObject({ status: 'fulfilled', value: { status: 'retired' } });
      expect(await api.call('GET', path(chat))).toMatchObject({ messages: [] });
    }
    expect((await chat.view()).status).toBe('waiting_approval');
  });
});
