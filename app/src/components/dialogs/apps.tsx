import type { SkillSummary } from "../../core/skills/types";
import { openDialog } from "../../ui/overlay-state";
import { ConnectorsPage } from "../connectors/ConnectorsPage";

const show = (initial: "All" | "Skills", skill?: SkillSummary, onClose?: () => void) =>
  openDialog({ ...(onClose && { onClose }), className: "dialog-wide dialog-apps", label: "Apps", body: <ConnectorsPage initial={initial} skill={skill} /> });

export const connectApps = (onClose: () => void) => show("All", undefined, onClose);
export const openApps = () => show("All");
export const openSkills = (skill?: SkillSummary) => show("Skills", skill);
