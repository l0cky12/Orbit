import type { DecisionTarget } from '../decision-inbox.js';

export type GoalSource = { kind: 'chat' | 'routine'; id: string };
export type GoalDraft = { source: GoalSource; outcome: string; nextStep: string; trigger: string };
export type Goal = GoalDraft & { id: string; owner: string; closedAt: string | null };

export type GoalReference =
  | { kind: 'session'; sessionId: string; turnId: string | null }
  | { kind: 'page'; id: string; version: number; stale: boolean }
  | DecisionTarget;

export type GoalActivity = {
  id: string;
  kind: 'check' | 'handoff' | 'evidence' | 'decision';
  at: string;
  title: string;
  reference: GoalReference;
};

export type GoalDetail = {
  goal: Goal;
  sourceTitle: string | null;
  unavailableSources: number;
  schedule: { paused: boolean; nextRunAt: string | null } | null;
  lastChange: GoalActivity | null;
  evidence: GoalActivity | null;
  timeline: GoalActivity[];
  pending: GoalActivity[];
  suggestion: { action: string; reason: string; source: GoalActivity } | null;
};
