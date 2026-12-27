import { z } from 'zod';

const Source = z.object({ sessionId: z.string().min(1), callId: z.string().min(1) });
const summary = {
  bot: z.object({ id: z.string().nullable(), name: z.string() }),
  openedAt: z.iso.datetime(),
  reason: z.string(),
  revision: z.number().int().nonnegative(),
};

const EventCard = z.object({ kind: z.enum(['approval', 'question']), source: Source });
const DraftCard = z.object({ kind: z.literal('draft'), source: Source.extend({ draftId: z.string().min(1) }) });
export const DecisionTarget = z.discriminatedUnion('kind', [EventCard, DraftCard]);
export type DecisionTarget = z.infer<typeof DecisionTarget>;
const Decision = z.discriminatedUnion('kind', [EventCard.extend(summary), DraftCard.extend(summary)]);

export const Decisions = z.object({ decisions: z.array(Decision) });
export type Decision = z.infer<typeof Decision>;
