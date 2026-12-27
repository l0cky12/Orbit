import { createStore } from "../../lib/store";
import type { SkillList, SkillService, SkillText } from "./types";

interface Skills {
  readonly list: SkillList | null;
  readonly changingObsidian?: boolean;
  readonly loading: boolean;
  readonly trouble: string | null;
}

export function createSkills(service: SkillService, troubleOf: (error: unknown) => string) {
  const store = createStore<Skills>({ list: null, loading: false, trouble: null });
  let latest = 0;

  /** Only the answer to the last request counts, because an earlier one can miss a change. */
  async function load() {
    const request = ++latest;
    store.set({ loading: true });
    const answer = await service.listSkills().then(
      (list) => ({ list, trouble: null }),
      (error: unknown) => ({ trouble: troubleOf(error) }),
    );
    if (request === latest) store.set({ ...answer, loading: false });
  }

  async function changing<T>(change: Promise<T>) {
    const result = await change;
    await load();
    return result;
  }

  return {
    ...store,
    load,
    async setObsidian(installed: boolean) {
      if (store.get().changingObsidian) return;
      store.set({ changingObsidian: true, trouble: null });
      try {
        await changing(service.setObsidianSkills(installed));
      } catch (error) {
        store.set({ trouble: troubleOf(error) });
      } finally {
        store.set({ changingObsidian: false });
      }
    },
    read: (slug: string) => service.loadSkill(slug),
    create: (slug: string, text: SkillText) => changing(service.createSkill(slug, text)),
    save: (slug: string, text: SkillText) => changing(service.saveSkill(slug, text)),
    remove: (slug: string) => changing(service.deleteSkill(slug)),
  };
}
