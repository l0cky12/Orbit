import { freshBot } from "../core/mock";
import type { Selection } from "../core/providers/types";
import { parseBot } from "../core/saved";
import type { Bot } from "../core/types";
import { createStore } from "../lib/store";
import { troubleOf, type Shell } from "./bridge";
import { instructionsOf } from "./core";

export type HomeStatus =
  /** `cloudUrl` is the managed Skydocked Cloud address of this build. Builds without one let the person enter an address. */
  | { kind: "local"; cloudUrl?: string }
  | { kind: "home"; server: string; account: { id: string; email: string } };

/** The managed address and its domain, or nothing when this build has none or the address is not a web address. */
export function managedCloud(status: { readonly kind: string; readonly cloudUrl?: unknown }): { address: string; domain: string } | undefined {
  if (status.kind !== "local" || typeof status.cloudUrl !== "string") return undefined;
  try {
    const { protocol, host, origin } = new URL(status.cloudUrl.trim());
    return (protocol === "https:" || protocol === "http:") && host ? { address: origin, domain: host } : undefined;
  } catch {
    return undefined;
  }
}

export const domainOf = (address: string): string => {
  try {
    return new URL(address).host || address;
  } catch {
    return address;
  }
};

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
  remote?: boolean;
  move: boolean;
  bots: readonly ProfileBot[];
}

// Only these preferences travel with a bot. In particular, a chat preview, a
// routine event, or a change to a device permission must never cause a PUT.
export function profileOf(bot: Bot): ProfileBot {
  const { id, name, shape, color, about, language, voice, tasks, suggestions, instructions, selection, primary, shared, hidden, pinned, section } = bot;
  const profile: Bot = {
    id, name, shape, color, about, language, voice, tasks, suggestions, preview: "", routines: [], computer: { state: "asleep" },
    ...(bot.photo && { photo: bot.photo }),
    ...(bot.templateId && { templateId: bot.templateId }),
    ...(instructions && { instructions }), ...(selection && { selection }), ...(primary && { primary }), ...(shared && { shared }),
    ...(hidden && { hidden }), ...(pinned && { pinned }), ...(section && { section }),
  };
  return { id, name, instructions: instructionsOf(profile), selection: selection ?? null, profile };
}

function botsOf({ revision, bots, byBot }: Profile): readonly Bot[] {
  if (!Number.isSafeInteger(revision) || revision < 0 || bots.some(({ id }) => !id || !Object.hasOwn(byBot, id))) {
    throw new Error("Skydocked Home returned an incomplete list of bots.");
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

/** `unsent` is a device copy from before a restart, which Skydocked has not tried to save yet. */
type State = "loading" | "saved" | "pending" | "offline" | "unsent" | "conflict";
interface SyncStatus {
  readonly state: State;
  readonly error: string;
  /** Bot changes that exist on this device and not in Skydocked Home. */
  readonly unsaved: boolean;
}

/** What to tell the person about their bots. It never says a change saved before Skydocked Home confirmed it. */
export function syncWords({ state, error, unsaved }: SyncStatus): { label: string; note: string } {
  const kept = "Your bot changes are kept on this device.";
  switch (state) {
    case "loading":
      return { label: "Checking Skydocked Home…", note: unsaved ? kept : "" };
    case "pending":
      return { label: "Saving bot changes…", note: "They are not in Skydocked Home until this finishes." };
    case "saved":
      return { label: "Bots saved to Skydocked Home", note: "" };
    case "unsent":
      return {
        label: "Bot changes have not saved to Skydocked Home",
        note: "Skydocked kept them on this device since it last closed. Save them, or reload the saved bots to discard them.",
      };
    case "conflict":
      return {
        label: "Bots changed on another device",
        note: unsaved ? "Your changes on this device have not saved. Reload the saved bots to discard them." : "",
      };
    case "offline":
      return unsaved
        ? { label: "Bot changes are only on this device", note: `${error ? error + " " : ""}They have not saved to Skydocked Home.`.trim() }
        : { label: "Skydocked Home is offline", note: error };
  }
}

/** Count the device copy until Home can tell us which bots still exist. */
export const draftsOnDevice = (drafts: Readonly<Record<string, string>>, bots?: readonly { id: string }[]): number =>
  (bots ? bots.map(({ id }) => drafts[id] ?? "") : Object.values(drafts)).filter((text) => text.trim() !== "").length;

type HomeApi = Pick<Shell, "homeProfile" | "homeRevision" | "saveHomeProfile" | "chatFollowUps">;
const changedElsewhere = /changed on another device/i;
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
  const status = createStore<SyncStatus>({ state: "loading", error: "", unsaved: draft !== undefined });
  let current: Profile | undefined;
  let baseline = "";
  let local = snapshot([]);
  let draftBase = draft?.revision;
  let busy = false;
  const dirty = () => current !== undefined && local.text !== baseline;
  // Before the first read, a copy restored from the last session is the only place those changes exist.
  const held = () => dirty() || draft !== undefined;
  const show = (patch: Partial<Pick<SyncStatus, "state" | "error">>) => status.set({ ...patch, unsaved: held() });
  const failed = (error: unknown) => {
    const message = troubleOf(error);
    show({ state: changedElsewhere.test(message) ? "conflict" : "offline", error: message });
  };

  async function write() {
    if (!current || busy || !dirty() || status.get().state === "conflict") return;
    busy = true;
    show({ state: "pending", error: "" });
    try {
      while (dirty()) {
        const sent = local;
        current = await api.saveHomeProfile(draftBase ?? current.revision, sent.profiles);
        draftBase = undefined;
        baseline = sent.text;
        saved();
      }
      show({ state: "saved" });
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
        show({ state: "saved", error: "" });
        return;
      }
      if (previous !== local) throw new Error("Bots changed on another device.");
      show({ state: "loading", error: "" });
      // A sign-in must leave an empty workspace eligible for a move from another installation.
      const profile = await api.homeProfile();
      const remote = botsOf(profile);
      if (previous !== local) throw new Error("Bots changed on another device.");
      const replaced = remote.filter(({ id }) => current && current.byBot[id] !== profile.byBot[id]).map(({ id }) => id);
      current = profile;
      const shown = discard ? remote : draft?.bots ?? remote;
      local = snapshot(shown);
      baseline = shown === remote ? local.text : snapshot(remote).text;
      draft = undefined;
      if (!dirty()) draftBase = undefined;
      apply(shown, replaced);
      if (draftBase !== undefined && dirty()) {
        if (draftBase !== current.revision) throw new Error("Bots changed on another device.");
        show({ state: "unsent", error: "" });
      } else show({ state: "saved", error: "" });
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
      if (status.get().state === "saved") show({ state: "offline", error });
    },
    loaded: () => current !== undefined,
    empty: () => current?.revision === 0 && current.bots.length === 0,
    knows: (id: string) => !!current && Object.hasOwn(current.byBot, id),
    // A rejected profile write must leave the chat reachable. Send the removal
    // first, then apply it locally without overwriting edits made while waiting.
    async removeBot(id: string, remove: () => void) {
      if (busy) throw new Error("Skydocked is syncing your Bots. Wait for it to finish, then try again.");
      if (!current || dirty()) throw new Error("Save or reload your Bot changes before removing this Bot.");
      const remaining = local.profiles.filter((bot) => bot.id !== id);
      busy = true;
      show({ state: "pending", error: "" });
      try {
        current = await api.saveHomeProfile(current.revision, remaining);
        baseline = JSON.stringify(remaining);
        remove();
        saved();
        show({ state: "saved" });
      } catch (error) {
        // Home can refuse a busy Bot with the same 409 as a stale profile.
        const message = troubleOf(error);
        const refused = changedElsewhere.test(message) || /queued messages/i.test(message);
        const revision = refused ? await api.homeRevision().catch((reason: unknown) => {
          failed(reason);
          throw reason;
        }) : null;
        if (revision === current.revision) {
          const queue = await api.chatFollowUps(id, { kind: "read" }).catch(() => null);
          show({ state: "saved" });
          if (queue?.messages.length) throw Object.assign(new Error(id), { kind: "queued" });
          if (changedElsewhere.test(message)) throw new Error("Finish or stop this Bot’s current work and remove any routines before trying again.");
          throw error;
        }
        failed(error);
        throw error;
      } finally {
        busy = false;
        if (dirty() && status.get().state === "saved") void write();
      }
    },
    draftRevision: () => dirty() ? draftBase ?? current?.revision : undefined,
    edit(bots: readonly Bot[]) {
      if (!current) return;
      const next = snapshot(bots);
      if (next.text === local.text) return;
      local = next;
      if (status.get().state === "saved") void write();
      else show({});
    },
    retry: () => dirty() ? write() : refresh(),
  };
}
