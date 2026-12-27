import { CHIEF_OF_STAFF } from "../core/fresh";
import { freshBot } from "../core/mock";
import type { Selection } from "../core/providers/types";
import { parseBot } from "../core/saved";
import type { Bot } from "../core/types";
import { createStore } from "../lib/store";
import { troubleOf, type Shell } from "./bridge";
import { instructionsOf } from "./core";

export type HomeStatus =
  | { kind: "local" }
  | { kind: "home"; server: string; account: { id: string; email: string } };

export interface ProfileBot {
  id: string;
  name: string;
  instructions: string;
  selection: Selection | null;
  profile: Bot | null;
  sessionId?: string;
}

export interface Profile {
  revision: number;
  bots: readonly ProfileBot[];
  byBot: Readonly<Record<string, string>>;
  botByRoutine: Readonly<Record<string, string>>;
}

export interface LoginDetails {
  server: string;
  email: string;
  password: string;
  move: boolean;
  bots: readonly ProfileBot[];
}

// Only these preferences travel with a bot. In particular, a chat preview, a
// routine event, or a change to a device permission must never cause a PUT.
export function profileOf(bot: Bot): ProfileBot {
  const { id, name, shape, color, about, language, voice, tasks, suggestions, instructions, selection, primary, shared, hidden, pinned, section } = bot;
  const profile: Bot = {
    id, name, shape, color, about, language, voice, tasks, suggestions, preview: "", routines: [], computer: { state: "asleep" },
    ...(instructions && { instructions }), ...(selection && { selection }), ...(primary && { primary }), ...(shared && { shared }),
    ...(hidden && { hidden }), ...(pinned && { pinned }), ...(section && { section }),
  };
  return { id, name, instructions: instructionsOf(profile), selection: selection ?? null, profile };
}

function botsOf({ revision, bots, byBot }: Profile): readonly Bot[] {
  if (!Number.isSafeInteger(revision) || revision < 0 || bots.some(({ id }) => !id || !Object.hasOwn(byBot, id))) {
    throw new Error("Orbit Home returned an incomplete list of bots.");
  }
  return bots.map(({ id, name, instructions, selection, profile }) => {
    if (!profile) {
      const fallback = freshBot(id, { name, color: "blue", shape: "pebble" });
      const prefix = instructionsOf(fallback);
      const raw = instructions === prefix ? "" : instructions.startsWith(prefix + "\n\n") ? instructions.slice(prefix.length + 2) : instructions;
      return parseBot({ ...fallback, instructions: raw, selection: selection ?? undefined });
    }
    return parseBot({ ...profile, id, name, selection: selection ?? undefined });
  });
}

type State = "loading" | "saved" | "pending" | "offline" | "conflict";
type HomeApi = Pick<Shell, "homeProfile" | "homeRevision" | "saveHomeProfile">;
function snapshot(bots: readonly Bot[]) {
  const profiles = bots.map(profileOf);
  return { profiles, text: JSON.stringify(profiles) };
}

export function createHomeSync(
  api: HomeApi,
  apply: (bots: readonly Bot[], replaced: string[]) => void,
  saved: () => void,
  draft?: { revision: number; bots: readonly Bot[] },
) {
  const status = createStore<{ state: State; error: string }>({ state: "loading", error: "" });
  let current: Profile | undefined;
  let baseline = "";
  let local = snapshot([]);
  let draftBase = draft?.revision;
  let busy = false;
  const dirty = () => current !== undefined && local.text !== baseline;
  const failed = (error: unknown) => {
    const message = troubleOf(error);
    status.set({ state: /changed on another device/i.test(message) ? "conflict" : "offline", error: message });
  };

  async function write() {
    if (!current || busy || !dirty() || status.get().state === "conflict") return;
    busy = true;
    status.set({ state: "pending", error: "" });
    try {
      while (dirty()) {
        const sent = local;
        current = await api.saveHomeProfile(draftBase ?? current.revision, sent.profiles);
        draftBase = undefined;
        baseline = sent.text;
        saved();
      }
      status.set({ state: "saved" });
    } catch (error) {
      failed(error);
    } finally {
      busy = false;
    }
  }

  // A read installs session mappings in the shell. Check the revision first,
  // so a focus event never switches sessions underneath a local edit.
  async function refresh(discard = false) {
    if (busy || (dirty() && !discard)) return;
    busy = true;
    const previous = local;
    try {
      if (current && !discard && await api.homeRevision() === current.revision) {
        status.set({ state: "saved", error: "" });
        return;
      }
      if (previous !== local) throw new Error("Bots changed on another device.");
      status.set({ state: "loading", error: "" });
      let profile = await api.homeProfile();
      if (profile.revision === 0 && profile.bots.length === 0 && !draft) {
        profile = await api.saveHomeProfile(0, [profileOf(CHIEF_OF_STAFF)]);
      }
      const remote = botsOf(profile);
      if (previous !== local) throw new Error("Bots changed on another device.");
      const replaced = remote.filter(({ id }) => current && current.byBot[id] !== profile.byBot[id]).map(({ id }) => id);
      current = profile;
      const shown = draft?.bots ?? remote;
      local = snapshot(shown);
      baseline = draft ? snapshot(remote).text : local.text;
      draft = undefined;
      if (discard || !dirty()) draftBase = undefined;
      apply(shown, replaced);
      if (draftBase !== undefined && dirty()) {
        if (draftBase !== current.revision) throw new Error("Bots changed on another device.");
        status.set({ state: "offline", error: "This device has bot edits that Orbit Home has not saved." });
      } else status.set({ state: "saved" });
    } catch (error) {
      failed(error);
    } finally {
      busy = false;
      if (status.get().state === "saved" && dirty()) void write();
    }
  }

  return {
    status, refresh,
    offline(error: string) {
      if (status.get().state === "saved") status.set({ state: "offline", error });
    },
    loaded: () => current !== undefined,
    knows: (id: string) => !!current && Object.hasOwn(current.byBot, id),
    draftRevision: () => dirty() ? draftBase ?? current?.revision : undefined,
    edit(bots: readonly Bot[]) {
      if (!current) return;
      const next = snapshot(bots);
      if (next.text === local.text) return;
      local = next;
      if (status.get().state === "saved") void write();
      else if (status.get().state === "offline") status.set({ state: "offline" });
    },
    retry: () => dirty() ? write() : refresh(),
  };
}
