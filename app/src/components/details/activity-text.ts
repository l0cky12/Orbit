import type { Entry } from "../../core/activity";
import type { ApprovalItem, ToolItem } from "../../core/types";
import type { IconName } from "../../lib/icon-paths";
import { outcomeLabels } from "../routines/outcome-labels";

const approvalLabels: Readonly<Record<ApprovalItem["state"], string>> = {
  open: outcomeLabels.waiting_approval,
  processing: "Sending your answer",
  allowed: "Allowed",
  denied: "Denied",
  stopped: "Stopped",
};

const toolOutcome = ({ state, steps, took }: ToolItem) =>
  state === "done" ? (took ?? "Done") : steps.some(({ active }) => active) ? "Running" : "Waiting";

export function describe(entry: Entry): { icon: IconName; title: string; outcome: string } {
  switch (entry.kind) {
    case "run":
      return { icon: "clock", title: entry.routine.title, outcome: outcomeLabels[entry.run.outcome] };
    case "tool":
      return { icon: entry.item.app, title: entry.item.title, outcome: toolOutcome(entry.item) };
    case "approval":
      return { icon: "shield", title: entry.item.title, outcome: approvalLabels[entry.item.state] };
  }
}

export const placeOf = (entry: Entry) =>
  entry.kind === "run" ? "Routine run" : entry.routine ? `In ${entry.routine.title}` : "In chat";

/** What a row says about an entry, apart from the time. */
export function textOf(entry: Entry): string {
  const { title, outcome } = describe(entry);
  return [title, outcome, placeOf(entry)].join("\n");
}
