import { describe, it } from 'vitest';
import { ChatFollowUps } from '../src/chat-follow-ups.js';
import { openDatabase } from '../src/db.js';
import { Secrets } from '../src/secrets.js';
import { call, makeHome, Session, startInProcess, until } from './helpers.js';

const write = (path: string) => call('write_file', { path, content: 'synthetic' });
const turnStarts = async (session: Session) => (await session.events()).flatMap((event) =>
  event.kind === 'turn_started' ? [{ id: event.turnId, text: event.text }] : []);

describe('chat follow-ups', () => {
  it('keeps ordinary sends busy and starts the uncancelled follow-ups once after restart and Resume', async ({ expect }) => {
    const home = makeHome();
    const first = await startInProcess(home);
    let session = await Session.create(first.api);
    const id = session.id;
    await session.post(write('denied.txt'), 'blocked');
    expect((await session.settled()).status).toBe('waiting_approval');
    const messages = [
      { id: 'one', text: 'first follow-up' },
      { id: 'two', text: 'cancel this' },
      { id: 'three', text: 'edit this' },
      { id: 'four', text: write('later.txt') },
    ];
    for (const message of messages) await expect(session.post(message.text, message.id)).rejects.toThrow('409');

    const path = `/v1/sessions/${id}/follow-ups`;
    for (const message of messages.slice(0, 3)) await first.api.call('POST', path, message);
    const lost = await first.api.request(path, { method: 'POST', body: JSON.stringify(messages[3]) });
    expect(lost.statusCode).toBe(202);
    lost.destroy();
    await first.api.call('DELETE', path + '/two');
    const read = () => first.api.call<{ messages: { id: string; revision: string }[] }>('GET', path);
    const [phone, desktop] = await Promise.all([read(), read()]);
    const revision = phone.messages.find(message => message.id === 'three')!.revision;
    expect(revision).toEqual(expect.any(String));
    const stale = desktop.messages.find(message => message.id === 'three')!.revision;
    await first.api.call('PATCH', path + '/three', { text: 'edited follow-up', revision });
    await expect(first.api.call('PATCH', path + '/three', { text: 'stale', revision: stale })).rejects.toThrow(/409.*changed/i);
    await expect(first.api.call('PATCH', path + '/three', { text: 'missing revision' })).rejects.toThrow(/400/);
    expect(await first.api.call('GET', path)).toMatchObject({
      paused: false,
      messages: [messages[0], { id: 'three', text: 'edited follow-up' }, messages[3]],
    });
    expect(await turnStarts(session)).toEqual([{ id: 'blocked', text: write('denied.txt') }]);
    await first.daemon.stop();

    const { api } = await startInProcess(home);
    session = new Session(api, id);
    expect(await api.call('GET', path)).toMatchObject({ paused: true });
    await session.decideNext('deny');
    expect(home.read('denied.txt')).toBeNull();
    await Promise.all(messages.map((message) => api.call('POST', path, message)));
    expect(await turnStarts(session)).toEqual([{ id: 'blocked', text: write('denied.txt') }]);
    await api.call('POST', path + '/state', { paused: false });
    await until('the queued write to ask for approval', async () => {
      const view = await session.view();
      return view.status === 'waiting_approval' && view.approvals[0];
    });
    expect(await turnStarts(session)).toEqual([
      { id: 'blocked', text: write('denied.txt') },
      messages[0], { id: 'three', text: 'edited follow-up' }, messages[3],
    ]);
    expect((await session.events()).find(event => event.kind === 'turn_started' && event.turnId === 'three')).toMatchObject({ userStarted: true });
    expect(home.read('later.txt')).toBeNull();
    await session.decideNext('approve');
    expect(home.read('later.txt')).toBe('synthetic');
    await api.call('POST', path, messages[3]);
    expect(await api.call('GET', path)).toMatchObject({ paused: false, messages: [] });
    expect((await turnStarts(session)).map(({ id: turnId }) => turnId)).toEqual(['blocked', 'one', 'three', 'four']);
  });

  it.for(['deny', 'stop', 'pause'] as const)('%s holds the queue while the daemon stays up', async (action, { expect }) => {
    const { api } = await startInProcess(makeHome());
    const session = await Session.create(api);
    const path = `/v1/sessions/${session.id}/follow-ups`;
    const blocked = write('hold.txt');
    await session.post(blocked, 'blocked');
    const waiting = (await session.settled()).approvals[0]!;
    const followUp = { id: 'next', text: 'start after resume' };
    await api.call('POST', path, followUp);
    if (action === 'deny') await session.decide(waiting.callId, 'deny');
    if (action === 'stop') await api.stopTurn(session.id, 'blocked');
    if (action === 'pause') {
      await api.call('POST', path + '/state', { paused: true });
      await session.decide(waiting.callId, 'approve');
    }
    await session.settled();
    expect(await api.call('GET', path)).toMatchObject({ paused: true, messages: [followUp] });
    expect(await turnStarts(session)).toEqual([{ id: 'blocked', text: blocked }]);
    await api.call('POST', path + '/state', { paused: false });
    await until('the resumed follow-up', async () => (await turnStarts(session)).length === 2);
    expect(await turnStarts(session)).toEqual([{ id: 'blocked', text: blocked }, followUp]);
  });

  it.for(['deny', 'stop'] as const)('%s leaves an empty queue ready for later messages', async (action, { expect }) => {
    const { api } = await startInProcess(makeHome());
    for (const emptied of ['dispatched', 'cancelled'] as const) {
      const session = await Session.create(api);
      const path = `/v1/sessions/${session.id}/follow-ups`;
      const earlier = { id: 'earlier', text: 'earlier follow-up' };
      if (emptied === 'dispatched') {
        await api.call('POST', path, earlier);
        await until('the last queued message to finish', async () => (await session.view()).lastTurn?.turnId === earlier.id);
      }
      await session.post(write('blocked.txt'), 'blocked');
      expect((await session.settled()).status).toBe('waiting_approval');
      if (emptied === 'cancelled') {
        await api.call('POST', path, earlier);
        await api.call('POST', path + '/state', { paused: true });
        await api.call('DELETE', path + '/earlier');
        expect(await api.call('GET', path)).toMatchObject({ paused: false, messages: [] });
      }
      if (action === 'stop') await api.stopTurn(session.id, 'blocked');
      else await session.decideNext('deny');
      expect(await api.call('GET', path)).toMatchObject({ paused: false, messages: [] });
      const later = { id: 'later', text: 'later follow-up' };
      await api.call('POST', path, later);
      await until('the new message to finish', async () => (await session.view()).lastTurn?.turnId === later.id);
      expect((await turnStarts(session)).map(({ id }) => id)).toEqual([
        ...(emptied === 'dispatched' ? ['earlier'] : []), 'blocked', 'later',
      ]);
    }
  });

  it('holds the waiting messages on a late Stop and lets the already-started follow-up continue', async ({ expect }) => {
    const home = makeHome();
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    const path = `/v1/sessions/${session.id}/follow-ups`;
    await session.post(write('original.txt'), 'blocked');
    const firstApproval = (await session.settled()).approvals[0]!;
    await api.call('POST', path, { id: 'first', text: write('first.txt') });
    const remaining = { id: 'second', text: 'still waiting' };
    await api.call('POST', path, remaining);
    await session.decide(firstApproval.callId, 'approve');
    const nextApproval = await until('the next write to ask for approval', async () => {
      const { approvals } = await session.view();
      return approvals.find(({ callId }) => callId !== firstApproval.callId);
    });

    expect(await api.stopTurn(session.id, 'unrelated')).toBe('not_running');
    expect(await api.call('GET', path)).toMatchObject({ paused: false });
    expect(await api.stopTurn(session.id, 'blocked')).toBe('not_running');
    expect(await api.call('GET', path)).toMatchObject({ paused: true, messages: [remaining] });
    await session.decide(nextApproval.callId, 'approve');
    await session.settled();
    expect(home.read('first.txt')).toBe('synthetic');
    expect((await turnStarts(session)).map(({ id }) => id)).toEqual(['blocked', 'first']);
    await api.call('POST', path + '/state', { paused: false });
    await until('the last message to finish', async () => (await session.view()).lastTurn?.turnId === remaining.id);
    expect((await turnStarts(session)).map(({ id }) => id)).toEqual(['blocked', 'first', 'second']);
  });
});

it('pauses exactly the remaining work across cancellations, retries and restarts', ({ expect, onTestFinished }) => {
  const db = openDatabase(':memory:');
  onTestFinished(() => { db.close(); });
  const open = () => new ChatFollowUps(db, 'me', new Secrets({}));
  const other = new ChatFollowUps(db, 'other', new Secrets({}));
  for (const count of [1, 2, 3]) {
    const batch = Array.from({ length: count }, (_, i) => ({ id: String(i), text: 'item ' + i }));
    for (let mask = 0; mask < 2 ** count; mask++) {
      const key = count + '-' + mask;
      const queue = open();
      other.enqueue(key, batch[0]!);
      for (const item of batch) queue.enqueue(key, item);
      queue.setPaused(key, true);
      const remaining = batch.filter((_, i) => !(mask & (1 << i)));
      for (const item of batch) {
        if (!remaining.includes(item)) queue.cancel(key, item.id);
        queue.enqueue(key, { ...item, text: 'duplicate' });
      }
      const expected = { paused: remaining.length > 0, messages: remaining };
      expect(queue.view(key), key).toMatchObject(expected);
      queue.setPaused(key, false);
      expect(open().view(key), key).toMatchObject(expected);
      expect(other.view(key), key).toMatchObject({ paused: false, messages: [batch[0]] });
    }
  }
});

it('binds queued edits to the reviewed owner, session, message and daemon', ({ expect, onTestFinished }) => {
  const db = openDatabase(':memory:');
  onTestFinished(() => { db.close(); });
  const open = (owner: string) => new ChatFollowUps(db, owner, new Secrets({}));
  const queue = open('me');
  const other = open('other');
  for (const client of [queue, other]) {
    for (const chat of ['a', 'b']) for (const id of ['1', '2']) client.enqueue(chat, { id, text: 'same' });
  }
  const { revision } = queue.reviewForMove().messages[0]!;
  for (const client of [other, open('me')]) {
    client.edit('a', '1', 'stale', revision);
    expect(client.view('a').messages[0]?.text).toBe('same');
  }
  for (const [chat, id] of [['b', '1'], ['a', '2']] as const) {
    expect(queue.edit(chat, id, 'stale', revision)).toBe('changed');
  }
  const reviewed = queue.view('a').messages[0]!.revision;
  expect(queue.edit('a', '1', 'fresh', reviewed)).toBe('saved');
  expect(queue.edit('a', '1', 'stale', reviewed)).toBe('changed');
  expect(queue.view('a').messages.map(item => item.text)).toEqual(['fresh', 'same']);
});
