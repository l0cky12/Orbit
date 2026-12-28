import { oneOf } from "../lib/parse";
import { openDocument, type DocumentStorage, type StorageTrouble } from "../lib/storage";
import { createStore } from "../lib/store";
import type { ReleaseChannel, Shell, UpdateOffer, UpdateProblem, UpdateProgress, UpdateTrouble } from "./bridge";

export const RELEASE_CHANNELS = ["stable", "nightly"] as const satisfies readonly ReleaseChannel[];

export type UpdateStep =
  | { readonly step: "idle" | "checking" | "current" }
  | { readonly step: "available"; readonly offer: UpdateOffer }
  | { readonly step: "installing"; readonly offer: UpdateOffer; readonly progress: UpdateProgress | null }
  | { readonly step: "failed"; readonly problem: UpdateProblem };

interface Updates {
  readonly channel: ReleaseChannel;
  /** Null until the shell answers, and when it cannot say. */
  readonly version: string | null;
  readonly step: UpdateStep;
}

export type UpdateService = Pick<Shell, "installedVersion" | "checkForUpdate" | "installUpdate">;

const TROUBLES = ["unconfigured", "unpublished", "offline", "signature", "changed", "failed"] as const satisfies readonly UpdateTrouble[];

export function explain({ kind, message }: UpdateProblem, channel: ReleaseChannel): string {
  switch (kind) {
    case "unconfigured":
      return "This build cannot check for updates, because it was made without the key that verifies them.";
    case "unpublished":
      return `No ${channel} release has been published yet.`;
    case "offline":
      return "Skydocked cannot reach the release server. Check your connection and try again.";
    case "signature":
      return "The update was refused because its signature did not verify. Nothing was installed.";
    case "changed":
      return "The release changed after you checked. Check again to see the new one.";
    case "failed":
      return `The update did not work: ${message}`;
  }
}

export function createUpdates({ service, storage, onTrouble, troubleOf }: {
  service: UpdateService;
  storage: () => DocumentStorage;
  onTrouble: (trouble: StorageTrouble) => void;
  troubleOf: (error: unknown) => string;
}) {
  const problemOf = (error: unknown): UpdateProblem => {
    const kind = typeof error === "object" && error !== null && "kind" in error ? error.kind : null;
    return { kind: TROUBLES.find((known) => known === kind) ?? "failed", message: troubleOf(error) };
  };
  const saved = openDocument({ storage, key: "update_channel", version: 1, parse: oneOf(RELEASE_CHANNELS), onTrouble });
  const store = createStore<Updates>({ channel: saved.read() ?? "stable", version: null, step: { step: "idle" } });
  /** An answer for a channel the user has since left must not show. */
  let latest = 0;

  return {
    ...store,
    async load() {
      store.set({ version: await service.installedVersion().catch(() => null) });
    },
    choose(channel: ReleaseChannel) {
      if (store.get().step.step === "installing") return;
      latest++;
      saved.write(channel);
      store.set({ channel, step: { step: "idle" } });
    },
    async check() {
      const request = ++latest;
      const { channel } = store.get();
      store.set({ step: { step: "checking" } });
      try {
        const offer = await service.checkForUpdate(channel);
        if (request === latest) store.set({ step: offer ? { step: "available", offer } : { step: "current" } });
      } catch (error) {
        if (request === latest) store.set({ step: { step: "failed", problem: problemOf(error) } });
      }
    },
    /** On success the shell restarts Skydocked, so the promise only settles when the install fails. */
    async install() {
      const { channel, step } = store.get();
      if (step.step !== "available") return;
      const { offer } = step;
      const request = ++latest;
      store.set({ step: { step: "installing", offer, progress: null } });
      try {
        await service.installUpdate(channel, offer.version, (progress) => {
          if (request === latest) store.set({ step: { step: "installing", offer, progress } });
        });
      } catch (error) {
        if (request === latest) store.set({ step: { step: "failed", problem: problemOf(error) } });
      }
    },
  };
}
