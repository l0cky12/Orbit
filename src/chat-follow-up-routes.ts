import type { Server } from 'node:http';
import { z } from 'zod';
import type { ChatFollowUps } from './chat-follow-ups.js';
import type { Engine } from './engine.js';
import { addRoutes, HttpError, ok, param, type Route } from './http.js';
import type { Providers } from './providers.js';

const MessageId = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const Text = z.string().trim().min(1);
const Edit = z.strictObject({ text: Text, revision: z.string().min(1) });
const State = z.strictObject({ paused: z.boolean() });
const Operation = z.strictObject({ operationId: z.uuid() });
const Retire = Operation.extend({ sessionIds: z.array(z.string().min(1).max(200)).min(1) });

export function addLocalQueueRoutes(server: Server, queue: ChatFollowUps): void {
  addRoutes(server, [
    ['POST', '/v1/desktop/retire-queues', async (request) => {
      const { sessionIds, operationId } = await request.body(Retire);
      request.signal.throwIfAborted();
      const sessionId = queue.retire(sessionIds, operationId);
      return ok(sessionId ? { status: 'blocked', sessionId } : { status: 'retired' });
    }],
    ['POST', '/v1/desktop/restore-queues', async (request) => {
      const { operationId } = await request.body(Operation);
      request.signal.throwIfAborted();
      queue.restore(operationId);
      return ok({ restored: true });
    }],
  ]);
}

export function addChatFollowUpRoutes(server: Server, { engine, queue, selection, kick }: {
  engine: Engine; queue: ChatFollowUps; selection: Providers['selection']; kick(id: string): void;
}): void {
  const path = '/v1/sessions/:id/follow-ups';
  const Enqueue = z.strictObject({ text: Text, id: MessageId, selection: selection.optional() });
  const session = (request: Parameters<Route[2]>[0]) => {
    const id = param(request, 'id');
    const view = engine.view(id);
    if (view?.origin.kind !== 'chat') throw new HttpError(404, 'there is no such chat');
    return id;
  };
  addRoutes(server, [
    ['GET', path, (request) => ok(queue.view(session(request)))],
    ['POST', path, async (request) => {
      const message = await request.body(Enqueue);
      await request.canStoreText();
      request.signal.throwIfAborted();
      const id = session(request);
      if (!queue.enqueue(id, message)) throw new HttpError(409, 'This chat was removed. Open the current chat before queuing a message.');
      kick(id);
      return ok(queue.view(id), 202);
    }],
    ['PATCH', path + '/:messageId', async (request) => {
      const { text, revision } = await request.body(Edit);
      await request.canStoreText();
      const id = session(request);
      const result = queue.edit(id, MessageId.parse(param(request, 'messageId')), text, revision);
      if (result === 'changed') throw new HttpError(409, 'This message changed on another device. Review the latest text before saving.');
      if (result === 'missing') throw new HttpError(409, 'This message is no longer queued.');
      return ok(queue.view(id));
    }],
    ['DELETE', path + '/:messageId', (request) => {
      const id = session(request);
      queue.cancel(id, MessageId.parse(param(request, 'messageId')));
      return ok(queue.view(id));
    }],
    ['POST', path + '/state', async (request) => {
      const { paused } = await request.body(State);
      request.signal.throwIfAborted();
      const id = session(request);
      queue.setPaused(id, paused);
      if (!paused) kick(id);
      return ok(queue.view(id));
    }],
    ['POST', '/v1/sessions/follow-ups/pause', () => {
      queue.pauseAll();
      return ok({ paused: true });
    }],
  ]);
}
