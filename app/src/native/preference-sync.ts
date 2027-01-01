import { flag, number, object, oneOf, text } from "../lib/parse";
import { createStore } from "../lib/store";
import { ACCENTS, DENSITIES, THEMES, type View } from "../ui/state";

export type Appearance = Pick<View, "theme"> & Pick<View["prefs"], "accent" | "density" | "spelling" | "wordWrap" | "modifierSend">;
export interface Snapshot { revision: number; appearance: Appearance | null }
export interface Enrollment { session: string; key: string; email: string; server: string }

const fields = ["theme", "density", "accent", "spelling", "wordWrap", "modifierSend"] as const;
const parseAppearance = object<Appearance>({
  theme: oneOf(THEMES), density: oneOf(DENSITIES), accent: oneOf(ACCENTS), spelling: flag, wordWrap: flag, modifierSend: flag,
}, {});
const parseSnapshot = object<Snapshot>({ revision: number, appearance: (input) => input === null ? null : parseAppearance(input) }, {});
const parseCheckpoint = object<{ owner: string; snapshot: Snapshot }>({ owner: text, snapshot: parseSnapshot }, {});
const same = (a: Appearance | null, b: Appearance | null) => fields.every((key) => a?.[key] === b?.[key]);

export function appearanceOf({ theme, prefs }: View): Appearance {
  const { density, accent, spelling, wordWrap, modifierSend } = prefs;
  return { theme, density, accent, spelling, wordWrap, modifierSend };
}

type Choice = "remote" | "local";
type Phase = "disconnected" | "syncing" | "current" | "offline" | "pending" | "conflict" | "expired" | "unsupported" | "deleted" | "confirm" | "storage";
interface Comparison { local: Appearance; remote: Snapshot }
interface Status { account: Enrollment | null; phase: Phase; comparison: Comparison | null }

function reconcile(base: Appearance | null, local: Appearance, remote: Appearance, choice?: Choice) {
  const conflicts: string[] = [];
  function field<K extends keyof Appearance>(key: K): Appearance[K] {
    if (local[key] === remote[key] || remote[key] === base?.[key]) return local[key];
    if (local[key] === base?.[key]) return remote[key];
    conflicts.push(key);
    return choice === "remote" ? remote[key] : local[key];
  }
  const merged = {
    theme: field("theme"), accent: field("accent"), density: field("density"),
    spelling: field("spelling"), wordWrap: field("wordWrap"), modifierSend: field("modifierSend"),
  };
  return { merged, conflicts };
}

interface Device {
  api: {
    syncStatus(): Promise<Enrollment | null>;
    sync(session: string, snapshot?: Snapshot): Promise<unknown>;
    disconnectSync(session: string): Promise<void>;
  };
  read(): Appearance;
  apply(value: Appearance): void;
  save(): Promise<boolean>;
  checkpoint(key: string): string | null;
  persist(key: string, value: string): Promise<boolean>;
}

// A single durable checkpoint also tells us whether local changes belong to a
// different account. Never infer consent to publish that account's settings.
const KEY = "home-preferences";
export function preferenceSync(device: Device) {
  const status = createStore<Status>({ account: null, phase: "disconnected", comparison: null });
  let generation = 0;
  let running = false;
  async function refresh(choice?: Choice) {
    const { account, comparison } = status.get();
    if (!account || running) return;
    const epoch = generation;
    running = true;
    let dirty = false;
    try {
      const raw = device.checkpoint(KEY);
      const previous = raw ? parseCheckpoint(JSON.parse(raw)) : null;
      const switched = previous !== null && previous.owner !== account.key;
      const base = switched ? null : previous?.snapshot ?? null;
      dirty = !!base && !same(base.appearance, device.read());
      if (choice || status.get().phase !== "current" || dirty) status.set({ phase: "syncing" });
      const remote = parseSnapshot(await device.api.sync(account.session));
      if (generation !== epoch) return;
      const local = device.read();
      if (!Number.isSafeInteger(remote.revision) || remote.revision < (base?.revision ?? 0)
          || (remote.revision === base?.revision && !same(remote.appearance, base.appearance))) throw "unsupported";
      const decision = comparison && comparison.remote.revision === remote.revision
          && same(comparison.remote.appearance, remote.appearance) && same(comparison.local, local) ? choice : undefined;
      const compare = (phase: Phase) => status.set({ phase, comparison: { local, remote } });
      if (!remote.appearance && decision !== "local") {
        if (remote.revision > 0) return compare("deleted");
        if (switched) return compare("confirm");
      }
      const { merged, conflicts } = remote.appearance
        ? reconcile(base?.appearance ?? null, local, remote.appearance, decision)
        : { merged: local, conflicts: [] };
      if (conflicts.length && !decision) return compare("conflict");
      let agreed = remote;
      if (!same(merged, remote.appearance)) {
        dirty = true;
        if (!await device.save()) throw "storage";
        if (generation !== epoch) return;
        if (!same(local, device.read())) return status.set({ phase: "pending" });
        agreed = parseSnapshot(await device.api.sync(account.session, { revision: remote.revision, appearance: merged }));
        if (!same(agreed.appearance, merged) || agreed.revision !== remote.revision + 1) throw "unsupported";
      }
      if (generation !== epoch) return;
      // Never overwrite a local edit made while a write was in flight.
      if (!same(local, device.read())) return status.set({ phase: "pending" });
      if (!same(merged, local)) device.apply(merged);
      const next = JSON.stringify({ owner: account.key, snapshot: agreed });
      if (next !== raw) {
        if (!await device.save()) throw "storage";
        if (generation !== epoch) return;
        if (!await device.persist(KEY, next)) throw "storage";
      }
      if (generation === epoch) status.set({ phase: same(device.read(), merged) ? "current" : "pending", comparison: null });
    } catch (error) {
      if (generation !== epoch) return;
      const phase = error === "expired" || error === "unsupported" || error === "storage" ? error
        : error === "offline" ? dirty ? "pending" : "offline" : error === "conflict" ? "pending" : "storage";
      status.set({ phase, comparison: null });
    } finally {
      if (generation === epoch) running = false;
    }
  }
  async function connect() {
    const epoch = ++generation;
    running = false;
    try {
      const account = await device.api.syncStatus();
      if (epoch !== generation) return;
      status.set({ account, phase: account ? "syncing" : "disconnected", comparison: null });
      await refresh();
    } catch {
      if (epoch === generation) status.set({ account: null, phase: "storage", comparison: null });
    }
  }
  async function disconnect() {
    const { account } = status.get();
    if (!account) return;
    generation++;
    status.set({ account: null, phase: "disconnected", comparison: null });
    try {
      await device.api.disconnectSync(account.session);
    } catch (error) {
      await connect();
      throw error;
    }
  }
  return { status, connect, refresh: () => refresh(), resolve: (choice: Choice) => refresh(choice), disconnect };
}
