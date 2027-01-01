import { selectClient, shell } from "../../native/bridge";
import { agentdRules, sharedSampleRules, type RulesClient } from "./tool-rules";

export const client = selectClient<RulesClient>(
  { list: shell.listToolRules, set: shell.setToolRule, exportHistory: shell.exportApprovals, getPermissions: shell.getPermissions, setPermissions: shell.setPermissions },
  sharedSampleRules,
  agentdRules,
);
