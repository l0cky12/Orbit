import { oneOf } from "../lib/parse";
import { openDocument, type DocumentStorage, type StorageTrouble } from "../lib/storage";
import { createStore } from "../lib/store";
import type { ReleaseChannel, Shell, UpdateOffer, UpdateProblem, UpdateProgress, UpdateTrouble } from "./bridge";

export const RELEASE_CHANNELS = ["stable", "nightly"] as const satisfies readonly ReleaseChannel[];

export type UpdateStep =
  | { readonly step: "idle" | "checking" | "current" }
  | { readonly step: "available"; readonly offer: UpdateOffer }
  | { readonly step: "ready"; readonly offer: UpdateOffer; readonly newer?: UpdateOffer; readonly warning?: UpdateProblem }
  | { readonly step: "downloading" | "installing"; readonly offer: UpdateOffer; readonly progress: UpdateProgress | null }
  | { readonly step: "failed"; readonly problem: UpdateProblem };

interface Updates {
  readonly channel: ReleaseChannel;
  /** Null until the shell answers, and when it cannot say. */
  readonly version: string | null;
  readonly step: UpdateStep;
}

export type UpdateService = Pick<Shell, "installedVersion" | "checkForUpdate" | "installUpdate" | "cachedUpdate" | "downloadUpdate">;

const TROUBLES = ["unconfigured", "unpublished", "offline", "signature", "busy", "changed", "failed"] as const satisfies readonly UpdateTrouble[];

export function explain({ kind, message }: UpdateProblem, channel: ReleaseChannel): string {
  switch (kind) {
    case "unconfigured":
      return "This build cannot check for updates, because it was made without the key that verifies them. Install the official AppImage on Linux or the latest installer on Windows.";
    case "unpublished":
      return `No ${channel} release has been published yet.`;
    case "offline":
      return "Skydocked cannot reach the release server. Check your connection and try again.";
    case "signature":
      return "The update was refused because its signature did not verify. Nothing was installed.";
    case "busy":
      return "A Bot is still working or in a call, so Skydocked did not restart. The update stays ready. Try again when the Bot is done.";
    case "changed":
      return "The release changed after you checked. Check again to see the new one.";
    case "failed":
      return `The update did not work: ${message}`;
  }
}

export function createUpdates({ service, storage, onTrouble, troubleOf, staged = false, defaultChannel = "stable", fixedChannel = false }: {
  staged?: boolean;
  defaultChannel?: ReleaseChannel;
  fixedChannel?: boolean;
  service: UpdateService;
  storage: () => DocumentStorage;
  onTrouble: (trouble: StorageTrouble) => void;
  troubleOf: (error: unknown) => string;
}) {
  const problemOf = (error: unknown): UpdateProblem => {
    const kind = typeof error === "object" && error !== null && "kind" in error ? error.kind : null;
    return { kind: TROUBLES.find((known) => known === kind) ?? "failed", message: troubleOf(error) };
  };
  const saved = openDocument({ storage, key: "update_channel", version: 1, parse: (value) => value === "preview" ? "nightly" : oneOf(RELEASE_CHANNELS)(value), onTrouble });
  const store = createStore<Updates>({ channel: fixedChannel ? defaultChannel : saved.read() ?? defaultChannel, version: null, step: { step: "idle" } });
  /** An answer for a channel the user has since left must not show. */
  let latest = 0;

  let pending: UpdateOffer | null = null;
  let restored = false;
  let inFlight = false;

  function fail(error: unknown) {
    const problem = problemOf(error);
    store.set({ step: pending ? { step: "ready", offer: pending, warning: problem } : { step: "failed", problem } });
  }

  async function stage(offer: UpdateOffer, request: number) {
    store.set({ step: { step: "downloading", offer, progress: null } });
    const verified = await service.downloadUpdate(offer.version, (progress) => {
      if (request === latest && store.get().step.step === "downloading") store.set({ step: { step: "downloading", offer, progress } });
    }, store.get().channel);
    if (request !== latest) return;
    pending = verified;
    store.set({ step: { step: "ready", offer: verified } });
  }

  return {
    ...store,
    async load() {
      store.set({ version: await service.installedVersion().catch(() => null) });
    },
    choose(channel: ReleaseChannel) {
      if (fixedChannel || ["installing", "downloading"].includes(store.get().step.step)) return;
      latest++;
      restored = inFlight = false;
      pending = null;
      saved.write(channel);
      store.set({ channel, step: { step: "idle" } });
    },
    async check(mode: "manual" | "auto" | "restore" = "manual") {
      const { channel, step } = store.get();
      if (inFlight || step.step === "installing" || (mode === "restore" && (!staged || restored))) return;
      const request = ++latest;
      inFlight = true;
      if (!pending) store.set({ step: { step: "checking" } });
      try {
        if (staged && !restored) {
          const cached = await service.cachedUpdate(channel);
          if (request !== latest) return;
          restored = true;
          pending = cached;
          store.set({ step: cached ? { step: "ready", offer: cached } : { step: mode === "restore" ? "idle" : "checking" } });
        }
        if (mode === "restore") return;
        const offer = await service.checkForUpdate(channel);
        if (request !== latest) return;
        if (pending) {
          const newer = offer && offer.version !== pending.version ? offer : undefined;
          store.set({ step: { step: "ready", offer: pending, ...(newer && { newer }) } });
        } else if (staged && offer && mode === "auto") {
          await stage(offer, request);
        } else {
          store.set({ step: offer ? { step: "available", offer } : { step: "current" } });
        }
      } catch (error) {
        if (request === latest) fail(error);
      } finally {
        if (request === latest) inFlight = false;
      }
    },
    async download() {
      const { step } = store.get();
      const offer = step.step === "available" ? step.offer : step.step === "ready" ? step.newer : null;
      if (!offer || !staged) return;
      const request = ++latest;
      inFlight = true;
      try {
        await stage(offer, request);
      } catch (error) {
        if (request === latest) fail(error);
      } finally {
        if (request === latest) inFlight = false;
      }
    },
    /** On success the shell restarts Skydocked, so the promise only settles when the install fails. */
    async install() {
      const { channel, step } = store.get();
      if (step.step !== "available" && step.step !== "ready") return;
      if (staged && step.step !== "ready") return;
      inFlight = false;
      const { offer } = step;
      const request = ++latest;
      store.set({ step: { step: "installing", offer, progress: null } });
      try {
        await service.installUpdate(channel, offer.version, (progress) => {
          if (request === latest) store.set({ step: { step: "installing", offer, progress } });
        });
      } catch (error) {
        if (request === latest) {
          if (problemOf(error).kind !== "busy") {
            pending = null;
            restored = false;
          }
          fail(error);
        }
      }
    },
  };
}
