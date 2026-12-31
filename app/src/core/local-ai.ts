import { createStore } from "../lib/store";

/** What Ollama can do on this computer, as `GET /v1/local-ai` answers. Sizes are in bytes. */
export interface LocalAi {
  readonly memory: number;
  readonly gpu: { readonly name: string; readonly memory: number } | null;
  readonly server: "running" | "stopped" | "missing";
  readonly plan: string | null;
  readonly model: string | null;
  readonly isSlow: boolean;
  readonly download: number | null;
  readonly hasRoom: boolean;
  readonly run: LocalAiRun | null;
}

export interface LocalAiRun {
  readonly state: "pending" | "completed" | "failed" | "cancelled" | "too_slow";
  readonly step: "install" | "start" | "sign_in" | "download" | "try";
  readonly model: string | null;
  readonly received: number;
  readonly total: number | null;
  readonly signInUrl: string | null;
  readonly error: string | null;
  readonly result: string | null;
  readonly waitSeconds: number | null;
}

export interface LocalAiService {
  localAi(): Promise<LocalAi>;
  setUpLocalAi(cloud: boolean): Promise<LocalAiRun>;
  cancelLocalAi(): Promise<LocalAiRun>;
}

interface State {
  readonly view: LocalAi | null;
  readonly trouble: string | null;
}

/** `onReady` gets the model that a setup ended with, once for each setup that this window watched. */
export function createLocalAi(service: LocalAiService, troubleOf: (error: unknown) => string, onReady: (model: string) => void) {
  const store = createStore<State>({ view: null, trouble: null });
  let loading: Promise<void> | null = null;

  const isPending = () => store.get().view?.run?.state === "pending";

  async function read() {
    const wasPending = isPending();
    try {
      const view = await service.localAi();
      store.set({ view, trouble: null });
      if (wasPending && view.run?.state === "completed" && view.run.result) onReady(view.run.result);
    } catch (error) {
      store.set({ trouble: troubleOf(error) });
    }
  }

  const load = () => (loading ??= read().finally(() => {
    loading = null;
  }));

  const settle = (run: LocalAiRun) => {
    const { view } = store.get();
    if (view) store.set({ view: { ...view, run }, trouble: null });
  };

  return {
    ...store,
    load,
    async start(cloud: boolean) {
      // A look that began before the setup did would hide it.
      await loading;
      settle(await service.setUpLocalAi(cloud));
    },
    async cancel() {
      await loading;
      settle(await service.cancelLocalAi());
    },
  };
}

export const gigabytes = (bytes: number) => `${(bytes / 1e9).toFixed(bytes < 1e10 ? 1 : 0)} GB`;

/** "skydocked/qwen3.5:4b-32k" is the copy of qwen3.5:4b that has room for a Bot. */
export const localName = (model: string) => model.replace(/^skydocked\/(.+)-\d+k$/, "$1");
