import type { DaemonClient } from '../api/client';
import type { Routine, RoutineDraft } from '../api/schema';
import { newSchedule, scheduleDraftOf, writeSchedule, type ScheduleDraft } from './schedule-draft';

export type Draft = { title: string; prompt: string; when: ScheduleDraft };

export const draftOf = (routine: Routine | null): Draft => ({ title: routine?.title ?? '', prompt: routine?.prompt ?? '', when: scheduleDraftOf(routine?.schedule ?? newSchedule()) });

/** Two drafts can ask for one schedule, such as every 2 hours and every 120 minutes. */
export function isScheduleChanged(when: ScheduleDraft, routine: Routine | null): boolean {
  return JSON.stringify(writeSchedule(when)) !== JSON.stringify(writeSchedule(draftOf(routine).when));
}

export function isChanged(draft: Draft, routine: Routine | null): boolean {
  const saved = draftOf(routine);
  return draft.title !== saved.title || draft.prompt !== saved.prompt || isScheduleChanged(draft.when, routine);
}

export const isComplete = ({ title, prompt }: Draft): boolean => title.trim() !== '' && prompt.trim() !== '';

/** An edit sends only what changed, because agentd plans the next run again for a new schedule. */
function changesOf({ title, prompt, when }: Draft, schedule: RoutineDraft['schedule'], routine: Routine): Partial<RoutineDraft> {
  return {
    ...(title.trim() !== routine.title && { title: title.trim() }),
    ...(prompt.trim() !== routine.prompt && { prompt: prompt.trim() }),
    ...(isScheduleChanged(when, routine) && { schedule }),
  };
}

export async function saveDraft(client: Pick<DaemonClient, 'createRoutine' | 'updateRoutine'>, draft: Draft, routine: Routine | null): Promise<Routine> {
  const written = writeSchedule(draft.when);
  if ('problem' in written) throw new Error(written.problem);
  const { schedule } = written;
  if (routine) return client.updateRoutine(routine.id, changesOf(draft, schedule, routine));
  return client.createRoutine({ title: draft.title.trim(), prompt: draft.prompt.trim(), schedule });
}
