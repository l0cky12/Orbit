import { sharedSampleRules } from "../../dialogs/tool-rules";
import type { SlackOverview, SlackTrigger, SlackWorkspace } from "../../../core/slack/types";
import type { SlackClient } from "./client";

const teams = [
  { id: "T0ACME", name: "Acme", host: "acme.slack.com" },
  { id: "T0BETA", name: "Beta Labs", host: "beta-labs.slack.com" },
];
const routines = [
  { id: "00000000-0000-4000-8000-000000000001", title: "Triage support questions" },
  { id: "00000000-0000-4000-8000-000000000002", title: "Morning brief" },
];

/** Simulated like the rest of the browser build: no token leaves the form, and each new workspace is the next fictional one. */
export function sampleSlack(): SlackClient {
  let state: SlackOverview = { workspaces: [], triggers: [], routines, deliveryProblem: null };
  let serial = 0;
  const setWorkspaces = (workspaces: readonly SlackWorkspace[]) => (state = { ...state, workspaces });
  const setTriggers = (triggers: readonly SlackTrigger[]) => (state = { ...state, triggers });
  return {
    overview: async () => state,
    async connect({ mode }) {
      const team = teams.find(({ id }) => !state.workspaces.some((each) => each.id === id));
      if (!team) throw new Error("The simulated build has only two workspaces.");
      const isSocket = mode === "socket";
      setWorkspaces([
        ...state.workspaces,
        { ...team, mode, state: isSocket ? "connected" : "waiting", problem: null, lastEventAt: null, eventsPath: isSocket ? null : "/slack/events", deliverTo: [] },
      ]);
    },
    async remove(workspace) {
      setWorkspaces(state.workspaces.filter(({ id }) => id !== workspace));
      if (!state.workspaces.length) sharedSampleRules().clearGrants("orbit-slack");
      setTriggers(state.triggers.filter((trigger) => trigger.workspace !== workspace));
    },
    async setDelivery(workspace, channels) {
      const deliverTo = channels.map((name) => ({ id: name, name: name.replace(/^#/, "") }));
      setWorkspaces(state.workspaces.map((each) => (each.id === workspace ? { ...each, deliverTo } : each)));
    },
    async addTrigger(trigger) {
      setTriggers([...state.triggers, { ...trigger, id: `sample-${++serial}`, enabled: true, recent: [] }]);
    },
    async updateTrigger(id, change) {
      setTriggers(state.triggers.map((trigger) => (trigger.id === id ? { ...trigger, ...change } : trigger)));
    },
    async removeTrigger(id) {
      setTriggers(state.triggers.filter((trigger) => trigger.id !== id));
    },
  };
}
