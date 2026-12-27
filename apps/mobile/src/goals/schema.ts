import { z } from 'zod';
import { DecisionTarget } from '../decisions/schema';

const Text = z.string();
const Source = z.object({ kind: z.enum(['chat', 'routine']), id: Text });
export const Goal = z.object({ id: Text, owner: Text, source: Source, outcome: Text, nextStep: Text, trigger: Text, closedAt: Text.nullable() });
export const Goals = z.object({ goals: z.array(Goal) });
const Reference = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('session'), sessionId: Text, turnId: Text.nullable() }),
  z.object({ kind: z.literal('page'), id: Text, version: z.number().int().positive(), stale: z.boolean() }),
  DecisionTarget,
]);
const Activity = z.object({ id: Text, kind: z.enum(['check', 'handoff', 'evidence', 'decision']), at: Text, title: Text, reference: Reference });
export const GoalDetail = z.object({
  goal: Goal, sourceTitle: Text.nullable(), unavailableSources: z.number().int().nonnegative(),
  schedule: z.object({ paused: z.boolean(), nextRunAt: Text.nullable() }).nullable(),
  lastChange: Activity.nullable(), evidence: Activity.nullable(), timeline: z.array(Activity), pending: z.array(Activity),
  suggestion: z.object({ action: Text, reason: Text, source: Activity }).nullable(),
});

export type Goal = z.infer<typeof Goal>;
export type GoalDraft = Pick<Goal, 'source' | 'outcome' | 'nextStep' | 'trigger'>;
export type GoalReference = z.infer<typeof Reference>;
export type GoalActivity = z.infer<typeof Activity>;
