import { freshBot } from "./mock";
import type { SavedWorld } from "./saved";
import { apps } from "./sample";
import type { Bot } from "./types";

// The shell allows this ID to reopen after Start over in Sessions::forget_all.
export const CHIEF_OF_STAFF: Bot = {
  ...freshBot("chief-of-staff", { name: "Chief of Staff", shape: "crest", color: "blue" }),
  primary: true,
  about: "Gets to know you, helps you plan and answers questions.",
};

export const appsOff = () => apps.map((app) => ({ ...app, on: false }));

export const freshWorld = (): SavedWorld => ({ bots: [CHIEF_OF_STAFF], conversations: {}, library: {}, apps: appsOff() });
