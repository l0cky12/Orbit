import { createSampleSkills } from "../core/skills/sample";
import { createSkills } from "../core/skills/store";
import { useStore } from "../lib/store";
import { isNative, shell, troubleOf } from "../native/bridge";

export const skills = createSkills(isNative ? shell : createSampleSkills(), troubleOf);

export const useSkills = () => useStore(skills, (state) => state);
