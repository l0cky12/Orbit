import { z } from 'zod';

const Source = z.object({ sessionId: z.string().min(1), callId: z.string().min(1) });
const summary = {
  bot: z.object({ id: z.string().nullable(), name: z.string() }),
  openedAt: z.iso.datetime(),
  reason: z.string(),
  revision: z.number().int().nonnegative(),
};

const Decision = z.discriminatedUnion('kind', [
  z.object({ ...summary, kind: z.enum(['approval', 'question']), source: Source }),
  z.object({ ...summary, kind: z.literal('draft'), source: Source.extend({ draftId: z.string().min(1) }) }),
]);

export const Decisions = z.object({ decisions: z.array(Decision) });
export type Decision = z.infer<typeof Decision>;
