import { flag, list, number, object, oneOf, text } from "../lib/parse";
import { createStore } from "../lib/store";
import { ACCENTS, DENSITIES, THEMES, type View } from "../ui/state";

export type Appearance = Pick<View, "theme"> & Pick<View["prefs"], "accent" | "density" | "spelling" | "wordWrap">;
export interface Snapshot { revision: number; appearance: Appearance | null }
export interface Enrollment { deviceId: string; session: string; key: string; email: string; server: string }

const fields = ["theme", "density", "accent", "spelling", "wordWrap"] as const;
const parseAppearance = object<Appearance>({
  theme: oneOf(THEMES), density: oneOf(DENSITIES), accent: oneOf(ACCENTS), spelling: flag, wordWrap: flag,
}, {});
const parseSnapshot = object<Snapshot>({ revision: number, appearance: (input) => input === null ? null : parseAppearance(input) }, {});
interface Attempt { revision: number; local: Appearance; merged: Appearance; awaitingUpload?: boolean; reviewed?: readonly (keyof Appearance)[] }
interface Checkpoint { owner: string; snapshot: Snapshot | null; attempt?: Attempt }
const parseCheckpoint = object<Checkpoint>({
  owner: text, snapshot: (value) => value === null ? null : parseSnapshot(value),
}, {
  attempt: object<Attempt>({ revision: number, local: parseAppearance, merged: parseAppearance }, { awaitingUpload: flag, reviewed: list(oneOf(fields)) }),
});
const same = (a: Appearance | null, b: Appearance | null) => fields.every((key) => a?.[key] === b?.[key]);

export function appearanceOf({ theme, prefs }: View): Appearance {
  const { density, accent, spelling, wordWrap } = prefs;
  return { theme, density, accent, spelling, wordWrap };
}

type Choice = "remote" | "local";
type Phase = "disconnected" | "syncing" | "current" | "offline" | "pending" | "conflict" | "expired" | "unsupported" | "deleted" | "restored" | "confirm" | "storage";
interface Comparison { local: Appearance; remote: Snapshot }
interface Status { account: Enrollment | null; phase: Phase; comparison: Comparison | null }

function reconcile(base: Appearance | null, local: Appearance, remote: Appearance, revision: number, choice?: Choice, attempt?: Attempt) {
  const conflicts: (keyof Appearance)[] = [];
  function field<K extends keyof Appearance>(key: K): Appearance[K] {
    if (local[key] === remote[key]) return local[key];
    // A rejected PUT leaves the original values on disk. A choice made
    // about those values must never authorize a different peer edit.
    if (attempt?.reviewed?.includes(key) && (remote[key] !== base?.[key] || local[key] !== attempt.local[key])) {
      conflicts.push(key);
      return choice === "remote" ? remote[key] : local[key];
    }
    if (attempt && local[key] === attempt.local[key] && attempt.merged[key] !== local[key]
        && attempt.merged[key] === base?.[key]) {
      // Before a PUT acknowledgement the download cannot have run. Once
      // application starts, the old value could also be a saved local undo.
      if (attempt.awaitingUpload) return remote[key];
      conflicts.push(key);
      return choice === "remote" ? remote[key] : local[key];
    }
    // A newer edit can equal the old base (e.g. undo during a PUT). If Home
    // reflects our attempted write, compare that edit with the sent value.
    if (attempt && local[key] !== attempt.local[key]) {
      if (remote[key] === attempt.merged[key]) return local[key];
    } else {
      // Two or more revisions can include our lost write and a later
      // undo by a peer. The current value alone cannot distinguish that
      // history from unrelated edits. Ask before replaying the change.
      const uncertain = attempt && revision > attempt.revision + 1 && remote[key] !== attempt.merged[key];
      if (!uncertain && remote[key] === base?.[key]) return local[key];
      if (local[key] === base?.[key]) return remote[key];
    }
    conflicts.push(key);
    return choice === "remote" ? remote[key] : local[key];
  }
  const merged = {
    theme: field("theme"), accent: field("accent"), density: field("density"),
    spelling: field("spelling"), wordWrap: field("wordWrap"),
  };
  return { merged, conflicts };
}

interface Device {
  api: {
    syncStatus(): Promise<Enrollment | null>;
    sync(session: string, snapshot?: Snapshot): Promise<unknown>;
    disconnectSync(session: string): Promise<void>;
  };
  missingSettings?: boolean;
  recovered?(): void;
  settled?(): Promise<boolean>;
  read(): Appearance;
  apply(value: Appearance): void;
  save(): Promise<boolean>;
  checkpoint(key: string): string | null;
  persist(key: string, value: string): Promise<boolean>;
}

// A single durable checkpoint also tells us whether local changes belong to a
// different account. Never infer consent to publish that account's settings.
export const PREFERENCE_CHECKPOINT = "home-preferences";
export function preferenceSync(device: Device) {
  const status = createStore<Status>({ account: null, phase: "disconnected", comparison: null });
  let generation = 0;
  let running = false;
  // Shell storage caches writes before they reach disk. Only use a confirmed
  // checkpoint, including after a failed save and a same-window reconnect.
  let durable: string | null | undefined;
  let recovery = device.missingSettings;
  async function record(value: Checkpoint) {
    const text = JSON.stringify(value);
    if (text === durable) return;
    if (!await device.persist(PREFERENCE_CHECKPOINT, text)) throw "storage";
    durable = text;
  }
  async function refresh(choice?: Choice, background = false) {
    const { account, comparison } = status.get();
    if (!account) return;
    if (running) {
      if (!background && status.get().phase === "current") status.set({ phase: "syncing" });
      return;
    }
    const epoch = generation;
    running = true;
    let dirty = false;
    try {
      if (durable === undefined) durable = device.checkpoint(PREFERENCE_CHECKPOINT);
      let previous: Checkpoint | null = null;
      if (durable != null) {
        try {
          previous = parseCheckpoint(JSON.parse(durable));
        } catch {
          const backup = PREFERENCE_CHECKPOINT + ".unreadable";
          let key = backup;
          for (let n = 1; device.checkpoint(key) != null; n++) key = backup + "-" + n;
          if (!await device.persist(key, durable)) throw "storage";
          if (generation !== epoch) return;
          previous = { owner: "", snapshot: null };
          await record(previous);
          if (generation !== epoch) return;
        }
      }
      if (recovery && previous) {
        // Missing settings are not a deliberate edit to defaults.
        previous = { ...previous, owner: "" };
        await record(previous);
        if (generation !== epoch) return;
      }
      if (recovery) device.recovered?.();
      recovery = false;
      const switched = previous !== null && previous.owner !== account.key;
      let base = switched ? null : previous?.snapshot ?? null;
      const attempt = switched ? undefined : previous?.attempt;
      dirty = !!attempt || (!!base && !same(base.appearance, device.read()));
      if (!background || status.get().phase !== "current" || dirty) status.set({ phase: "syncing" });
      const remote = parseSnapshot(await device.api.sync(account.session));
      if (generation !== epoch) return;
      const local = device.read();
      if (!Number.isSafeInteger(remote.revision) || remote.revision < 0) throw "unsupported";
      const restored = remote.revision < (attempt?.revision ?? base?.revision ?? 0)
        || (remote.revision === base?.revision && !same(remote.appearance, base.appearance));
      if (restored) base = null;
      const decision = comparison && comparison.remote.revision === remote.revision
          && same(comparison.remote.appearance, remote.appearance) && same(comparison.local, local) ? choice : undefined;
      const compare = (phase: Phase) => status.set({ phase, comparison: { local, remote } });
      if (restored && !decision) return compare("restored");
      if (!remote.appearance && decision !== "local") {
        if (remote.revision > 0) return compare("deleted");
        if (switched || !previous) return compare("confirm");
      }
      const { merged, conflicts } = remote.appearance
        ? reconcile(base?.appearance ?? null, local, remote.appearance, remote.revision, decision, restored ? undefined : attempt)
        : { merged: local, conflicts: [] };
      if (conflicts.length && !decision) return compare("conflict");
      let agreed = remote;
      const upload = !same(merged, remote.appearance);
      if (upload || !same(merged, local)) {
        if (upload) dirty = true;
        // A retry compares the current document with this exact local value.
        // Even a download must never journal an edit that exists only in RAM.
        if (!await device.save()) throw "storage";
        if (generation !== epoch) return;
        if (!same(local, device.read())) return status.set({ phase: "pending" });
        // Bind the device to this owner before publishing or adopting any
        // changed settings. A crash or a lost response leaves a replay point.
        const reviewed = fields.filter(key => conflicts.some(field => field === key) || (!restored && attempt?.reviewed?.includes(key)));
        await record({ owner: account.key, snapshot: remote, attempt: {
          revision: remote.revision, local, merged, awaitingUpload: upload, reviewed,
        } });
        if (generation !== epoch) return;
        if (!same(local, device.read())) return status.set({ phase: "pending" });
        if (upload) {
          agreed = parseSnapshot(await device.api.sync(account.session, { revision: remote.revision, appearance: merged }));
          if (!same(agreed.appearance, merged) || !Number.isSafeInteger(agreed.revision) || agreed.revision <= remote.revision) throw "unsupported";
          if (generation !== epoch) return;
          if (!same(local, device.read())) return status.set({ phase: "pending" });
        }
        if (!same(merged, local)) {
          if (upload) {
            await record({ owner: account.key, snapshot: agreed, attempt: { revision: agreed.revision, local, merged } });
            if (generation !== epoch) return;
            if (!same(local, device.read())) return status.set({ phase: "pending" });
          }
          device.apply(merged);
        }
      }
      const next = { owner: account.key, snapshot: agreed };
      if (JSON.stringify(next) !== durable) {
        if (!await device.save()) throw "storage";
        if (generation !== epoch) return;
        await record(next);
      } else if (device.settled && !await device.settled()) {
        if (generation !== epoch) return;
        if (!await device.save()) throw "storage";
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
  return { status, connect, poll: () => refresh(undefined, true), refresh: () => refresh(), resolve: (choice: Choice) => refresh(choice), disconnect };
}
