import { createLocalAi, type LocalAi, type LocalAiRun, type LocalAiService } from "../core/local-ai";
import { useStore } from "../lib/store";
import { isNative, shell, troubleOf } from "../native/bridge";
import { aimAt, answerWith, providers } from "./models";
import { view } from "./session";

const SAMPLE: LocalAi = {
  memory: 32e9, gpu: { name: "Sample graphics card", memory: 12e9 }, server: "missing", plan: null, model: "gemma4:12b", isSlow: false, download: 9.8e9, hasRoom: true, run: null,
};

/** The browser preview goes through the steps of a setup and downloads nothing. */
function createSample(): LocalAiService {
  const steps: Partial<LocalAiRun>[] = [
    { step: "install", received: 1.2e9 }, { step: "start" }, { step: "download", received: 4e9, total: 8e9 }, { step: "try" }, { state: "completed", result: "skydocked/gemma4:12b-32k" },
  ];
  let view = SAMPLE;
  let next = 0;
  const run = (change: Partial<LocalAiRun>): LocalAiRun => ({
    state: "pending", step: "install", model: "gemma4:12b", received: 0, total: 1.8e9, signInUrl: null, error: null, result: null, waitSeconds: null, ...change,
  });
  const show = (change: Partial<LocalAiRun>) => {
    view = { ...view, run: run(change) };
    return view.run!;
  };
  return {
    async localAi() {
      if (view.run?.state === "pending") show(steps[Math.min(next++, steps.length - 1)]!);
      return view;
    },
    async setUpLocalAi() {
      next = 0;
      return show({});
    },
    cancelLocalAi: async () => show({ state: "cancelled" }),
  };
}

export const localAi = createLocalAi(isNative ? shell : createSample(), troubleOf, (model) => {
  if (view.get().prefs.setUp?.provider === "ollama") answerWith({ provider: "ollama", model });
  void providers.load();
});

/** Ollama answers the Bots once it is ready, unless another provider already does. */
export function setUpLocalAi(cloud: boolean) {
  aimAt("ollama");
  return localAi.start(cloud);
}

export const useLocalAi = () => useStore(localAi, (state) => state);
