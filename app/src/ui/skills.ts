import { useMemo } from "react";
import { createMarket } from "../core/skills/market";
import { visibleToBot } from "../core/skills/packs";
import { createPulledSkills } from "../core/skills/pulled";
import { createSampleSkills } from "../core/skills/sample";
import { createSkills } from "../core/skills/store";
import { useStore } from "../lib/store";
import { isNative, shell, troubleOf } from "../native/bridge";
import { sayHomeIsTooOld } from "../native/home-apps";

const service = isNative ? { ...shell, setObsidianSkills: (installed: boolean) => shell.setObsidianSkills(installed).catch(sayHomeIsTooOld) } : createSampleSkills();

export const skills = createSkills(service, troubleOf);
export const market = createMarket(service, troubleOf, skills.load);
export const useMarket = () => useStore(market, (state) => state);
export const pulledSkills = createPulledSkills(service, troubleOf, skills.load);

export const useSkills = () => useStore(skills, (state) => state);
export const usePulledSkills = () => useStore(pulledSkills, (state) => state);

export function useBotSkills(botId: string) {
  const state = useSkills();
  const { list } = state;
  const scoped = useMemo(() => list && { ...list, skills: visibleToBot(list.skills, botId) }, [list, botId]);
  return { ...state, list: scoped };
}
