import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { z } from 'zod';
import { Category, FactText, Subject } from '../facts.js';
import { addRoutes, HttpError, ok } from '../http.js';
import type { MemoryStore } from '../memory.js';
import type { SourceLinks } from './links.js';

const Id = z.coerce.number().int().positive();
const Edit = z.strictObject({ text: FactText, category: Category.optional(), subject: Subject.optional() });
const Shared = z.strictObject({ sessionId: z.string().min(1).max(200), callId: z.string().min(1).max(500) });

const existing = <Value>(value: Value | null, problem = 'there is no such memory'): Value => {
  if (value === null) throw new HttpError(404, problem);
  return value;
};

/** What the Memory page and the chats show about facts, next to the list itself. An older daemon answers 404. */
export function addMemoryRoutes(server: Server, { memory, links }: { memory: MemoryStore; links: SourceLinks }): void {
  addRoutes(server, [
    ['GET', '/v1/memories/sources', () => ok({ sources: memory.sources().map((source) => links.link(source)), history: memory.history() })],
    ['PATCH', '/v1/memories/:id', async (request) => {
      const edit = await request.body(Edit);
      await request.canStoreText();
      return ok(existing(memory.edit(Id.parse(request.params.id), edit, randomUUID())));
    }],
    ['POST', '/v1/memories/undo-share', async (request) => {
      const { sessionId, callId } = await request.body(Shared);
      return ok(existing(memory.undoShare(sessionId, callId), 'This fact is no longer shared by this message.'));
    }],
    ['POST', '/v1/memories/:id/private', (request) => ok(existing(memory.makePrivate(Id.parse(request.params.id)), 'No Bot saved this fact, so it cannot belong to one Bot.'))],
  ]);
}
