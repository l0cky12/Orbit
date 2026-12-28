import type { SkillSummary } from "../../core/skills/types";
import { openDialog } from "../../ui/overlay-state";
import { ConnectorsPage } from "../connectors/ConnectorsPage";

const show = (initial: "All" | "Skills", skill?: SkillSummary) =>
  openDialog({ className: "dialog-wide dialog-apps", label: "Connect apps", body: <ConnectorsPage initial={initial} skill={skill} /> });

export const openApps = () => show("All");
export const openSkills = (skill?: SkillSummary) => show("Skills", skill);
