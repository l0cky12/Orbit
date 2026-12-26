import type { NewSlackWorkspace, SlackOverview, SlackTriggerChange, SlackTriggerDraft } from "../../../core/slack/types";
import { isNative, shell } from "../../../native/bridge";
import { agentdCall } from "../../../native/agentd-call";
import { isSimulated } from "../client";
import { sampleSlack } from "./sample";

export interface SlackClient {
  overview(): Promise<SlackOverview>;
  connect(workspace: NewSlackWorkspace): Promise<unknown>;
  remove(workspace: string): Promise<unknown>;
  setDelivery(workspace: string, channels: readonly string[]): Promise<unknown>;
  addTrigger(trigger: SlackTriggerDraft): Promise<unknown>;
  updateTrigger(id: string, change: SlackTriggerChange): Promise<unknown>;
  removeTrigger(id: string): Promise<unknown>;
}

const desktopSlack: SlackClient = {
  overview: shell.slackOverview,
  connect: shell.connectSlack,
  remove: shell.removeSlackWorkspace,
  setDelivery: shell.setSlackDelivery,
  addTrigger: shell.addSlackTrigger,
  updateTrigger: shell.updateSlackTrigger,
  removeTrigger: shell.removeSlackTrigger,
};

export function agentdSlack(send?: typeof fetch): SlackClient {
  const call = agentdCall("/v1/slack", send);
  const at = encodeURIComponent;
  return {
    overview: () => call("GET", ""),
    connect: (workspace) => call("POST", "/workspaces", workspace),
    remove: (workspace) => call("DELETE", `/workspaces/${at(workspace)}`),
    setDelivery: (workspace, channels) => call("PUT", `/workspaces/${at(workspace)}/delivery`, { channels }),
    addTrigger: (trigger) => call("POST", "/triggers", trigger),
    updateTrigger: (id, change) => call("PATCH", `/triggers/${at(id)}`, change),
    removeTrigger: (id) => call("DELETE", `/triggers/${at(id)}`),
  };
}

function chooseSlack(): SlackClient {
  if (isNative) return desktopSlack;
  return isSimulated ? sampleSlack() : agentdSlack();
}

export const slack = chooseSlack();
