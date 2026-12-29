import type { DaemonClient } from '../api/client';
import type { Routine, RoutineDraft } from '../api/schema';
import { newSchedule, scheduleDraftOf, writeSchedule, type ScheduleDraft } from './schedule-draft';

export type Draft = { startPaused?: boolean; botId?: string; title: string; prompt: string; when: ScheduleDraft; changeAlerts: boolean };

export function draftOf(routine: Routine | null): Draft {
  const timed = routine && routine.schedule.kind !== 'event' ? routine.schedule : newSchedule();
  return { title: routine?.title ?? '', prompt: routine?.prompt ?? '', when: scheduleDraftOf(timed), changeAlerts: routine?.changeAlerts ?? false };
}

export function isScheduleChanged(when: ScheduleDraft, routine: Routine | null): boolean {
  return JSON.stringify(writeSchedule(when)) !== JSON.stringify(writeSchedule(draftOf(routine).when));
}

export function isChanged(draft: Draft, routine: Routine | null): boolean {
  const saved = draftOf(routine);
  return !!draft.startPaused || !!draft.botId || draft.title.trim() !== saved.title.trim() || draft.prompt.trim() !== saved.prompt.trim() || draft.changeAlerts !== saved.changeAlerts || isScheduleChanged(draft.when, routine);
}

export const isComplete = ({ title, prompt }: Draft): boolean => title.trim() !== '' && prompt.trim() !== '';

/** An edit sends only what changed, because agentd plans the next run again for a new schedule. */
function changesOf({ title, prompt, when, changeAlerts }: Draft, schedule: RoutineDraft['schedule'], routine: Routine): Partial<RoutineDraft> {
  return {
    ...(title.trim() !== routine.title.trim() && { title: title.trim() }),
    ...(prompt.trim() !== routine.prompt.trim() && { prompt: prompt.trim() }),
    ...(isScheduleChanged(when, routine) && { schedule }),
    ...(changeAlerts !== (routine.changeAlerts ?? false) && { changeAlerts }),
  };
}

export async function saveDraft(client: Pick<DaemonClient, 'createRoutine' | 'updateRoutine'>, draft: Draft, routine: Routine | null): Promise<Routine> {
  const written = writeSchedule(draft.when);
  if ('problem' in written) throw new Error(written.problem);
  const { schedule } = written;
  if (routine) return client.updateRoutine(routine.id, { ...changesOf(draft, schedule, routine), ...(routine.updatedAt && { baseUpdatedAt: routine.updatedAt }) });
  return client.createRoutine({ title: draft.title.trim(), prompt: draft.prompt.trim(), schedule, ...(draft.startPaused && { paused: true }), ...(draft.botId && { botId: draft.botId }), ...(draft.changeAlerts && { changeAlerts: true }) });
}
