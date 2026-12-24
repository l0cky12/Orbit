import type { SavedWorld } from "./saved";
import { apps, voices } from "./sample";
import type { Bot } from "./types";

export const CHIEF_OF_STAFF: Bot = {
  id: "chief-of-staff", name: "Chief of Staff", shape: "crest", color: "blue", primary: true,
  preview: "", about: "Gets to know you, helps you plan and answers questions.",
  routines: [], tasks: [], suggestions: [{ icon: "clock", label: "Create a routine" }], computer: { state: "asleep" },
  voice: { name: voices[0].name, speed: 1 }, language: "Auto-detect",
};

export const appsOff = () => apps.map((app) => ({ ...app, on: false }));

/** What a new Orbit starts with. */
export const freshWorld = (): SavedWorld => ({ bots: [CHIEF_OF_STAFF], conversations: {}, library: {}, apps: appsOff() });
