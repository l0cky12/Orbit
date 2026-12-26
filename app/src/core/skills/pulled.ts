import { createStore } from "../../lib/store";
import type { PulledSkills, PulledSkillService, SkillDecision } from "./types";

interface Pulled {
  readonly list: PulledSkills | null;
  readonly loading: boolean;
  readonly trouble: string | null;
}

export const pendingIn = (list: PulledSkills | null) => list?.skills.filter(({ state }) => state === "pending") ?? [];

/** `onUsableChange` runs after each change that can give Bots a skill or take one away. */
export function createPulledSkills(service: PulledSkillService, troubleOf: (error: unknown) => string, onUsableChange: () => Promise<void>) {
  const store = createStore<Pulled>({ list: null, loading: false, trouble: null });
  let last: Promise<unknown> = Promise.resolve();
  let waiting = 0;

  /** Every answer is the whole list, so the requests go one at a time and the last answer is the newest. */
  function show(request: () => Promise<PulledSkills>): Promise<boolean> {
    waiting++;
    store.set({ loading: true });
    const shown = last.then(request).then(
      (list) => {
        store.set({ list, trouble: null, loading: --waiting > 0 });
        return true;
      },
      (error: unknown) => {
        store.set({ trouble: troubleOf(error), loading: --waiting > 0 });
        return false;
      },
    );
    last = shown;
    return shown;
  }

  async function changing(request: () => Promise<PulledSkills>) {
    const changed = await show(request);
    if (changed) await onUsableChange();
    return changed;
  }

  return {
    ...store,
    load: () => show(() => service.listPulledSkills()),
    refresh: () => changing(() => service.refreshPulledSkills()),
    read: (id: string) => service.loadPulledSkill(id),
    decide: (id: string, decision: SkillDecision) => changing(() => service.decidePulledSkill(id, decision)),
  };
}
